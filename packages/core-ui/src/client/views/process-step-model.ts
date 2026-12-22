/**
 * BUG-20261215006：Claude Code 风格执行过程数据模型（纯函数，node 单测覆盖）。
 * - 将全部执行器（Claude / Codex / OpenCode / zcode / dsh / agy ACP）的工具调用统一归一为结构化动作
 *   （`Read` / `Edit` / `Write` / `Bash` / `Search` / `Host` / `Tool`）+ 紧凑参数 + 终态 + 缩进结果摘要（`⎿`）；
 * - 兼容历史 ACP 落盘的 `File <path>` 与裸命令串；
 * - 将连续 ≥ 2 条已完成的同类只读步骤（`Read` 或 `Search`）收拢为可一键展开的分组。
 * @module @qiaozhi/orkest-core-ui/client/views/process-step-model
 */
import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

import { toolInputTextOf } from '../tool-status.ts'
import type { ToolKind } from './tool-line-model.ts'

export type StepVerb = 'Read' | 'Edit' | 'Write' | 'Bash' | 'Search' | 'Host' | 'Tool'
export type StepStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export interface ProcessStep {
  readonly callId?: string
  readonly kind: ToolKind
  readonly verb: StepVerb
  readonly arg: string
  readonly rawInput: string
  readonly status: StepStatus
  readonly resultSummary?: string
  readonly resultDetail?: string
}

export type ProcessEntry =
  | { readonly type: 'step'; readonly step: ProcessStep }
  | { readonly type: 'group'; readonly verb: 'Read' | 'Search'; readonly kind: ToolKind; readonly steps: readonly ProcessStep[] }

const ARG_MAX = 84
const SUMMARY_MAX = 110
const DETAIL_MAX = 600
const SEARCH_HEAD = /^(?:rg|grep|egrep|fgrep|ag|fd|find|ack)\b/u
const CMD_HEAD = /^(?:npm|pnpm|yarn|npx|node|python3?|bash|sh|zsh|git|ls|cat|head|tail|sed|awk|curl|wget|mkdir|rm|cp|mv|chmod|touch|echo|test|docker|kubectl|flutter|dart|cargo|go|make|pytest|tsc|oxlint)\b/u

function parseJson(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined) return {}
  try {
    const v: unknown = JSON.parse(raw)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined)

function clip(text: string, max: number): string {
  const first = text.split('\n')[0]?.trim() ?? ''
  if (first.length <= max) return text.includes('\n') ? `${first} …` : first
  return `${first.slice(0, max)}…`
}

function shortPath(p: string): string {
  const parts = p.replace(/\\/gu, '/').split('/').filter(s => s.length > 0)
  return parts.length <= 2 ? parts.join('/') : parts.slice(-2).join('/')
}

function unwrapShell(raw: unknown): string | undefined {
  const joined = Array.isArray(raw) ? raw.filter(x => typeof x === 'string').join(' ') : str(raw)
  if (joined === undefined) return undefined
  return /^(?:\/\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/u.exec(joined)?.[2]?.trim() ?? joined
}

function pathOf(input: Record<string, unknown>): string | undefined {
  return str(input.file_path) ?? str(input.filePath) ?? str(input.path)
}

function classifyStep(name: string | undefined, detailJson: string | undefined): { kind: ToolKind; verb: StepVerb; arg: string } {
  const rawName = (name ?? '').trim()
  const lower = rawName.toLowerCase()
  const input = parseJson(detailJson)

  if (lower.includes('handoff')) return { kind: 'host', verb: 'Host', arg: '提交交接建议' }
  if (lower === 'toolsearch') return { kind: 'host', verb: 'Host', arg: str(input.query) ?? '加载工具' }

  // ACP 规范化前缀（Read/Edit/Write/Delete/File <path>）
  const prefixedFile = /^(Read|Edit|Write|Delete|File)\s+(.+)$/u.exec(rawName)
  if (prefixedFile?.[1] !== undefined && prefixedFile[2] !== undefined) {
    const tag = prefixedFile[1]
    const target = shortPath(prefixedFile[2].trim())
    if (tag === 'Read') return { kind: 'read', verb: 'Read', arg: target }
    if (tag === 'Edit' || tag === 'Delete') return { kind: 'edit', verb: 'Edit', arg: target }
    if (tag === 'Write') return { kind: 'write', verb: 'Write', arg: target }
    // 历史落盘的裸 `File <path>`：按入参区分编辑/写入/读取
    if ('old_string' in input || 'new_string' in input || 'edits' in input || 'diff' in input || 'changes' in input) {
      return { kind: 'edit', verb: 'Edit', arg: target }
    }
    if ('content' in input || 'newText' in input) return { kind: 'write', verb: 'Write', arg: target }
    return { kind: 'read', verb: 'Read', arg: target }
  }

  if (['bash', 'shell', 'exec_command', 'command', 'run_command'].includes(lower)) {
    const cmd = unwrapShell(input.command ?? input.cmd)
    if (cmd !== undefined && SEARCH_HEAD.test(cmd)) return { kind: 'search', verb: 'Search', arg: clip(cmd, ARG_MAX) }
    return { kind: 'command', verb: 'Bash', arg: cmd === undefined ? '' : clip(cmd, ARG_MAX) }
  }
  if (['read', 'read_file', 'view'].includes(lower)) {
    const p = pathOf(input)
    return { kind: 'read', verb: 'Read', arg: p === undefined ? '' : shortPath(p) }
  }
  if (['write', 'write_file', 'create'].includes(lower)) {
    const p = pathOf(input)
    return { kind: 'write', verb: 'Write', arg: p === undefined ? '' : shortPath(p) }
  }
  if (['edit', 'multiedit', 'patch_apply', 'apply_patch', 'patch', 'str_replace'].includes(lower)) {
    const changes = Array.isArray(input.changes)
      ? input.changes.flatMap(c => (typeof c === 'object' && c !== null && str((c as Record<string, unknown>).path) !== undefined ? [String((c as Record<string, unknown>).path)] : []))
      : []
    const p = pathOf(input) ?? changes[0]
    const more = changes.length > 1 ? ` 等 ${String(changes.length)} 个文件` : ''
    return { kind: 'edit', verb: 'Edit', arg: p === undefined ? '' : `${shortPath(p)}${more}` }
  }
  if (['grep', 'glob', 'search', 'find', 'list', 'ls'].includes(lower)) {
    const q = str(input.pattern) ?? str(input.query) ?? str(input.path)
    return { kind: 'search', verb: 'Search', arg: q === undefined ? '' : clip(q, ARG_MAX) }
  }

  // ACP 裸命令串（如 `grep -rln ...` / `npm run check:features && ...`）
  if (SEARCH_HEAD.test(rawName)) return { kind: 'search', verb: 'Search', arg: clip(rawName, ARG_MAX) }
  if (CMD_HEAD.test(rawName) || /\s+(?:&&|\|\||\||--?[a-z])/u.test(rawName)) {
    return { kind: 'command', verb: 'Bash', arg: clip(rawName, ARG_MAX) }
  }

  return { kind: 'other', verb: 'Tool', arg: rawName.length > 0 ? clip(rawName, ARG_MAX) : 'tool' }
}

function extractResultText(detailJson: string | undefined): { summary?: string; detail?: string } {
  if (detailJson === undefined || detailJson.trim().length === 0) return {}
  let text = ''
  try {
    const parsed: unknown = JSON.parse(detailJson)
    if (typeof parsed === 'string') {
      text = parsed.trim()
    } else if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const o = parsed as Record<string, unknown>
      text = str(o.stderr) ?? str(o.error) ?? str(o.output) ?? str(o.stdout) ?? str(o.text) ?? str(o.message) ?? ''
      if (text.length === 0 && typeof o.exitCode === 'number') text = `exit ${String(o.exitCode)}`
    }
  } catch {
    text = detailJson.trim()
  }
  if (text.length === 0) return {}
  const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0)
  const first = lines[0] ?? ''
  const summary = first.length > SUMMARY_MAX ? `${first.slice(0, SUMMARY_MAX)}…` : (lines.length > 1 ? `${first}（共 ${String(lines.length)} 行）` : first)
  const detail = text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX)}…` : text
  return { summary, detail }
}

/** 将一次执行的流式事件转为结构化 Claude Code 步骤列表。 */
export function buildProcessSteps(items: readonly ExecutionStreamItem[]): readonly ProcessStep[] {
  const resultMap = new Map<string, ExecutionStreamItem>()
  for (const item of items) {
    if (item.kind === 'tool_result' && item.callId !== undefined) resultMap.set(item.callId, item)
  }
  return items.filter(i => i.kind === 'tool_use').map(item => {
    const { kind, verb, arg } = classifyStep(item.name, item.detailJson)
    const res = item.callId === undefined ? undefined : resultMap.get(item.callId)
    const status: StepStatus = res === undefined
      ? 'running'
      : res.status === 'failed' ? 'failed' : res.status === 'cancelled' ? 'cancelled' : 'completed'
    const { summary, detail } = extractResultText(res?.detailJson)
    const raw = `${item.name ?? ''} ${toolInputTextOf(item.detailJson)}`.trim()
    return {
      ...(item.callId === undefined ? {} : { callId: item.callId }),
      kind,
      verb,
      arg,
      rawInput: raw.length > DETAIL_MAX ? `${raw.slice(0, DETAIL_MAX)}…` : raw,
      status,
      ...(summary === undefined ? {} : { resultSummary: summary }),
      ...(detail === undefined ? {} : { resultDetail: detail }),
    }
  })
}

/** 将连续 ≥ 2 条已完成的 Read 或 Search 步骤自动收拢为只读分组，减少刷屏。 */
export function groupProcessSteps(steps: readonly ProcessStep[]): readonly ProcessEntry[] {
  const out: ProcessEntry[] = []
  let i = 0
  while (i < steps.length) {
    const cur = steps[i]!
    if (cur.status === 'completed' && (cur.verb === 'Read' || cur.verb === 'Search')) {
      let j = i + 1
      while (j < steps.length && steps[j]!.status === 'completed' && steps[j]!.verb === cur.verb) j += 1
      if (j - i >= 2) {
        out.push({ type: 'group', verb: cur.verb, kind: cur.kind, steps: steps.slice(i, j) })
        i = j
        continue
      }
    }
    out.push({ type: 'step', step: cur })
    i += 1
  }
  return out
}
