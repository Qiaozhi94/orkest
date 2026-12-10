/**
 * 运行时工作面纯模型的基础件（从 `runtime-model.ts` 拆出，F041 T018：原生 tab 两态的模型在 `native-member-model.ts`，两边共用这里，不成环）。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/runtime-basics
 */
import type { RuntimeCombo, RuntimeExecutorView } from '@qiaozhi/orkest-core-service/types'

import { publicReason } from '../../copy.ts'
import type { QuotaView } from '../../copy.ts'

export type StatusKind = 'online' | 'offline' | 'unknown' | 'disabled' | 'failed' | 'unavailable'

export interface StatusLine { readonly kind: StatusKind; readonly text: string; readonly why?: string }

/** 执行器状态：在线 / 离线（确定性）/ 状态未知（探测没结论，不写成离线，边界场景）。 */
export function statusOf(e: Pick<RuntimeExecutorView, 'online' | 'stateUnknown' | 'reason'>): StatusLine {
  if (e.online) return { kind: 'online', text: '在线' }
  const why = publicReason(e.reason ?? '原因未知')
  if (e.stateUnknown === true) return { kind: 'unknown', text: `状态未知：${why.replace(/^状态未知[:：]\s*/u, '')}`, why }
  return { kind: 'offline', text: '离线', why }
}

export interface ComboRow {
  readonly comboRef: string
  readonly label: string
  readonly model: string
  readonly effort: string
  readonly tierText: string
  readonly tierValue?: string
  readonly tierBasis?: string
  /** 能在组合表改档次（FR-013）；「仅协调」行不能——覆盖接口只收派工目标清单里的组合。 */
  readonly overridable: boolean
  readonly quota?: QuotaView
  readonly dispatchable: boolean
  readonly coordinatorOnly: boolean
  readonly reason?: string
}

const TIER_SOURCE: Readonly<Record<string, string>> = { auto: '自动', import: '导入', user: '你改' }

export function tierFieldsOf(tier: RuntimeCombo['tier']): Pick<ComboRow, 'tierText' | 'tierValue' | 'tierBasis'> {
  if (tier === undefined) return { tierText: '未评级', tierBasis: '用于协调推荐，未评级仍可派工' }
  return { tierText: `${tier.value}（${TIER_SOURCE[tier.source] ?? tier.source}）`, tierValue: tier.value, tierBasis: tier.basis }
}

/** dsh 原生的额度：按量计费，没有额度窗口（显示 ∞）。 */
export const PAYG_QUOTA: QuotaView = { state: 'readable', text: '∞', segments: [{ text: '∞', full: false }], exhausted: false, title: '按量计费' }
