/**
 * 打开 dsh 设置（运行时页「dsh 原生」的去配置、插件面板不在时的退路）。dsh 的设置壳不公开「打开设置」的入口，只能点它在竖栏的按钮
 * （Orkest 竖栏 `[data-rail-settings]` 里渲染的 `sidebar.settings`）。
 *
 * F052：dsh 0.2.2 起这个按钮是账号启动器（ui-settings-account `AccountMenu`，`aria-haspopup="menu"`）——点它先弹账号菜单
 * （Settings / Feedback / Sign in），设置要再点菜单里的「Settings」行；0.2.1 的按钮（ui-settings-general 的 fallback，
 * `aria-haspopup="dialog"`）直接打开设置。菜单行没有 id，文字随界面语言变，按行里的设置图标认（`IconSettingsOutlineMedium`
 * 渲染为 `svg[data-icon="dsw-icon-settings-outline-medium"]`）；菜单在下一次渲染才出现，短轮询等它。
 * @module @qiaozhi/orkest-core-ui/client/dsh-settings-opener
 */

/** 竖栏里 dsh 设置入口的按钮。 */
export const SETTINGS_TRIGGER = '[data-rail-settings] button'
/** 账号菜单里「设置」那一行（按设置图标认，不按文字）。 */
export const SETTINGS_MENU_ITEM = '[role="menuitem"]:has(svg[data-icon^="dsw-icon-settings-outline"])'

interface ClickableLike {
  click(): void
  getAttribute(name: string): string | null
}

/** 用到的 document 子集（单测给替身）。 */
export interface OpenerDocument {
  querySelector(selector: string): ClickableLike | null
}

/**
 * 打开 dsh 设置弹窗。
 * @param doc - 页面 document。
 * @param later - 排一次稍后重试（缺省 `setTimeout`）。
 * @returns 找到入口按钮并点了为 true；竖栏里没有设置入口为 false。
 */
export function openDshSettings(doc: OpenerDocument = document, later: (fn: () => void, ms: number) => void = (fn, ms) => { setTimeout(fn, ms) }): boolean {
  const trigger = doc.querySelector(SETTINGS_TRIGGER)
  if (trigger === null) return false
  if (trigger.getAttribute('aria-haspopup') !== 'menu') { trigger.click(); return true }
  // 菜单已开着再点会把它关掉。
  if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click()
  const pick = (left: number): void => {
    const item = doc.querySelector(SETTINGS_MENU_ITEM)
    if (item !== null) { item.click(); return }
    if (left > 0) later(() => { pick(left - 1) }, 50)
  }
  pick(20)
  return true
}

/** 通知插件只发出导航意图。由工作台等待宿主设置挂载，选中已注册的通知分类。 */
export function listenForNotifySettings(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const pick = (left: number): void => {
    const item = document.querySelector<HTMLButtonElement>('[role="dialog"] nav button:has([data-pref-notify])')
    if (item) item.click()
    else if (left > 0) timer = setTimeout(() => { pick(left - 1) }, 50)
  }
  const open = () => {
    clearTimeout(timer)
    if (openDshSettings()) pick(40)
  }
  document.addEventListener('orkest:open-notify-settings', open)
  return () => {
    clearTimeout(timer)
    document.removeEventListener('orkest:open-notify-settings', open)
  }
}
