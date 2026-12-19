/** Shared model picker. The panel markup follows ui/v2.0/src/model-picker/index.html. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'

import type { PickerExecutor, PickerTree } from './combo-picker-model.ts'
import { pickerDepth, pickerOptions, pickerResults } from './combo-picker-panel-data.ts'
import type { PanelRow } from './combo-picker-panel-data.ts'
import { PANEL_CSS } from './combo-picker-panel-style.ts'
import { sideFor } from './combo-picker-place.ts'
import { readRecent, recordRecent } from './combo-recent.ts'

export interface ComboPickerProps {
  readonly tree: PickerTree
  readonly executors: readonly PickerExecutor[]
  readonly selected: readonly string[]
  readonly onPick: (id: string) => void
  readonly attr: string
  readonly attrValue?: string
  readonly trigger: ReactNode
  readonly optionAttr: string
  readonly modelAttr: string
  readonly onOpen?: () => void
  readonly disabled?: boolean
  readonly room?: boolean
  readonly leadId?: string
}

type Placement = { left: number; edge: number; width: number; viewportHeight: number; side: 'top' | 'bottom' }

export function ComboPicker(p: ComboPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState('')
  const [recent, setRecent] = useState<readonly string[]>([])
  const [draftId, setDraftId] = useState<string>()
  const [placement, setPlacement] = useState<Placement>()
  const [panelHeight, setPanelHeight] = useState(0)
  const container = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const footer = useRef<HTMLElement>(null)
  const panelId = useId()
  const searchId = useId()
  const { accounts, rows } = pickerOptions(p.tree, p.executors, p.leadId)
  const current = p.selected.at(-1)
  const draft = rows.find(row => row.id === draftId)
  const depths = draft !== undefined && 'model' in draft && draft.model.submenu ? draft.model.leaves : []
  const remembered = rows.flatMap(row => 'model' in row ? row.model.leaves.filter(leaf => leaf.id === current) : [])[0]
  const depth = depths.find(leaf => leaf.effort === remembered?.effort && !leaf.disabled) ?? depths.find(leaf => !leaf.disabled)
  const { quick, rest, count } = pickerResults(rows, query, scope, recent)

  const close = () => { setOpen(false); trigger.current?.focus() }
  const pick = (row: PanelRow, id: string) => {
    if ('model' in row) recordRecent(row.id)
    close()
    p.onPick(id)
  }
  const chooseRow = (row: PanelRow) => {
    if ('member' in row) pick(row, row.id)
    else if (row.model.submenu) setDraftId(row.id)
    else if (row.model.leaves[0] !== undefined) pick(row, row.model.leaves[0].id)
  }

  useEffect(() => {
    if (!open) return
    const update = () => {
      const rect = trigger.current?.getBoundingClientRect()
      if (rect === undefined) return
      // GP's mobile composer starts after 10px workspace padding, 1px border and 10px composer padding.
      const narrow = window.innerWidth <= 680
      const inset = narrow ? 21 : 8
      const width = Math.min(500, window.innerWidth - 2 * inset)
      const left = narrow ? inset : Math.max(inset, Math.min(rect.left, window.innerWidth - width - inset))
      const side = sideFor(rect, 'top', window.innerHeight)
      const edge = side === 'top' ? window.innerHeight - rect.top + 6 : rect.bottom + 6
      setPlacement({ left, width, edge, viewportHeight: window.innerHeight, side })
    }
    const dismiss = (event: MouseEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    document.addEventListener('click', dismiss)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      document.removeEventListener('click', dismiss)
    }
  }, [open])
  useLayoutEffect(() => {
    const element = panel.current
    if (!open || element === null) return
    const measure = () => setPanelHeight(element.getBoundingClientRect().height)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(element)
    return () => observer.disconnect()
  }, [open, placement !== undefined])
  useEffect(() => { if (open && placement !== undefined) search.current?.focus() }, [open, placement !== undefined])
  useEffect(() => { if (results.current !== null) results.current.scrollTop = 0 }, [query, scope])

  const keyboard = (event: KeyboardEvent<HTMLElement>) => {
    const buttons = [...results.current?.querySelectorAll<HTMLButtonElement>('.model:not(:disabled)') ?? []]
    const index = buttons.findIndex(button => button === event.target)
    switch (event.key) {
      case 'Escape':
        event.preventDefault(); event.stopPropagation(); close(); break
      case 'ArrowDown':
        event.preventDefault(); buttons[Math.min(index + 1, buttons.length - 1)]?.focus(); break
      case 'ArrowUp':
        event.preventDefault(); (index <= 0 ? search.current : buttons[index - 1])?.focus(); break
      case 'ArrowRight':
        if (index < 0) break
        event.preventDefault(); footer.current?.querySelector<HTMLButtonElement>('.depths [aria-pressed=true], .confirm')?.focus(); break
      case 'ArrowLeft':
        if (index >= 0 || !(event.target instanceof Node) || !footer.current?.contains(event.target)) break
        event.preventDefault(); (buttons.find(button => button.dataset.model === draftId) ?? buttons[0] ?? search.current)?.focus(); break
      case 'Enter':
        if (event.target !== search.current) break
        event.preventDefault(); buttons[0]?.focus(); buttons[0]?.click(); break
    }
  }

  const accountButtons: readonly { id: string; name: string; status?: string }[] = [
    { id: '', name: '全部模型' },
    ...(p.room === true ? [{ id: 'members', name: '已有成员' }] : []),
    ...accounts,
  ]
  const renderRow = (row: PanelRow) => {
    const model = 'model' in row ? row.model : undefined
    const member = 'member' in row ? row.member : undefined
    const id = model?.leaves[0]?.id ?? row.id
    const disabled = model?.disabled === true || member?.disabledReason !== undefined
    return <button key={row.id} className="model dsh-menu-item" type="button" data-model={row.id}
      {...{ [model?.submenu === true ? p.modelAttr : p.optionAttr]: id }} data-availability={model?.availability}
      data-picked={p.selected.includes(id) || model?.leaves.some(leaf => p.selected.includes(leaf.id)) ? '' : undefined}
      aria-label={member?.reviewer ? `${row.name}成员，${row.detail}，续聊` : undefined}
      aria-pressed={row.id === draftId} aria-description={member?.disabledReason ?? model?.note}
      disabled={disabled} onClick={() => { chooseRow(row) }}>
      <span><strong>{row.name}</strong><small>{row.detail}</small></span>
      <span className="model-meta">{member === undefined ? undefined : '续聊'}</span>
    </button>
  }

  const top = placement === undefined ? undefined : Math.max(8, Math.min(
    placement.side === 'top' ? placement.viewportHeight - placement.edge - panelHeight : placement.edge,
    placement.viewportHeight - panelHeight - 8,
  ))

  return <span ref={container} lang="zh-CN" className="orkest-picker" style={{ display: 'inline-flex', minWidth: 0 }}>
    <style>{PANEL_CSS}</style>
    <span className="model-control">
      <button ref={trigger} className={`picker-trigger dsh-btn dsh-btn--ghost dsh-btn--sm${p.room ? ' model-combo' : ''}`} type="button"
        {...{ [p.attr]: p.attrValue ?? '' }} aria-controls={panelId} aria-expanded={open} disabled={p.disabled === true}
        onClick={() => {
          if (open) { close(); return }
          const stored = readRecent()
          const shortcuts = [...new Set(accounts.map(account => account.cli))].flatMap(cli => rows.find(row => 'account' in row && row.account.cli === cli && !row.model.disabled)?.id ?? []).slice(0, 3)
          p.onOpen?.(); setRecent(stored.length > 0 ? stored : shortcuts); setQuery(''); setScope('')
          setDraftId(rows.find(row => row.id === current || 'model' in row && row.model.leaves.some(leaf => leaf.id === current))?.id)
          setOpen(true)
        }}>{p.trigger}</button>
      {open && placement !== undefined && <section ref={panel} id={panelId} aria-label="选择成员或模型" className="picker dsh-menu" data-combo-panel=""
        onKeyDown={keyboard} style={{ left: placement.left, top, width: placement.width, maxHeight: placement.viewportHeight - 16 }}>
        <div className="picker-top" data-combo-filter="" data-combo-side={placement.side}>
          <label className="search dsh-input-wrap" htmlFor={searchId}>
            <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="9" cy="9" r="5.5" /><path d="M13.5 13.5L17 17" /></svg>
            <input ref={search} id={searchId} type="search" data-combo-filter-input="" aria-label="搜索模型、账号或成员" placeholder="搜索模型、账号或成员"
              autoComplete="off" value={query} onChange={event => { setQuery(event.target.value) }} />
          </label>
          <button id={panelId + '-close'} className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" type="button" aria-label="关闭选择器" onClick={close}>×</button>
        </div>
        <div className="picker-main">
          <nav className="accounts" aria-label="按账号筛选">
            {accountButtons.map(item => <button key={item.id} className="account dsh-menu-item" type="button"
              data-combo-account={item.id === '' || item.id === 'members' ? undefined : item.id} aria-pressed={scope === item.id} onClick={() => { setScope(item.id) }}>
              <strong>{item.name}</strong>
              {item.status !== undefined && <small><span className="dsh-state-dot" data-state="done" aria-hidden="true" />{item.status}</small>}
            </button>)}
          </nav>
          <section className="results" aria-label="搜索结果">
            <div className="results-heading"><h2>{query.trim() !== '' ? '搜索结果' : scope === '' ? '模型与成员' : accountButtons.find(item => item.id === scope)?.name ?? '已有成员'}</h2><span>{count} 项</span></div>
            <div ref={results} className="models" data-combo-results="">
              {quick.length > 0 && <><div className="row-group">快捷选择</div>{quick.map(renderRow)}<div className="row-group">全部模型</div></>}
              {rest.map(renderRow)}
              {count === 0 && <p className="empty" data-combo-filter-empty="">无匹配结果</p>}
            </div>
          </section>
        </div>
        <footer ref={footer} className="picker-footer">
          <span className="footer-label">{draft === undefined ? '选择一个模型' : 'account' in draft ? [draft.account.name, draft.name].join(' / ') : draft.name}</span>
          <div className="footer-actions">
            {depths.length > 0 && draft !== undefined && <>
              <div className="depths dsh-seg" role="group" aria-label="思考深度">
                {depths.map(leaf => <button key={leaf.id} className="dsh-seg-item" type="button" {...{ [p.optionAttr]: leaf.id }}
                  data-effort={leaf.effort} data-availability={leaf.availability} disabled={leaf.disabled} aria-pressed={leaf.id === depth?.id}
                  title={leaf.effort === undefined ? '使用 CLI 当前的默认思考深度' : undefined} aria-description={leaf.note}
                  onClick={() => { pick(draft, leaf.id) }}>{pickerDepth(leaf)}</button>)}
              </div>
              <button className="confirm dsh-btn dsh-btn--primary dsh-btn--sm" type="button" disabled={depth === undefined}
                onClick={() => { if (depth !== undefined) pick(draft, depth.id) }}>使用此组合</button>
            </>}
          </div>
        </footer>
      </section>}
    </span>
  </span>
}
