/**
 * F056 T043 / F056-CODE-028（`UX-001`, `AC-014`, `AC-015`, `AC-016`）—— 浅色 / 深色主题与宿主外观双向同步。
 *
 * - 以宿主 `body[data-ds-dark-theme]` 与可选宿主偏好桥为权威来源；
 * - 监听宿主对 `body[data-ds-dark-theme]` 的变更（`MutationObserver`），宿主外观改选时立即清除本地旧覆盖并同步镜像到
 *   `documentElement` 与 Orkest 控件，重挂载工作面绝不拿旧本地值覆盖宿主选择；
 * - 写入失败时如实返回错误给调用方，不静默假装保存成功。
 * @module @qiaozhi/orkest-core-ui/client/theme-sync
 */

export type ThemeChoice = 'dark' | 'light'

export const THEME_STORAGE_KEY = 'orkest.theme.v1'

export interface HostThemeBridge {
  getTheme?(): ThemeChoice
  setTheme(choice: ThemeChoice): void | Promise<void>
  subscribe?(listener: (choice: ThemeChoice) => void): () => void
}

export interface ThemeDomLike {
  readonly documentElement: {
    readonly dataset: Record<string, string | undefined>
    setAttribute(name: string, value: string): void
    getAttribute(name: string): string | null
    readonly style: { colorScheme: string }
  }
  readonly body: {
    hasAttribute(name: string): boolean
    setAttribute(name: string, value: string): void
    removeAttribute(name: string): void
  } | null
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface ThemeSyncController {
  readTheme(): ThemeChoice
  applyTheme(choice: ThemeChoice): { readonly ok: true } | { readonly ok: false; readonly error: string }
  init(): () => void
  onExternalHostChange(explicitChoice?: ThemeChoice): void
  subscribe(listener: () => void): () => void
  setHostBridge(bridge: HostThemeBridge | undefined): void
}

function readDomTheme(doc: ThemeDomLike | undefined): ThemeChoice | undefined {
  if (doc === undefined) return undefined
  if (doc.body !== null) return doc.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
  const attr = doc.documentElement.dataset.theme ?? doc.documentElement.getAttribute('data-color-scheme')
  return attr === 'dark' || attr === 'light' ? attr : undefined
}

function mirrorRootTheme(doc: ThemeDomLike | undefined, choice: ThemeChoice): void {
  if (doc === undefined) return
  doc.documentElement.dataset.theme = choice
  doc.documentElement.setAttribute('data-color-scheme', choice)
  doc.documentElement.style.colorScheme = choice
}

function applyDomTheme(doc: ThemeDomLike | undefined, choice: ThemeChoice): void {
  if (doc === undefined) return
  mirrorRootTheme(doc, choice)
  if (doc.body !== null) {
    if (choice === 'dark') doc.body.setAttribute('data-ds-dark-theme', 'dark')
    else doc.body.removeAttribute('data-ds-dark-theme')
  }
}

export function createThemeSync(deps: {
  readonly getDoc: () => ThemeDomLike | undefined
  readonly getStorage: () => StorageLike | undefined
}): ThemeSyncController {
  const listeners = new Set<() => void>()
  let bridge: HostThemeBridge | undefined
  let bridgeUnsub: (() => void) | undefined
  let applyingLocally = false
  let observer: MutationObserver | undefined
  let lastAppliedChoice: ThemeChoice | undefined

  const emit = (): void => { for (const l of listeners) l() }

  const clearStored = (): void => {
    try { deps.getStorage()?.removeItem(THEME_STORAGE_KEY) } catch { /* ignore */ }
  }

  const readStored = (): ThemeChoice | undefined => {
    try {
      const raw = deps.getStorage()?.getItem(THEME_STORAGE_KEY)
      return raw === 'light' || raw === 'dark' ? raw : undefined
    } catch { return undefined }
  }

  const onExternalHostChange = (explicitChoice?: ThemeChoice): void => {
    if (applyingLocally) return
    const doc = deps.getDoc()
    const hostChoice = explicitChoice ?? readDomTheme(doc)
    if (hostChoice === undefined) return
    // F056-CODE-028：MutationObserver 与宿主事件可能在 applyTheme 复位 applyingLocally 后的微任务到达；
    // 若宿主当前主题与我们刚写入的 lastAppliedChoice 一致，属于自身写入回声，绝不清除本地存储！
    if (lastAppliedChoice !== undefined && hostChoice === lastAppliedChoice) {
      mirrorRootTheme(doc, hostChoice)
      emit()
      return
    }
    // 宿主外观发生了真正的外部切换：让出本地覆盖权，镜像并通知所有订阅方
    lastAppliedChoice = undefined
    clearStored()
    mirrorRootTheme(doc, hostChoice)
    emit()
  }

  return {
    readTheme(): ThemeChoice {
      const fromBridge = bridge?.getTheme?.()
      if (fromBridge !== undefined) return fromBridge
      const doc = deps.getDoc()
      const dom = readDomTheme(doc)
      if (dom !== undefined) return dom
      return readStored() ?? 'light'
    },
    applyTheme(choice: ThemeChoice) {
      const doc = deps.getDoc()
      applyingLocally = true
      try {
        lastAppliedChoice = choice
        if (bridge !== undefined) {
          void bridge.setTheme(choice)
        }
        applyDomTheme(doc, choice)
        observer?.takeRecords()
        const st = deps.getStorage()
        if (st !== undefined) st.setItem(THEME_STORAGE_KEY, choice)
        emit()
        return { ok: true }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      } finally {
        applyingLocally = false
      }
    },
    init() {
      const doc = deps.getDoc()
      const hostTheme = bridge?.getTheme?.()
      const dom = hostTheme ?? readDomTheme(doc)
      const stored = readStored()
      // F056-CODE-028：宿主持久桥在线时，宿主偏好为唯一权威；否则仅在首次加载（root 尚未同步）时恢复本地存储。
      const rootAlreadySynced = doc?.documentElement.dataset.theme === 'light' || doc?.documentElement.dataset.theme === 'dark'
      if (hostTheme !== undefined) {
        if (stored !== undefined && stored !== hostTheme && lastAppliedChoice !== stored) {
          clearStored()
        }
        mirrorRootTheme(doc, hostTheme)
        emit()
      } else if (rootAlreadySynced && dom !== undefined && (lastAppliedChoice === undefined || dom !== lastAppliedChoice)) {
        lastAppliedChoice = undefined
        clearStored()
        mirrorRootTheme(doc, dom)
        emit()
      } else if (stored !== undefined) {
        applyingLocally = true
        try {
          lastAppliedChoice = stored
          applyDomTheme(doc, stored)
          observer?.takeRecords()
        } finally {
          applyingLocally = false
        }
        emit()
      } else if (dom !== undefined) {
        mirrorRootTheme(doc, dom)
      }

      if (observer === undefined && typeof MutationObserver !== 'undefined' && doc?.body !== null && doc?.body !== undefined && doc.body instanceof Element) {
        observer = new MutationObserver(() => { onExternalHostChange() })
        observer.observe(doc.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
      }
      return () => {
        observer?.disconnect()
        observer = undefined
      }
    },
    onExternalHostChange,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setHostBridge(next: HostThemeBridge | undefined) {
      bridgeUnsub?.()
      bridgeUnsub = undefined
      bridge = next
      if (next !== undefined) {
        bridgeUnsub = next.subscribe?.(choice => { onExternalHostChange(choice) })
        const current = next.getTheme?.()
        if (current !== undefined) {
          mirrorRootTheme(deps.getDoc(), current)
          emit()
        }
      }
    },
  }
}

const defaultThemeSync = createThemeSync({
  getDoc: () => globalThis.document as unknown as ThemeDomLike | undefined,
  getStorage: () => { try { return globalThis.localStorage } catch { return undefined } },
})

export const readStoredTheme = (): ThemeChoice => defaultThemeSync.readTheme()
export const applyTheme = (choice: ThemeChoice) => defaultThemeSync.applyTheme(choice)
export const subscribeTheme = (listener: () => void): (() => void) => defaultThemeSync.subscribe(listener)
export const initThemeSync = (): (() => void) => defaultThemeSync.init()
export const registerHostThemeBridge = (bridge: HostThemeBridge | undefined): void => { defaultThemeSync.setHostBridge(bridge) }
