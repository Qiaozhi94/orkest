/**
 * F056-CODE-028 回归测试：主题同步尊重宿主偏好，宿主外观切换后重挂载绝不拿旧本地值覆盖，保存失败如实返回。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createThemeSync, THEME_STORAGE_KEY } from '../src/client/theme-sync.ts'
import type { ThemeDomLike } from '../src/client/theme-sync.ts'

function fakeDom(initialDark: boolean): ThemeDomLike & { readonly bodyAttrs: Map<string, string>; readonly rootAttrs: Map<string, string> } {
  const bodyAttrs = new Map<string, string>(initialDark ? [['data-ds-dark-theme', 'dark']] : [])
  const rootAttrs = new Map<string, string>()
  const dataset: Record<string, string | undefined> = {}
  return {
    bodyAttrs,
    rootAttrs,
    documentElement: {
      dataset,
      setAttribute: (k, v) => { rootAttrs.set(k, v) },
      getAttribute: k => rootAttrs.get(k) ?? null,
      style: { colorScheme: '' },
    },
    body: {
      hasAttribute: k => bodyAttrs.has(k),
      setAttribute: (k, v) => { bodyAttrs.set(k, v) },
      removeAttribute: k => { bodyAttrs.delete(k) },
    },
  }
}

test('F056-CODE-028：Orkest 选浅色后经宿主外观改深色，重挂载工作面绝不覆盖为浅色；刷新则保留生效选择', () => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
  const dom = fakeDom(true)
  const sync = createThemeSync({ getDoc: () => dom, getStorage: () => storage })

  // 1. 首次挂载：跟随宿主深色
  sync.init()
  assert.equal(sync.readTheme(), 'dark')
  assert.equal(dom.documentElement.dataset.theme, 'dark')

  // 2. 在 Orkest 常规行改为浅色
  const r = sync.applyTheme('light')
  assert.equal(r.ok, true)
  assert.equal(sync.readTheme(), 'light')
  assert.equal(dom.bodyAttrs.has('data-ds-dark-theme'), false)
  assert.equal(store.get(THEME_STORAGE_KEY), 'light')

  // 3. 宿主外观切回深色（即使工作面卸载期间没有 observer，重挂载 init 也不能把深色覆盖回浅色）
  dom.bodyAttrs.set('data-ds-dark-theme', 'dark')
  sync.init()
  assert.equal(sync.readTheme(), 'dark', '重挂载不得用旧本地值覆盖宿主已切换的深色')
  assert.equal(dom.bodyAttrs.has('data-ds-dark-theme'), true)
  assert.equal(dom.documentElement.dataset.theme, 'dark')
  assert.equal(store.get(THEME_STORAGE_KEY), undefined, '宿主接管后应清除过期本地覆盖')

  // 4. 在线收到宿主变更通知也会同步更新
  let notified = 0
  const off = sync.subscribe(() => { notified += 1 })
  dom.bodyAttrs.delete('data-ds-dark-theme')
  sync.onExternalHostChange()
  assert.equal(sync.readTheme(), 'light')
  assert.equal(dom.documentElement.dataset.theme, 'light')
  assert.ok(notified >= 1)
  off()
})

test('F056-CODE-028：浅切深后异步 MutationObserver 回调不清除本地键，宿主持久桥双向同步且刷新/重挂载不还原', async () => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
  // 1. 初始浅色，经 Orkest applyTheme('dark') 切换深色，随后微任务模拟 MutationObserver 延迟到达
  const dom = fakeDom(false)
  const sync = createThemeSync({ getDoc: () => dom, getStorage: () => storage })
  sync.init()
  assert.equal(sync.readTheme(), 'light')

  assert.equal(sync.applyTheme('dark').ok, true)
  // 模拟浏览器 MutationObserver 在 applyingLocally=false 之后的微任务回调
  await Promise.resolve()
  sync.onExternalHostChange()
  assert.equal(store.get(THEME_STORAGE_KEY), 'dark', '自身写入后的微任务回调绝不可清除 orkest.theme.v1')
  assert.equal(dom.bodyAttrs.has('data-ds-dark-theme'), true)
  assert.equal(dom.documentElement.dataset.theme, 'dark')

  // 2. 模拟整页刷新（新 controller + 初始浅色 DOM）：必须恢复 dark
  const reloadDom = fakeDom(false)
  const reloaded = createThemeSync({ getDoc: () => reloadDom, getStorage: () => storage })
  reloaded.init()
  assert.equal(reloaded.readTheme(), 'dark', '刷新后必须保持深色，绝不还原浅色')
  assert.equal(reloadDom.bodyAttrs.has('data-ds-dark-theme'), true)
  assert.equal(reloadDom.documentElement.dataset.theme, 'dark')

  // 3. 接入宿主持久偏好桥（模拟 ctx.theme）：浅→深→浅均直通宿主 setTheme 并响应宿主外部改色
  let hostScheme: 'light' | 'dark' = 'light'
  const hostListeners = new Set<(c: 'light' | 'dark') => void>()
  const bridgeDom = fakeDom(false)
  const bridgeStore = new Map<string, string>()
  const bridgeStorage = {
    getItem: (k: string) => bridgeStore.get(k) ?? null,
    setItem: (k: string, v: string) => { bridgeStore.set(k, v) },
    removeItem: (k: string) => { bridgeStore.delete(k) },
  }
  const bridged = createThemeSync({ getDoc: () => bridgeDom, getStorage: () => bridgeStorage })
  bridged.setHostBridge({
    getTheme: () => hostScheme,
    setTheme: c => {
      hostScheme = c
      if (c === 'dark') bridgeDom.bodyAttrs.set('data-ds-dark-theme', 'dark')
      else bridgeDom.bodyAttrs.delete('data-ds-dark-theme')
      for (const l of hostListeners) l(c)
    },
    subscribe: l => { hostListeners.add(l); return () => { hostListeners.delete(l) } },
  })
  assert.equal(bridged.applyTheme('dark').ok, true)
  assert.equal(hostScheme, 'dark', 'applyTheme 必须同步写入宿主持久偏好')
  assert.equal(bridged.readTheme(), 'dark')

  assert.equal(bridged.applyTheme('light').ok, true)
  assert.equal(hostScheme, 'light', '深切浅必须同步写入宿主持久偏好')
  assert.equal(bridged.readTheme(), 'light')

  // 宿主外部改色 → 同步到 root 与订阅方
  hostScheme = 'dark'
  bridgeDom.bodyAttrs.set('data-ds-dark-theme', 'dark')
  for (const l of hostListeners) l('dark')
  assert.equal(bridged.readTheme(), 'dark')
  assert.equal(bridgeDom.documentElement.dataset.theme, 'dark')
})

test('F056-CODE-028：本地存储写入失败时 applyTheme 返回失败而不是静默假成功', () => {
  const dom = fakeDom(false)
  const brokenStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceeded') },
    removeItem: () => undefined,
  }
  const sync = createThemeSync({ getDoc: () => dom, getStorage: () => brokenStorage })
  const res = sync.applyTheme('dark')
  assert.equal(res.ok, false)
  if (!res.ok) assert.match(res.error, /QuotaExceeded/u)
})
