/**
 * F009 T018 — 协调载体选择（spec FR-005；基线 §B12 卡头 ⚙ → 本 Room 的协调载体，全局默认在 设置 › 任务与协作，F013）。
 * 候选取服务端 `carriers()`（协调载体清单 = 派工目标清单 ∪ dsh 原生路由，F005 design §4）；选择即 `set_carrier`；
 * 有 Room 覆盖时提供「恢复默认」（comboRef = null）。覆盖的载体已不在清单时仍列出并注明，不静默丢弃。
 * @module @qiaozhi/orkest-core-ui/client/views/task/carrier-model
 */
import { normalizeNativeRef } from '@qiaozhi/orkest-contracts'
import type { ComboOption } from '@qiaozhi/orkest-core-service/types'

import type { TaskAction } from './action-model.ts'
import { comboLabelOfRef } from './recommendation-model.ts'

export interface CarrierChoices {
  readonly options: readonly { readonly ref: string; readonly label: string; readonly current: boolean; readonly action: TaskAction }[]
  readonly clear?: { readonly label: string; readonly action: TaskAction }
}

export function carrierChoicesOf(roomId: string, carriers: readonly string[], combos: readonly ComboOption[], roomOverride: string | undefined): CarrierChoices {
  // F041 DQ-006 / DOC-021：已落盘的旧原生覆盖读出即归一，否则按字符串比较会被当成「不在清单」并与新形态并列两项。
  const override = roomOverride === undefined ? undefined : normalizeNativeRef(roomOverride)
  const refs = override !== undefined && !carriers.includes(override) ? [...carriers, override] : carriers
  return {
    options: refs.map(ref => ({
      ref,
      label: carriers.includes(ref) ? comboLabelOfRef(ref, combos) : `${comboLabelOfRef(ref, combos)}（不在当前协调载体清单）`,
      current: ref === override,
      action: { kind: 'set_carrier', roomId, comboRef: ref },
    })),
    ...(override === undefined ? {} : { clear: { label: '恢复默认', action: { kind: 'set_carrier', roomId, comboRef: null } } }),
  }
}
