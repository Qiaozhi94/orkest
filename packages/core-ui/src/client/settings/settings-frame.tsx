/** F056 在 settings.action 内适配宿主的设置窗口，沿用 dsh 的分类、关闭和焦点恢复。 */
import { useLayoutEffect, useRef, useState } from 'react'
import { WorkbenchIcon } from '../views/workbench-icon.tsx'
import type { OrkestSlots } from '../install.ts'
import { frameStyle } from './settings-style.ts'

// 通过 dsh 的公开图标插槽识别各分类，不依赖宿主翻译、样式类名或按钮序号。
type SectionGroup = 'general' | 'orkest' | 'plugins' | 'models' | 'agent-presets' | 'workbench'

function sectionIcon(name: Parameters<typeof WorkbenchIcon>[0]['name'], group: SectionGroup, shortLabel?: string) {
  return function SectionIcon() {
    const root = useRef<HTMLSpanElement>(null)
    const [label, setLabel] = useState('')
    useLayoutEffect(() => {
      const button = root.current?.closest('button')
      if (!button || group !== 'workbench') return
      button.disabled = true
      button.title = '工作台设置暂未开放'
      return () => { button.disabled = false; button.removeAttribute('title') }
    }, [])
    // 宿主图标座位位于 aria-hidden 容器。中文版改用原稿短标题时同步按钮名称，其他语言仍由宿主本地化。
    useLayoutEffect(() => {
      const button = root.current?.closest('button')
      if (!button || !shortLabel) return
      const sync = () => {
        const zh = button.matches(':lang(zh)')
        setLabel(zh ? shortLabel : '')
        if (zh) button.setAttribute('aria-label', shortLabel)
        else button.removeAttribute('aria-label')
      }
      const observer = new MutationObserver(sync)
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
      sync()
      return () => { observer.disconnect(); button.removeAttribute('aria-label') }
    }, [])
    return <span ref={root} data-pref-section={group} data-pref-notify={name === 'bell' ? '' : undefined} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <WorkbenchIcon name={name} size={17} />
      {label && <span data-pref-label="">{label}</span>}
    </span>
  }
}

// F058 负责启用工作台设置，此处仅展示入口的可用状态。
export function WorkbenchAvailability() {
  return <p role="status">工作台设置暂未开放。</p>
}

export const settingsIcons = {
  models: sectionIcon('box', 'models'),
  'agent-presets': sectionIcon('people', 'agent-presets'),
  general: sectionIcon('gear', 'general', '常规'),
  'orkest-collab': sectionIcon('people', 'orkest'),
  'orkest-executors': sectionIcon('terminal', 'orkest'),
  'orkest-repos': sectionIcon('branch', 'orkest'),
  'orkest-notify': sectionIcon('bell', 'orkest'),
  plugins: sectionIcon('box', 'plugins', '插件'),
  'orkest-brief': sectionIcon('home', 'workbench'),
}

// 仅当宿主只贡献了打开配置文件操作时移动该入口，其他插件贡献保持原样。
export function settingsFrameOf(slots: OrkestSlots) {
  return function SettingsFrame() {
    const [documentAction, setDocumentAction] = useState(false)
    useLayoutEffect(() => {
      const sync = () => {
        const other = slots.entriesOfSlot('settings.action').filter(e => e.options.id !== 'orkest-settings-frame')
        setDocumentAction(other.length === 1 && other[0]?.options.id === 'open-document')
      }
      sync()
      return slots.subscribe('settings.action', sync)
    }, [])
    return <Frame documentAction={documentAction} />
  }
}

function Frame({ documentAction }: { documentAction: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const [label, setLabel] = useState('')
  const [menu, setMenu] = useState(() => matchMedia('(max-width: 700px)').matches)
  useLayoutEffect(() => {
    const dialog = root.current?.closest<HTMLElement>('[role="dialog"]')
    const nav = dialog?.querySelector('nav')
    if (!dialog || !nav) return
    const media = matchMedia('(max-width: 700px)')
    const selected = () => nav.querySelector<HTMLElement>('button[aria-current="true"]')
    const sync = () => setLabel(selected()?.getAttribute('aria-label') ?? selected()?.textContent?.trim() ?? '')
    const observe = new MutationObserver(sync)
    observe.observe(nav, { subtree: true, attributes: true, attributeFilter: ['aria-current', 'aria-label'], childList: true, characterData: true })
    sync()
    const open = (event: MouseEvent) => {
      if (!(event.target instanceof Element && event.target.closest('button'))) return
      setMenu(false)
      requestAnimationFrame(() => title.current?.focus({ preventScroll: true }))
    }
    const resize = () => {
      if (!media.matches) setMenu(false)
      else if (nav.contains(document.activeElement)) setMenu(true)
    }
    const back = (event: KeyboardEvent) => {
      if (!media.matches || menu || event.key !== 'Escape' || event.defaultPrevented || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.keyCode === 229) return
      if (!(event.target instanceof Element) || event.target.closest('[role="menu"],[role="dialog"]') !== dialog) return
      event.preventDefault()
      setMenu(true)
    }
    nav.addEventListener('click', open)
    dialog.addEventListener('keydown', back)
    media.addEventListener('change', resize)
    // dsh 的 Tab 循环按 inert 排除分级导航中当前不可见的区域。
    const options = dialog.querySelector<HTMLElement>(':scope > nav + div + div')
    const visibility = () => {
      nav.inert = media.matches && !menu
      if (options) options.inert = media.matches && menu
      if (media.matches && menu) {
        const current = selected()
        if (current?.getClientRects().length) current.focus()
        else nav.querySelector<HTMLElement>('button:has([data-pref-section="general"])')?.focus()
      }
    }
    visibility()
    media.addEventListener('change', visibility)
    return () => {
      observe.disconnect()
      nav.removeEventListener('click', open)
      dialog.removeEventListener('keydown', back)
      media.removeEventListener('change', resize)
      media.removeEventListener('change', visibility)
      nav.inert = false
      if (options) options.inert = false
    }
  }, [menu])
  return <div ref={root} data-document-action={documentAction ? '' : undefined} data-settings-frame={menu ? 'menu' : 'detail'}>
    <style>{frameStyle}</style>
    {!menu && <button type="button" data-settings-back="" aria-label="返回设置分类" onClick={() => { setMenu(true) }}>
      <WorkbenchIcon name="back" size={15} />
    </button>}
    <h2 ref={title} tabIndex={-1}>{label}</h2>
    <span data-settings-close-glyph="" aria-hidden="true"><WorkbenchIcon name="close" size={15} /></span>
  </div>
}
