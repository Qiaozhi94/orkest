/**
 * F013 T023（`FR-008`；design §6「Orkest 行」）—— dsh 设置常规页的「Orkest」一行。Core 连上后读一次 `coreFacts()`，
 * readiness 变化时重读（Core 从未就绪变就绪后版本与数据目录才读得到）。
 * @module @qiaozhi/orkest-core-ui/client/settings/about-item
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import type { CoreReadiness, CoreReadinessState } from '../core-readiness.ts'
import { GeneralPreferences } from './general-preferences.tsx'
import { OrkestMark } from '../orkest-mark.tsx'
import { applyTheme, readStoredTheme, subscribeTheme } from '../theme-sync.ts'
import type { ThemeChoice } from '../theme-sync.ts'
import { T, muted } from '../views/styles.ts'
import { ABOUT_COPY, aboutOf } from './about-model.ts'
import type { FactsState } from './about-model.ts'
import type { SectionDeps } from './install-settings.ts'

const CHECKING: CoreReadinessState = { status: 'checking' }
const noSubscribe = (): (() => void) => () => undefined

export function aboutItemOf(deps: SectionDeps & { readonly readiness?: CoreReadiness }): () => ReactNode {
  return function OrkestAboutItem(): ReactNode {
    const session = useSyncExternalStore(deps.connection.subscribe, deps.connection.get)
    const readiness = useSyncExternalStore(deps.readiness?.subscribe ?? noSubscribe, deps.readiness?.get ?? (() => CHECKING))
    const [facts, setFacts] = useState<FactsState>({ status: 'loading' })
    const [copied, setCopied] = useState(false)
    const [themeError, setThemeError] = useState<string | undefined>()
    const theme = useSyncExternalStore(subscribeTheme, readStoredTheme)
    useEffect(() => {
      if (session === undefined) { setFacts({ status: 'error' }); return }
      let live = true
      session.api.coreFacts().then(f => { if (live) setFacts({ status: 'ready', facts: f }) }, () => { if (live) setFacts({ status: 'error' }) })
      return () => { live = false }
    }, [session, readiness.status])
    const view = aboutOf(facts, readiness)
    const copy = (): void => {
      void globalThis.navigator?.clipboard?.writeText(view.copyText).then(() => { setCopied(true); setTimeout(() => { setCopied(false) }, 1500) }, () => undefined)
    }
    return (
      <>
      <GeneralPreferences deps={deps} />
      <div data-settings-about="" data-settings-about-core={view.core.state} style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 0' }}>
        <span style={{ display: 'inline-flex', flexShrink: 0, color: T.label }}><OrkestMark /></span>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span data-settings-about-version="" style={{ color: T.label, fontWeight: 500 }}>{view.version}</span>
          <span style={muted}>
            {ABOUT_COPY.core}：<span data-settings-about-status="" style={{ color: view.core.state === 'unavailable' ? T.error : T.secondary }}>{view.core.text}</span>
            {view.core.details.length > 0 && <>（{view.core.details.join('；')}）</>}
          </span>
          <span style={{ ...muted, wordBreak: 'break-all' }}>{ABOUT_COPY.dataRoot}：<code data-settings-about-data="">{view.dataRoot}</code></span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12, color: T.secondary }}>
            <span>外观</span>
            <select
              data-theme-select=""
              aria-label="外观模式"
              value={theme}
              onChange={e => {
                const res = applyTheme(e.target.value === 'light' ? 'light' : 'dark' satisfies ThemeChoice)
                setThemeError(res.ok ? undefined : `外观保存失败：${res.error}`)
              }}
              style={{ font: 'inherit', fontSize: 12, padding: '2px 6px', borderRadius: 6, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }}
            >
              <option value="dark">深色</option>
              <option value="light">浅色</option>
            </select>
          </label>
          {themeError !== undefined && <span role="alert" data-theme-error="" style={{ color: T.error, fontSize: 12 }}>{themeError}</span>}
        </div>
        <Button size="sm" variant="outline" data-settings-about-copy="" onClick={copy}>{copied ? ABOUT_COPY.copied : ABOUT_COPY.copy}</Button>
      </div>
      </>
    )
  }
}
