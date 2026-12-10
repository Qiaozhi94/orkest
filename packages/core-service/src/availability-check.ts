/**
 * F033 T052（FR-016 / D-023）—— 校验路径读组合事实的统一做法。
 *
 * - **能通过就不等**：校验先用 10 分钟内的已验证结论（`allowStale`），据它判通过就放行，探测在后台刷新；
 * - **拒绝前重探**：据缓存结论将要以探测得出的码拒绝（含将要记失效）时，强制重探一次（`force`），以新结论为准；
 *   本次已经等过一次新探测（`waited`）的不再重探——一次请求最多等一次探测；
 * - 三态事实 → 校验事实：组合带可用性，执行器级事实转成 `unknownExecutors` / `offlineExecutors` / `effortsKnown`。
 *
 * 没有接三态读取的装配（F033 之前的测试替身）退回已验证口径的 `comboFacts`，并视为「已等过」，不重探。
 */
import { parseComboRef } from '@qiaozhi/orkest-contracts'
import type { SuggestionFacts } from '@qiaozhi/orkest-core-domain'

import type { ComboFact, ComboFactsOptions, ComboFactsRead } from './dispatch-types.ts'

/** 校验与新建弹窗复用已验证结论的窗口（FR-016「不超过 10 分钟」）。 */
export const VALIDATION_STALE_MS = 600_000

export type ReadComboFacts = (options?: ComboFactsOptions) => Promise<ComboFactsRead>

/** 校验读取方的依赖：已验证口径的 `comboFacts`（必有）+ 三态读取（生产装配提供）。 */
export interface ComboFactsReaders {
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  readonly readComboFacts?: ReadComboFacts
}

/** 取三态读取；没有就把已验证口径包成一次「已等过」的读取。 */
export function readerOf(deps: ComboFactsReaders): ReadComboFacts {
  return deps.readComboFacts ?? (async () => ({ combos: await deps.comboFacts(), executors: [], waited: true }))
}

/**
 * 先凭已验证结论判；将要拒绝且本次没等过新探测 → 强制重探一次、以新结论为准。
 * @param read - 三态读取。
 * @param judge - 据一次读取得出结论。
 * @param rejects - 结论是否属于「凭探测事实拒绝 / 记失效」。
 * @param executors - 本次判定所涉的执行器（缺省按整轮口径）。
 */
export async function judgeWithRecheck<T>(read: ReadComboFacts, judge: (facts: ComboFactsRead) => T, rejects: (result: T) => boolean, executors?: readonly string[]): Promise<T> {
  // F033-CODE-009：给了所涉执行器就只看它们各自的已验证时刻（别的执行器持续未知不拖住判定）。
  const first = await read({ allowStale: VALIDATION_STALE_MS, ...(executors === undefined || executors.length === 0 ? {} : { executors }) })
  const result = judge(first)
  if (first.waited || !rejects(result)) return result
  return judge(await read({ force: true }))
}

/** 三态读取 → 校验事实里与可用性有关的部分。 */
export function standingFactsOf(read: ComboFactsRead): Pick<SuggestionFacts, 'combos' | 'unknownExecutors' | 'offlineExecutors' | 'effortsKnown'> {
  const unknown = new Map<string, string>()
  const offline = new Map<string, string>()
  const efforts = new Map<string, readonly string[]>()
  for (const e of read.executors) {
    if (e.state === 'offline') offline.set(e.executorId, e.reason ?? `${e.executorId} 离线`)
    else if (e.state === 'unknown') unknown.set(e.executorId, e.reason ?? '状态未知')
    else if (e.catalog === 'unknown') unknown.set(e.executorId, `目录未刷新：${e.reason ?? '目录读取失败'}`)
    if (e.catalog === 'verified' || e.catalogStale === true) efforts.set(e.executorId, e.effortsKnown ?? [])
  }
  return {
    combos: read.combos.map(c => ({
      comboRef: c.comboRef, available: c.available, rateLimits: c.rateLimits, ...(c.windows === undefined ? {} : { windows: c.windows }),
      ...(c.availability === undefined ? {} : { availability: c.availability }), ...(c.reason === undefined ? {} : { reason: c.reason }),
      ...(c.catalogStale === true ? { catalogStale: true } : {}),
    })),
    ...(unknown.size === 0 ? {} : { unknownExecutors: unknown }),
    ...(offline.size === 0 ? {} : { offlineExecutors: offline }),
    ...(read.executors.length === 0 ? {} : { effortsKnown: efforts }),
  }
}

/** 组合引用 → 执行器 id 列表（解析不出的跳过）。 */
export function executorsOfCombos(comboRefs: readonly (string | undefined)[]): readonly string[] {
  return [...new Set(comboRefs.flatMap(ref => { const id = ref === undefined ? undefined : parseComboRef(ref)?.executorId; return id === undefined ? [] : [id] }))]
}
