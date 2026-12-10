/**
 * F016-CODE-021：推荐缺省目标的组合可选口径，与 `facts.delivery()` 一致——事实里在场、且不是确定性离线（`available` / `unknown`）。
 * 缺席即不可选：delivery 已把确定性离线的组合剔掉了，缺席不能当「没说不可用」。能力推荐与系统出边落推荐共用。
 */
import { availabilityOf } from '@qiaozhi/orkest-core-domain'

import type { ComboFact } from './dispatch-types.ts'

export function comboSelectable(facts: readonly ComboFact[], comboRef: string): boolean {
  const fact = facts.find(c => c.comboRef === comboRef)
  return fact !== undefined && availabilityOf(fact) !== 'unavailable'
}
