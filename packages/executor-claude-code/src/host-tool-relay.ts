/**
 * Claude 侧宿主工具的帧处理（F005 T006 / T007），从 `session.ts` 拆出（文件规模硬上限 350 行）。
 *
 * - `mcp__orkest__*` 的 `can_use_tool` **不进审批面**（不产生 approval 事件、不产生「等待权限」），交给回调；
 * - assistant 的宿主 `tool_use` 登记待判定、user 的 `tool_result` 先到即判放行旁路（DQ-003，L8）；
 * - `system:init` 之后报本进程实际可用的宿主工具（只在声明过工具时报，未登记时与现状一致）；
 * - 封闭形态：宿主工具以外的一切 `can_use_tool` 一律 deny，init 帧出现别的工具即越界（L5 / L7）。
 */

import { readdirSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'

import { SEALED_VIOLATION_CODE, TOOLS_OBSERVED_SOURCE_TYPE, hostToolNameOf, hostToolsAvailabilityEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEventDraft, HostToolVerdict } from '@qiaozhi/orkest-contracts'

import type { AdapterHostToolCall, ClaudeContentBlock, ClaudeFrame } from './types.ts'

/** 没有回调（未登记）时的判定：不悬挂，也不假装记下了。 */
const HOST_TOOL_NOT_ACCEPTED: HostToolVerdict = Object.freeze({ ok: false, text: '宿主未接收该工具' })
const HOST_TOOL_FAILED: HostToolVerdict = Object.freeze({ ok: false, text: '宿主处理该工具时出错，本次调用未被记录' })

/** 会话交给 relay 的出口。 */
export interface HostToolRelayPorts {
  readonly declared: readonly string[] | undefined
  readonly handler: ((call: AdapterHostToolCall) => Promise<HostToolVerdict>) | undefined
  readonly sealed: boolean
  write(payload: Record<string, unknown>): void
  emit(draft: ExecutorEventDraft): void
  interrupt(): void
  closed(): boolean
}

export class HostToolRelay {
  readonly #ports: HostToolRelayPorts
  /** 放行旁路的识别表：宿主 `tool_use`（按 `tool_use_id`）登记为待判定，收到对应 `can_use_tool` 即移除。 */
  readonly #pending = new Map<string, { readonly toolName: string; readonly input: unknown }>()
  #violated = false
  /** 封闭形态：init 帧的工具清单已核验通过（通过之前来的 result 不算完成，F005-CODE-006）。 */
  #verified = false

  constructor(ports: HostToolRelayPorts) {
    this.#ports = ports
  }

  /** 处理一帧；返回 true 表示已处理、不再按普通帧映射。 */
  intercept(frame: ClaudeFrame): boolean {
    if (frame.type === 'control_request' && frame.request?.subtype === 'can_use_tool') {
      const toolName = hostToolNameOf(String(frame.request.tool_name ?? ''))
      if (toolName === undefined) {
        if (!this.#ports.sealed) return false
        this.#respond(frame.request_id ?? '', { behavior: 'deny', message: '封闭形态只允许宿主工具' })
        return true
      }
      const toolUseId = frame.request.tool_use_id
      if (toolUseId !== undefined) this.#pending.delete(toolUseId)
      void this.#answer(frame.request_id ?? '', toolName, frame.request.input ?? {})
      return true
    }
    if (frame.type === 'assistant') {
      for (const block of blocksOf(frame)) {
        const toolName = block.type === 'tool_use' ? hostToolNameOf(String(block.name ?? '')) : undefined
        if (toolName !== undefined && block.id !== undefined) this.#pending.set(block.id, { toolName, input: block.input ?? {} })
      }
    } else if (frame.type === 'user') {
      for (const block of blocksOf(frame)) {
        const pending = block.type === 'tool_result' && block.tool_use_id !== undefined ? this.#pending.get(block.tool_use_id) : undefined
        if (pending === undefined || block.tool_use_id === undefined) continue
        this.#pending.delete(block.tool_use_id)
        // is_error：CLI 没执行这次调用（设置 deny / hook 拒绝 / 入参校验失败）——没有发生，就不是旁路，不能落成建议（F005-CODE-007）。
        if (block.is_error === true) continue
        // 旁路：调用已发生，判定只落库、不回模型。
        void this.#ports.handler?.({ toolName: pending.toolName, args: pending.input, via: 'observed' }).catch(() => undefined)
      }
    } else if (frame.type === 'system' && frame.subtype === 'init') {
      const tools = (frame as { tools?: unknown }).tools
      // F014 T015：init 帧的完整工具清单上报给运行时工作面（未登记宿主工具时也报）。
      if (Array.isArray(tools)) this.#ports.emit({ kind: 'raw', sourceType: TOOLS_OBSERVED_SOURCE_TYPE, payload: { tools: tools.map(t => String(t)) } })
      if (this.#ports.declared !== undefined) this.#onInit(tools)
    } else if (frame.type === 'result' && this.#ports.sealed && !this.#verified) {
      // init 帧始终没到（或核验不了）就结束了：越界先于完成，共享层据此判 sealed_failed，不接受这次「完成」。
      this.#violate('claude 封闭形态在 init 帧核验通过之前就结束了本轮：无法确认工具清单只含宿主工具')
    }
    return false
  }

  #onInit(reported: unknown): void {
    const all = Array.isArray(reported) ? reported.map(t => String(t)) : []
    this.#ports.emit(hostToolsAvailabilityEvent({ available: all.map(t => hostToolNameOf(t)).filter((n): n is string => n !== undefined) }))
    if (!this.#ports.sealed) return
    // 封闭核验：init 帧工具清单只能有宿主工具（L5 / L7）；清单缺失 / 形状不符 = 核验不了，同样越界（F005-CODE-006）。
    if (!Array.isArray(reported)) { this.#violate('claude 封闭形态的 init 帧没有工具清单，无法核验'); return }
    const foreign = all.filter(t => hostToolNameOf(t) === undefined)
    if (foreign.length > 0) { this.#violate(`claude 封闭形态的 init 帧出现宿主工具以外的工具：${foreign.join('、')}`); return }
    this.#verified = true
  }

  /** 越界：报 SEALED_VIOLATION_CODE 并中断本轮（只报一次），交给共享层判 sealed_failed。 */
  #violate(message: string): void {
    if (this.#violated) return
    this.#violated = true
    this.#ports.emit({ kind: 'error', code: SEALED_VIOLATION_CODE, message })
    this.#ports.interrupt()
  }

  async #answer(requestId: string, toolName: string, input: unknown): Promise<void> {
    let verdict: HostToolVerdict = HOST_TOOL_NOT_ACCEPTED
    if (this.#ports.handler !== undefined) {
      try {
        verdict = await this.#ports.handler({ toolName, args: input, via: 'callback' })
      } catch {
        verdict = HOST_TOOL_FAILED
      }
    }
    if (this.#ports.closed()) return
    this.#respond(requestId, verdict.ok ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: verdict.text })
  }

  #respond(requestId: string, decision: Record<string, unknown>): void {
    this.#ports.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: decision } })
  }
}

/** 帧里的 content block（assistant / user 两种位置都可能有）。 */
function blocksOf(frame: ClaudeFrame): readonly ClaudeContentBlock[] {
  const content = frame.message?.content ?? frame.content
  return Array.isArray(content) ? content : []
}

/**
 * 删一个目录，仅当它里面**没有任何文件**：只剩空子目录（Claude Code 2.1.280 会建空的 `memory/`）时自底向上逐级 `rmdir`。
 * 只用不递归的 `rmdir`，碰到文件就整个跳过——绝不删用户的会话或记忆文件。不存在也静默跳过。
 */
export function removeIfEmpty(dir: string): void {
  if (!onlyEmptyDirs(dir)) return
  removeEmptyTree(dir)
}

function onlyEmptyDirs(dir: string): boolean {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return false }
  return entries.every(e => e.isDirectory() && onlyEmptyDirs(join(dir, e.name)))
}

function removeEmptyTree(dir: string): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) removeEmptyTree(join(dir, e.name))
  try {
    rmdirSync(dir)
  } catch {
    /* 并发写入让它变得非空：按设计跳过 */
  }
}
