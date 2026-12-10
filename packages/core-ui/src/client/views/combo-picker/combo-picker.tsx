/**
 * BUG-20261017004 —— 模型组合两级选择（输入框「@ 成员」与新建页「模型组合 ▾」共用一个组件、一套样式）：
 * 照 dsh 原生输入框的模型选择，建在 dsh `Menu` 上——组标题 = 执行器 + 额度，模型行有深度可选时向右展开深度子菜单。
 * 数据见 `combo-picker-model.ts`；本文件只把它画成 `MenuEntry`，并放测试锚点（选项锚点名由调用方给）。
 * BUG-20261020002：带子菜单的 dsh Menu 不滚动，模型多了会落到视口外——打开时触发键上浮出过滤框（列表贴着它展开），
 * 每组只画前几项（`combo-picker-view.ts`），其余经「更多（N）…」限定到该执行器后过滤。
 * BUG-20261027001：下方放不下就整体朝上开、过滤框按菜单对齐方式摆放并夹在视口内（`combo-picker-place.ts`），列表不再压住过滤框。
 * @module @qiaozhi/orkest-core-ui/client/views/combo-picker/combo-picker
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry, MenuItem } from '@deepseek-ai/dsh-client-ui-primitives'

import type { ModelEffortsRefresh } from '@qiaozhi/orkest-core-service/types'

import { T } from '../styles.ts'
import { executorNameOf, locateOf, memberLabelOf } from './combo-picker-model.ts'
import type { PickerExecutor, PickerLeaf, PickerModel, PickerTree } from './combo-picker-model.ts'
import { visibleTreeOf } from './combo-picker-view.ts'
import { COMBO_LIST_CLASS, COMBO_LIST_CSS, FILTER_BOX_HEIGHT, filterBoxPlace, sideFor } from './combo-picker-place.ts'
import type { Side } from './combo-picker-place.ts'
import type { VisibleTree } from './combo-picker-view.ts'
import { readRecent, recordRecent } from './combo-recent.ts'
import { EFFORT_REFRESH_ITEM, refreshIdOf, refreshTargetOf } from './effort-refresh-copy.ts'
import type { EffortRefreshTarget } from './effort-refresh-copy.ts'
import { EffortRefreshTip } from './effort-refresh-tip.tsx'

export interface ComboPickerProps {
  readonly tree: PickerTree
  readonly executors: readonly PickerExecutor[]
  /** 已选的 id（输入框可多个，新建页一个）：叶子带 ✓，所在模型行带勾。 */
  readonly selected: readonly string[]
  readonly onPick: (id: string) => void
  /** 触发键上的数据锚点名与值（`data-mention-picker` / `data-new-entry-combo-menu`）。 */
  readonly attr: string
  readonly attrValue?: string
  readonly trigger: ReactNode
  /** 可选项上的锚点名：值 = 选中时交回的 id。 */
  readonly optionAttr: string
  /** 有深度子菜单的模型行上的锚点名：值 = 该模型默认变体（缺则第一个变体）的 id。 */
  readonly modelAttr: string
  /** 子菜单末尾的说明行（输入框：「换深度会新开会话」）。 */
  readonly effortHint?: string
  /** 什么都没有时菜单里显示的一行（读取中 / 离线）。 */
  readonly empty?: ReactNode
  readonly onOpen?: () => void
  readonly disabled?: boolean
  readonly side?: 'top' | 'bottom'
  readonly align?: 'start' | 'end'
  /** F040 UX-001：深度目录可重读的执行器，深度子菜单末尾给「不准？」；点开提示里的「重新读取」调它。 */
  readonly effortRefresh?: (executorId: string, model: string) => Promise<ModelEffortsRefresh>
  /** 触发键样式：缺省描边；新建页照 dsh 输入框用无描边（BUG-20261031003）。 */
  readonly triggerVariant?: 'outline' | 'ghost'
}

function Note({ note, disabled }: { note: string | undefined; disabled: boolean }): ReactNode {
  if (note === undefined) return null
  return <small data-combo-note="" data-catalog-stale={note === '目录未刷新' ? '' : undefined} style={{ marginLeft: 6, color: disabled ? T.tertiary : T.warnLabel }}>{note}</small>
}

function leafItem(leaf: PickerLeaf, p: ComboPickerProps, parentNote: string | undefined): MenuItem {
  const picked = p.selected.includes(leaf.id)
  return {
    id: leaf.id, disabled: leaf.disabled,
    label: (
      <span {...{ [p.optionAttr]: leaf.id }} data-effort={leaf.effort} data-availability={leaf.availability} data-picked={picked ? '' : undefined}>
        {leaf.label}{picked ? ' ✓' : ''}<Note note={leaf.note === parentNote ? undefined : leaf.note} disabled={leaf.disabled} />
      </span>
    ),
  }
}

function modelItem(model: PickerModel, p: ComboPickerProps): MenuItem {
  if (!model.submenu || model.disabled) {
    const lead = model.leaves[0] as PickerLeaf
    // 没有深度可选：点模型即选默认变体。全部不可用的有深度模型也画成一行置灰，不展开子菜单。
    return {
      id: model.submenu ? model.key : lead.id, disabled: model.disabled,
      label: <span {...(model.submenu ? { [p.modelAttr]: lead.id } : { [p.optionAttr]: lead.id })} data-availability={model.availability} data-picked={p.selected.includes(lead.id) ? '' : undefined}>{model.label}<Note note={model.note} disabled={model.disabled} /></span>,
    }
  }
  const lead = model.leaves[0] as PickerLeaf
  const hint: MenuItem[] = p.effortHint === undefined ? [] : [{ id: `${model.key}#hint`, disabled: true, label: <small data-effort-hint="">{p.effortHint}</small> }]
  return {
    id: model.key,
    label: <span {...{ [p.modelAttr]: lead.id }} data-availability={model.availability}>{model.label}<Note note={model.note} disabled={false} /></span>,
    submenu: [...model.leaves.map(l => leafItem(l, p, model.note)), ...hint, ...refreshItemOf(model, p)],
  }
}

/** 「不准？」：只给深度目录可重读的执行器（数据驱动，不按执行器名判断）。 */
function refreshItemOf(model: PickerModel, p: ComboPickerProps): MenuItem[] {
  const id = refreshIdOf(model, p.effortRefresh !== undefined)
  return id === undefined ? [] : [{ id, label: <small data-effort-refresh={model.key} style={{ color: T.tertiary }}>{EFFORT_REFRESH_ITEM}</small> }]
}

/** 「更多（N）…」行的 id 前缀：选它把过滤限定到该执行器，不选组合。 */
export const MORE_PREFIX = 'more:'

const fullView = (tree: PickerTree): VisibleTree => ({ members: tree.members, groups: tree.groups.map(group => ({ group, models: group.models, hidden: 0, hiddenAs: 'more' })), empty: false })

/** 菜单条目：已有成员组（有则在最上）→ 各执行器组（组标题 + 模型行 + 隐藏行提示），组间分隔线。`view` 缺省 = 全部。 */
export function pickerEntriesOf(p: ComboPickerProps, view: VisibleTree = fullView(p.tree)): MenuEntry[] {
  const out: MenuEntry[] = []
  if (view.members.length > 0) {
    out.push({ type: 'label', id: 'h:members', text: '已有成员' })
    for (const m of view.members) {
      out.push({ id: m.id, disabled: m.disabledReason !== undefined, label: <span {...{ [p.optionAttr]: m.id }} data-picked={p.selected.includes(m.id) ? '' : undefined}>{memberLabelOf(m, p.executors)}<Note note={m.disabledReason} disabled={m.disabledReason !== undefined} /></span> })
    }
  }
  for (const { group: g, models, hidden, hiddenAs } of view.groups) {
    if (out.length > 0) out.push({ type: 'separator', id: `s:${g.executorId}` })
    out.push({ type: 'label', id: `h:${g.executorId}`, text: g.heading })
    if (g.unavailable !== undefined) out.push({ id: `u:${g.executorId}`, disabled: true, label: <small data-executor-unavailable={g.executorId} style={{ color: T.tertiary }}>不可用：{g.unavailable}</small> })
    // F040 AC-016：组标题下一行说明（不阻塞派工，不可点）。
    if (g.note !== undefined) out.push({ id: `n:${g.executorId}`, disabled: true, label: <small data-executor-note={g.executorId} style={{ color: T.tertiary }}>{g.note}</small> })
    for (const m of models) out.push(modelItem(m, p))
    if (hidden > 0 && hiddenAs === 'more') out.push({ id: `${MORE_PREFIX}${g.executorId}`, label: <span data-combo-more={g.executorId} style={{ color: T.secondary }}>更多（{hidden}）…</span> })
    if (hidden > 0 && hiddenAs === 'narrow') out.push({ id: `narrow:${g.executorId}`, disabled: true, label: <small data-combo-narrow={g.executorId}>还有 {hidden} 项，继续输入</small> })
  }
  if (view.empty) out.push({ id: 'filter:empty', disabled: true, label: <small data-combo-filter-empty="">没有匹配的模型</small> })
  return out
}

/** 选中标记落在第一层哪些行：成员 / 无子菜单的模型（id 即叶子），以及含已选叶子的模型父行。 */
function selectedRowsOf(p: ComboPickerProps): string[] {
  const rows = [...p.selected]
  for (const g of p.tree.groups) for (const m of g.models) if (m.submenu && m.leaves.some(l => p.selected.includes(l.id))) rows.push(m.key)
  return rows
}

/**
 * 打开时的过滤框：在 Menu 的 anchor 里（点它不算点外面、↓ 进列表），fixed 定位在触发键朝菜单的一侧（向上展开放上方、向下放下方），
 * 按菜单 `align` 对齐、夹在视口内（BUG-20261027001），不盖住触发键——再点触发键照常关闭。
 */
function FilterBox({ rect, side, align, text, scopeName, inputRef, boxRef, onText, onClearScope }: {
  rect: DOMRect; side: Side; align: 'start' | 'end'; text: string; scopeName: string | undefined; inputRef: RefObject<HTMLInputElement>; boxRef: RefObject<HTMLDivElement>
  onText: (text: string) => void; onClearScope: () => void
}) {
  const place = filterBoxPlace(rect, side, align, window.innerWidth)
  return (
    <div ref={boxRef} data-combo-filter="" data-combo-side={side} style={{ position: 'fixed', left: place.left, top: place.top, height: FILTER_BOX_HEIGHT, width: place.width, zIndex: 30, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 6, padding: '2px 8px', borderRadius: 8, border: `1px solid ${T.border2}`, background: T.layer1 }}>
      {scopeName !== undefined && (
        <button type="button" data-combo-filter-scope="" title="清除限定" onClick={onClearScope}
          style={{ border: 0, background: 'transparent', padding: 0, color: T.secondary, cursor: 'pointer', whiteSpace: 'nowrap' }}>{scopeName}：×</button>
      )}
      <input ref={inputRef} data-combo-filter-input="" aria-label="过滤模型" placeholder="🔍 过滤模型…" value={text} onChange={e => { onText(e.target.value) }}
        // Home / End 留给输入框移动光标（Menu 在锚区会把它们当成走列表）。
        onKeyDown={e => { if (e.key === 'Home' || e.key === 'End') e.stopPropagation() }}
        style={{ flex: 1, minWidth: 0, border: 0, outline: 'none', background: 'transparent', font: 'inherit', padding: '4px 0' }} />
    </div>
  )
}

export function ComboPicker(p: ComboPickerProps) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [scope, setScope] = useState<string | undefined>(undefined)
  const [recent, setRecent] = useState<readonly string[]>([])
  const [rect, setRect] = useState<DOMRect | undefined>(undefined)
  const [side, setSide] = useState<Side>(p.side ?? 'bottom')
  const [tip, setTip] = useState<EffortRefreshTarget | undefined>(undefined)
  const anchorRef = useRef<HTMLSpanElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // dsh 0.2.2 的 Menu 去掉了 `getAnchorRect`、改为 CSS 锚点 `anchorRef`（411f157983）：锚到过滤框（打开时有），没有过滤框时锚到触发按钮——
  // 与原来「先取过滤框的矩形、再取触发按钮的」同一取法。Menu 每次渲染后重读 `current`，所以用取值器而不是固定元素。
  const menuAnchorRef = useMemo<RefObject<HTMLElement | null>>(() => ({ get current() { return boxRef.current ?? anchorRef.current } }), [])
  const filtering = text.trim() !== '' || scope !== undefined
  const view = visibleTreeOf(p.tree, { text: text.trim(), ...(scope === undefined ? {} : { scope }) }, p.selected, recent)
  const items = pickerEntriesOf(p, view)
  const close = (): void => { setOpen(false); setText(''); setScope(undefined) }
  const focusInput = (): void => { queueMicrotask(() => { inputRef.current?.focus() }) }
  useEffect(() => { if (open) inputRef.current?.focus() }, [open])
  // Esc 先清过滤 / 限定，再按一次才关：窗口捕获阶段先于 Menu 的文档捕获监听，preventDefault 后 Menu 跳过这次。
  useEffect(() => {
    if (!open || !filtering) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      setText(''); setScope(undefined); focusInput()
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [open, filtering])
  const menu = (
    <Menu
      open={open} portal dense align={p.align ?? 'start'} side={side} items={items} selectedIds={selectedRowsOf(p)} listClassName={COMBO_LIST_CLASS}
      anchorRef={menuAnchorRef}
      onClose={close}
      onSelect={id => {
        if (id.startsWith(MORE_PREFIX)) { setScope(id.slice(MORE_PREFIX.length)); setText(''); focusInput(); return }
        close()
        const target = refreshTargetOf(p.tree, p.executors, id)
        if (target !== undefined) { setTip(target); return }
        const hit = locateOf(p.tree, id)
        if (hit !== undefined) recordRecent(hit.model.key)
        p.onPick(id)
      }}
      anchor={(
        <span ref={anchorRef} style={{ display: 'inline-flex' }}>
          <Button size="sm" variant={p.triggerVariant ?? 'outline'} {...{ [p.attr]: p.attrValue ?? '' }} aria-haspopup="menu" aria-expanded={open} disabled={p.disabled === true}
            onClick={() => {
              if (open) { close(); return }
              const at = anchorRef.current?.getBoundingClientRect()
              p.onOpen?.(); setRecent(readRecent()); setRect(at)
              setSide(at === undefined ? (p.side ?? 'bottom') : sideFor(at, p.side ?? 'bottom', window.innerHeight)); setOpen(true)
            }}>{p.trigger}</Button>
          {open && <style>{COMBO_LIST_CSS}</style>}
          {open && rect !== undefined && (
            <FilterBox rect={rect} side={side} align={p.align ?? 'start'} text={text} scopeName={scope === undefined ? undefined : executorNameOf(scope, p.executors)} inputRef={inputRef} boxRef={boxRef}
              onText={setText} onClearScope={() => { setScope(undefined); focusInput() }} />
          )}
        </span>
      )}
    >
      {items.length === 0 ? p.empty : null}
    </Menu>
  )
  if (tip === undefined || p.effortRefresh === undefined) return menu
  return (
    <span style={{ position: 'relative', display: 'inline-flex' }}>
      {menu}
      <EffortRefreshTip target={tip} side={side} refresh={p.effortRefresh} onClose={() => { setTip(undefined) }} />
    </span>
  )
}
