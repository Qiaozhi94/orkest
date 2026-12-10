/**
 * F014 T015（spec FR-011；design §5「工具观测与上下文占用」）——按执行器汇总本次宿主运行期间实际观测到的工具，只在内存、不落盘。
 *
 * 两种口径：`full` = CLI 在会话启动时报告的完整清单（Claude init 帧，经 `orkest/tools-observed` 原始事件）；`called` = 只能从
 * `tool_use` 里累积的已调用过的工具（不是完整清单）。有完整清单后，之后的调用不再把它降级为 `called`。`mcp__` 前缀归 MCP 工具。
 * 工具表不为此额外拉起 CLI 进程。
 * @module @qiaozhi/orkest-executor-shared/observed-tools
 */
import { TOOLS_OBSERVED_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, ExecutorId, ObservedTools } from '@qiaozhi/orkest-contracts'

interface Entry { completeness: 'full' | 'called'; readonly names: Set<string>; observedAt: number; sessionId: string }

export class ObservedToolsBook {
  readonly #entries = new Map<ExecutorId, Entry>()

  /** 观察一条已发布的事件（事件中心的发布钩子调用）；执行器未知时忽略。 */
  observe(executorId: ExecutorId | undefined, sessionId: string, event: ExecutorEvent): void {
    if (executorId === undefined) return
    if (event.kind === 'raw' && event.sourceType === TOOLS_OBSERVED_SOURCE_TYPE) {
      const tools = (event.payload as { tools?: unknown } | undefined)?.tools
      if (!Array.isArray(tools)) return
      this.#entries.set(executorId, { completeness: 'full', names: new Set(tools.map(String)), observedAt: event.at, sessionId })
      return
    }
    if (event.kind !== 'tool_use') return
    const entry = this.#entries.get(executorId)
    if (entry?.completeness === 'full') return
    const next = entry ?? { completeness: 'called' as const, names: new Set<string>(), observedAt: event.at, sessionId }
    next.names.add(event.name)
    next.observedAt = event.at
    next.sessionId = sessionId
    this.#entries.set(executorId, next)
  }

  /** 该执行器的工具观测；从未观测过为 `undefined`。 */
  of(executorId: ExecutorId): ObservedTools | undefined {
    const e = this.#entries.get(executorId)
    if (e === undefined) return undefined
    const names = [...e.names].sort()
    return { completeness: e.completeness, builtin: names.filter(n => !n.startsWith('mcp__')), mcp: names.filter(n => n.startsWith('mcp__')), observedAt: e.observedAt, sessionId: e.sessionId }
  }
}
