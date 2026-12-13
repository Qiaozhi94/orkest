/**
 * F013 T019（`FR-001`、`FR-002`；design §2 / §6「任务与协作」；文档检视 F013-DOC-018）—— 「任务与协作」设置页的纯模型。
 *
 * 编辑 `orkest-core-service` 行的三个 volatile 字段：任务编号前缀、新建默认审批档、协调者默认载体。读经 `configForms`
 * 的投影（`ConfigFormSnapshot.value`），写经 contracts 的 `writeSettingsField`。只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/settings/collab-model
 */
import type { ApprovalTier, ComboOption } from '@qiaozhi/orkest-core-service/types'

import { comboLabelOfRef } from '../views/task/recommendation-model.ts'
import { DEFAULT_NEW_APPROVAL_TIER, normalizeNativeRef } from '@qiaozhi/orkest-contracts'
import type { FieldWrite } from '@qiaozhi/orkest-contracts'

export const COLLAB_NS = 'orkest-core-service'
export const COLLAB_SECTION = { id: 'orkest-collab', order: 30, label: '任务与协作' } as const

/** 与 core-service `Config.tasks.keyPrefix` 的 pattern 一致（core-domain `TASK_KEY_PREFIX_PATTERN`；一致性由测试锁定）。 */
export const KEY_PREFIX_RULE = /^[A-Za-z][A-Za-z0-9]{0,9}$/u
export const DEFAULT_KEY_PREFIX = 'ATL'
const TIERS: readonly ApprovalTier[] = ['strict', 'standard', 'auto']

export const COLLAB_COPY = {
  showKeyLabel: '显示任务编号',
  prefixLabel: '任务编号前缀',
  prefixEffect: '新建任务按「前缀-序号」编号；改了只影响之后新建的任务，已有任务的编号不变',
  prefixRule: '字母开头，只用字母或数字，最多 10 个字符',
  tierLabel: '新任务默认审批档',
  tierEffect: '新建任务与新会话的初始档；只影响之后新建的，已有任务与会话的档位不变',
  carrierLabel: '协调者默认载体',
  carrierEffect: '下一次协调起生效；会话里单独设过载体的以会话为准',
  carrierNative: 'dsh 缺省模型',
  carrierMissing: '（不在当前协调载体清单）',
  presetNote: 'dsh 设置里的「权限预设」只管 dsh 自己的 agent，与这里的默认审批档无关',
  tier: { strict: '严格', standard: '标准', auto: '自动' } as Readonly<Record<ApprovalTier, string>>,
} as const

export interface CollabValues {
  readonly keyPrefix: string
  readonly defaultTier: ApprovalTier
  /** 空串 = dsh 原生缺省路由。 */
  readonly carrier: string
}

const objectAt = (v: unknown, key: string): Record<string, unknown> | undefined => {
  const inner = (v as Record<string, unknown> | null | undefined)?.[key]
  return typeof inner === 'object' && inner !== null ? inner as Record<string, unknown> : undefined
}

/** 投影里的生效值；缺字段按 schema 缺省（前缀 ATL、标准档、原生载体）。 */
export function collabValuesOf(value: unknown): CollabValues {
  const prefix = objectAt(value, 'tasks')?.['keyPrefix']
  const tier = objectAt(value, 'approval')?.['defaultTier']
  const carrier = objectAt(value, 'coordinator')?.['defaultCarrier']
  return {
    keyPrefix: typeof prefix === 'string' && KEY_PREFIX_RULE.test(prefix) ? prefix : DEFAULT_KEY_PREFIX,
    defaultTier: typeof tier === 'string' && (TIERS as readonly string[]).includes(tier) ? tier as ApprovalTier : DEFAULT_NEW_APPROVAL_TIER,
    // F041 DQ-006 / DOC-021：旧原生引用读出即归一（与载体清单的新形态比较）；写回只在用户改选时发生。
    carrier: typeof carrier === 'string' ? normalizeNativeRef(carrier) : '',
  }
}

/** 前缀输入框失焦：不变 → 不写；非法 → 写明规则、不写；合法 → 写 `tasks.keyPrefix`。 */
export function prefixWriteOf(input: string, current: CollabValues, revision: number | undefined): { readonly kind: 'none' } | { readonly kind: 'invalid'; readonly text: string } | { readonly kind: 'write'; readonly write: FieldWrite } {
  const value = input.trim()
  if (value === current.keyPrefix) return { kind: 'none' }
  if (!KEY_PREFIX_RULE.test(value)) return { kind: 'invalid', text: COLLAB_COPY.prefixRule }
  return { kind: 'write', write: { ns: COLLAB_NS, path: ['tasks', 'keyPrefix'], value, revision } }
}

export function tierWriteOf(tier: ApprovalTier, revision: number | undefined): FieldWrite {
  return { ns: COLLAB_NS, path: ['approval', 'defaultTier'], value: tier, revision }
}

/** 选「dsh 原生缺省模型」= 清除该字段（`unset`），不写空串（空串过不了 schema 的 pattern）。 */
export function carrierWriteOf(ref: string, revision: number | undefined): FieldWrite {
  return { ns: COLLAB_NS, path: ['coordinator', 'defaultCarrier'], value: ref === '' ? undefined : ref, revision }
}

export const tierOptionsOf = (): readonly { readonly value: ApprovalTier; readonly label: string }[] => TIERS.map(t => ({ value: t, label: COLLAB_COPY.tier[t] }))

/** 载体选项：原生缺省在最前；当前值不在协调载体清单里时照样列出并注明（不静默丢弃，同 `carrier-model.ts`）。 */
export function carrierOptionsOf(carriers: readonly string[], combos: readonly ComboOption[], current: string): readonly { readonly value: string; readonly label: string }[] {
  const refs = current !== '' && !carriers.includes(current) ? [...carriers, current] : carriers
  return [
    { value: '', label: COLLAB_COPY.carrierNative },
    ...refs.map(ref => ({ value: ref, label: carriers.includes(ref) ? comboLabelOfRef(ref, combos) : `${comboLabelOfRef(ref, combos)}${COLLAB_COPY.carrierMissing}` })),
  ]
}

export function showTaskKeyOf(value: unknown): boolean {
  return objectAt(value, 'tasks')?.['showKey'] === true
}
