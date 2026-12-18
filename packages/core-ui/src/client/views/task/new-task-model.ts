/**
 * F033 T020 / F038（`FR-006`、`UX-002`）—— 新建入口共用的纯模型：执行模型列表三态与说明、默认组合、本机记忆读写。
 *
 * 组合按 `FR-016` 三态呈现：不可用置灰写原因；未知可选并标注（「目录未刷新」/「状态未知」），不阻断。默认选本机上次选过的
 * 组合（浏览器本地记忆），取不到或已不在列表 / 已不可用时取第一个可用组合，再没有就取第一个未知组合。
 * @module @qiaozhi/orkest-core-ui/client/views/task/new-task-model
 */
import type { ComboOption } from '@qiaozhi/orkest-core-service/types'

/** 浏览器本地记住上次所选组合的三份独立记忆键（新建任务 / 新建独立会话 / 已有工作共享，均按用户与环境维度隔离，F056-CODE-027）。 */
export const REMEMBER_KEY = 'orkest:new-task-combo'
export const REMEMBER_SOLO_KEY = 'orkest:new-solo-combo'
export const REMEMBER_EXISTING_KEY = 'orkest:existing-work-combo'

export type ComboMemoryBucket = 'task' | 'room' | 'existing'

export interface ComboMemoryScope {
  readonly profileDir?: string | undefined
  readonly dataRoot?: string | undefined
  readonly workspace?: string | undefined
}

let activeMemoryScope: ComboMemoryScope | undefined

export function setComboMemoryScope(scope: ComboMemoryScope | undefined): void {
  activeMemoryScope = scope
}

export function getComboMemoryScope(): ComboMemoryScope | undefined {
  return activeMemoryScope
}

function scopeFingerprintOf(scope: ComboMemoryScope | undefined): string | undefined {
  if (scope === undefined) return undefined
  const raw = [scope.profileDir ?? '', scope.dataRoot ?? '', scope.workspace ?? ''].map(s => s.trim()).join('|')
  if (raw === '||') return undefined
  let h = 2166136261
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

export function rememberKeyOf(kind: ComboMemoryBucket, scope?: ComboMemoryScope): string {
  const base = kind === 'room' ? REMEMBER_SOLO_KEY : kind === 'existing' ? REMEMBER_EXISTING_KEY : REMEMBER_KEY
  const token = scopeFingerprintOf(scope)
  return token === undefined ? base : `${base}:${token}`
}

export type Availability = 'available' | 'unknown' | 'unavailable'

export const availabilityOf = (o: ComboOption): Availability => o.availability ?? 'available'

/** 组合在列表里的附注：不可用写原因；未知写「目录未刷新」/「状态未知」；可用无附注。 */
export function optionNoteOf(o: ComboOption): string | undefined {
  const a = availabilityOf(o)
  if (a === 'unavailable') return o.reason ?? '当前不可用'
  if (a === 'unknown') return o.catalogStale === true ? '目录未刷新' : '状态未知'
  return undefined
}

/** 默认组合：记住的（仍在列表且非不可用）→ 第一个可用 → 第一个未知 → 无。 */
export function defaultComboOf(options: readonly ComboOption[], remembered: string | undefined): string | undefined {
  const usable = (o: ComboOption) => availabilityOf(o) !== 'unavailable'
  const kept = options.find(o => o.comboRef === remembered && usable(o))
  return (kept ?? options.find(o => availabilityOf(o) === 'available') ?? options.find(usable))?.comboRef
}

export function readRemembered(storage: Pick<Storage, 'getItem'> | undefined, key: string = REMEMBER_KEY): string | undefined {
  try { return storage?.getItem(key) ?? undefined } catch { return undefined }
}

export function writeRemembered(storage: Pick<Storage, 'setItem'> | undefined, comboRef: string, key: string = REMEMBER_KEY): void {
  try { storage?.setItem(key, comboRef) } catch { /* 本地记忆只是便利，写不进不影响新建 */ }
}
