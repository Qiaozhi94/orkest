/**
 * F052 FR-011 —— 严格档入口闸：目标执行器不支持作用域当前审批档（执行器描述 `unsupported_tiers`）时，派工入口提前以
 * `tier_unsupported` 拒绝，交付前段以同名 Core 自有码经 `endBeforeHandoff` 结算（静默失效 #13，不借 `start_rejected`）。
 *
 * - 判定只按描述字段（core-domain `tierUnsupportedReasonOf`），Core 与 UI 都不写死执行器 id；原因文案由执行器给。
 * - 档位只经 `tierOfScope` 读（#41 ②）；新建独立会话还没有 Room，由调用方给出将写进新记录的档。
 * - 描述优先读可用性缓存里最近一次探测结论（同步，发送路径不等探测，CODE-005）；没有缓存时读注册表
 *   （`executors.list({ refreshIds: [] })`：只读已注册的描述、不探测）。读不出时不拦（执行器自己收到不支持的档也会拒绝拉起，fail closed，最后一道）。
 * - 入口清单与 #40 的作用域闸同一张表（`tests/support/dispatch-entries.ts`，`tier-gate-entries.test.ts` 结构断言）。
 */
import type { ApprovalTier, ExecutorDescriptor, ExecutorService } from '@qiaozhi/orkest-contracts'
import { tierSupportOf, tierUnsupportedMessageOf, tierUnsupportedReasonOf, withTierAvailability } from '@qiaozhi/orkest-core-domain'
import type { TierGatedCombo } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { tierOfScope } from './approval-effects.ts'
import { descriptorNameOf } from './combo-facts-merge.ts'
import type { Rejection } from './dispatch-types.ts'
import { executorDisplayNameOf } from './executor-names.ts'
import { executorOfCombo } from './policies.ts'
import { reject } from './rejection.ts'

/** 闸要读的执行器描述字段。 */
export type TierDescriptor = Pick<ExecutorDescriptor, 'id' | 'displayName' | 'unsupported_tiers' | 'unsupported_tier_reasons'>

/** 闸要读的依赖：Core 存储（取作用域档位）与执行器注册表（取描述；缺省 = 不拦）。 */
export interface TierGateDeps {
  readonly store: CoreStore
  readonly executors?: Partial<Pick<ExecutorService, 'list'>>
  /** 可用性缓存（`DispatchService.availability`）：最近一次探测结论里的描述；从未预热返回 undefined。 */
  readonly availability?: { descriptors?(): readonly TierDescriptor[] | undefined }
}

async function descriptorsOf(deps: TierGateDeps): Promise<readonly TierDescriptor[] | undefined> {
  const cached = deps.availability?.descriptors?.()
  if (cached !== undefined) return cached
  // 只读已注册的描述：`refreshIds: []` 不重探任何执行器（缺省的 list() 会全量探测、拉起 CLI）。
  return (await deps.executors?.list?.({ refreshIds: [] }).catch(() => undefined))?.map(l => l.descriptor)
}

/** 作用域：已有 Room（按 `tierOfScope`）或调用方给定的档（新建独立会话）。 */
export type TierScope = { readonly roomId: string } | { readonly tier: ApprovalTier }

/** 作用域的审批档。 */
export function tierOf(deps: Pick<TierGateDeps, 'store'>, scope: TierScope): ApprovalTier {
  return 'tier' in scope ? scope.tier : tierOfScope(deps, scope.roomId)
}

/**
 * 不支持时的拒绝文案（`<执行器名>不支持<档名>：<原因>`）；全部支持或读不出描述 → undefined。
 * @param comboRefs - 本次派工的目标组合（缺省的跳过）。
 */
export async function tierDenialOf(deps: TierGateDeps, scope: TierScope, comboRefs: readonly (string | undefined)[]): Promise<string | undefined> {
  const ids = [...new Set(comboRefs.flatMap(ref => (ref === undefined || ref === '' ? [] : [executorOfCombo(ref)])))]
  if (ids.length === 0) return undefined
  const tier = tierOf(deps, scope)
  const descriptors = await descriptorsOf(deps)
  for (const id of ids) {
    const descriptor = descriptors?.find(d => d.id === id)
    const reason = tierUnsupportedReasonOf(tierSupportOf(descriptor), tier)
    if (reason !== undefined) return tierUnsupportedMessageOf((descriptor === undefined ? undefined : descriptorNameOf(descriptor)) ?? executorDisplayNameOf(id), tier, reason)
  }
  return undefined
}

/** 入口闸：不支持 → `tier_unsupported` 拒绝；否则 undefined。 */
export async function tierGate(deps: TierGateDeps, scope: TierScope, comboRefs: readonly (string | undefined)[]): Promise<Rejection | undefined> {
  const denied = await tierDenialOf(deps, scope, comboRefs)
  return denied === undefined ? undefined : reject('tier_unsupported', denied)
}

/** 协调调用的候选组合：按作用域档位判可选性（不支持的判为不可用并带原因，协调者看不到它们可选）。 */
export function tierGatedFacts<T extends TierGatedCombo>(deps: Pick<TierGateDeps, 'store'>, scope: TierScope, combos: readonly T[]): T[] {
  return withTierAvailability(combos, tierOf(deps, scope))
}
