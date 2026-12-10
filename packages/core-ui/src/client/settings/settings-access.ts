/**
 * F050（design §6「写入」）——设置页之外读写插件配置的入口：设置壳装上 Orkest 设置页时（`installSettingsSections`）把同一份
 * `configForms` 与写入依赖发布到这里，运行时页 agy tab 的账号小节据此读写 `orkest-executor-agy` 的 `label` / `accounts`。
 * 设置服务不在（宿主没给 `configForms` / `remote.settings`）时为 `undefined`，账号小节只读并写明原因。
 * @module @qiaozhi/orkest-core-ui/client/settings/settings-access
 */
import type { ConfigFormsLike, SettingsWriteDeps } from './settings-host.ts'

export interface SettingsAccess {
  readonly forms: ConfigFormsLike
  readonly write: SettingsWriteDeps
}

let current: SettingsAccess | undefined
const listeners = new Set<() => void>()
const notify = (): void => { for (const l of listeners) l() }

/** 发布（设置页装上时）；返回撤回函数（只撤回自己发布的那一份）。 */
export function publishSettingsAccess(access: SettingsAccess): () => void {
  current = access
  notify()
  return () => { if (current === access) { current = undefined; notify() } }
}

/** 当前可用的设置读写入口；没有为 `undefined`。 */
export function settingsAccess(): SettingsAccess | undefined { return current }

/** 订阅入口变化（`useSyncExternalStore` 用）。 */
export function subscribeSettingsAccess(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
