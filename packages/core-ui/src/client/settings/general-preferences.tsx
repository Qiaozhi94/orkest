/** 常规页的 Orkest 偏好和宿主高级设置。保留宿主原有的可用性、操作与失败反馈。 */
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { fieldStatusText } from '@qiaozhi/orkest-contracts'
import { COLLAB_COPY, COLLAB_NS, showTaskKeyOf } from './collab-model.ts'
import { useFieldWrite } from './field-row.tsx'
import type { SectionDeps } from './install-settings.ts'
import { collabStyle } from './settings-style.ts'

interface Shortcut {
  target: HTMLButtonElement
  label: string
  disabled: boolean
}

// dsh 0.2.2 不公开外部 select 方法。只转发给仍挂载的宿主按钮，不复制配置文件打开逻辑。
function AdvancedSettings() {
  const root = useRef<HTMLDetailsElement>(null)
  const [items, setItems] = useState<Shortcut[]>([])
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const dialog = root.current?.closest('[data-shortcut-modal="settings"]')
    const nav = dialog?.querySelector(':scope > nav')
    const actions = nav?.nextElementSibling?.firstElementChild
    if (!nav || !actions) return
    const refresh = () => {
      const file = actions.querySelector<HTMLButtonElement>('[data-document-action] + div > button')
      const targets = Array.from(nav.querySelectorAll<HTMLButtonElement>('button:has([data-pref-section="models"], [data-pref-section="agent-presets"])'))
      if (file) targets.push(file)
      setItems(targets.map(target => ({ target, label: target.textContent?.trim() ?? '', disabled: target.disabled })))
      setError(file?.parentElement?.querySelector('[role="alert"]')?.textContent ?? '')
    }
    const observer = new MutationObserver(refresh)
    for (const element of [nav, actions]) observer.observe(element, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'data-document-action'],
    })
    refresh()
    return () => { observer.disconnect() }
  }, [])
  return <details ref={root} data-settings-advanced="" hidden={items.length === 0}>
    <summary>高级设置</summary>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingBlock: 12 }}>
      {items.map(({ target, label, disabled }) => <Button key={label} variant="outline" size="sm" disabled={disabled}
        onClick={() => { if (target.isConnected) target.click() }}>{label}</Button>)}
    </div>
    {error && <div role="alert">{error}</div>}
  </details>
}

export function GeneralPreferences({ deps }: { deps: SectionDeps }) {
  const form = deps.forms.get(COLLAB_NS)
  const snap = useSyncExternalStore(form.subscribe.bind(form), form.getSnapshot.bind(form))
  const write = useFieldWrite(deps.write)
  const failed = !['idle', 'saving', 'saved'].includes(write.status.kind)
  return <div data-orkest-preferences="">
    <style>{collabStyle}</style>
    {snap.status === 'ready' && <div className="pref-row" data-settings-field="show-key">
      <div className="pref-text"><label htmlFor="orkest-settings-show-key">{COLLAB_COPY.showKeyLabel}</label>
        <small>控制任务列表和标题中的编号显示</small></div>
      <div className="pref-value">
        <input type="checkbox" role="switch" id="orkest-settings-show-key" data-settings-input="show-key"
          checked={showTaskKeyOf(snap.value)} disabled={!snap.writable || write.status.kind === 'saving'}
          onChange={e => { void write.run({ ns: COLLAB_NS, path: ['tasks', 'showKey'], value: e.target.checked, revision: snap.revision }) }} />
      </div>
      <div className="pref-error" role={failed ? 'alert' : 'status'} data-settings-status={write.status.kind}>{fieldStatusText(write.status)}</div>
    </div>}
    <AdvancedSettings />
  </div>
}
