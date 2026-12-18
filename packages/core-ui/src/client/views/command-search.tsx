/**
 * F038 T022（`FR-006` / `UX-004` / `AC-006`；design §6）—— v2.0 居中全局搜索对话框：
 * Orkest 搜索命令或左栏「搜索」打开；输入即在上方任务与会话列表上检索（`searchAll`）；↑↓ 选择、Enter 打开、Esc 关闭。
 * 只读已推送的投影，不新增 Core 检索接口；成员会话在传入前已剔除（静默失效 #39）。
 * @module @qiaozhi/orkest-core-ui/client/views/command-search
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { searchAll } from './command-search-model.ts'
import type { SearchInput, SearchResult, SearchStatus } from './command-search-model.ts'
import { agoText } from '../copy.ts'
import { WorkbenchIcon } from './workbench-icon.tsx'
import { searchCss } from './command-search-style.ts'
import { muted, T } from './styles.ts'

const KIND_LABEL: Readonly<Record<SearchResult['kind'], string>> = { task: '任务', room: '会话', native: '会话' }

export interface CommandSearchProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly tasks: SearchInput['tasks']
  readonly rooms: SearchInput['rooms']
  readonly native?: SearchInput['native']
  readonly onOpen: (result: SearchResult, activeQuery?: string) => void
  /** 数据源状态（读取中 / 读取失败）；缺省按已就绪。 */
  readonly status?: SearchStatus
  readonly onRetry?: () => void
  /** F056-CODE-020：受控查询与临时扩大到全部项目范围开关。 */
  readonly query?: string
  readonly onQueryChange?: (next: string) => void
  readonly scope?: string
  readonly expandAll?: boolean
  readonly onToggleExpandAll?: () => void
}

export function CommandSearch({ open, onClose, tasks, rooms, native = [], onOpen, status = { kind: 'ready' }, onRetry, query: controlledQuery, onQueryChange, scope = 'all', expandAll = false, onToggleExpandAll }: CommandSearchProps): ReactNode {
  const [localQuery, setLocalQuery] = useState('')
  const query = controlledQuery ?? localQuery
  const setQuery = (next: string): void => {
    if (onQueryChange !== undefined) onQueryChange(next)
    else setLocalQuery(next)
  }
  const [index, setIndex] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const [navigating, setNavigating] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const returnRef = useRef<Element | null>(null)
  const results = open ? searchAll({ tasks, rooms, native, query }) : []

  useEffect(() => {
    if (!open) return undefined
    returnRef.current = globalThis.document.activeElement
    if (controlledQuery === undefined) setLocalQuery('')
    dialog.current?.showModal()
    setNavigating(false); setIndex(0); inputRef.current?.focus()
    return () => { const el = returnRef.current; if (el instanceof HTMLElement && el.isConnected) el.focus() }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps -- 打开弹层时聚焦并恢复受控查询
  useEffect(() => { setIndex(0); setNavigating(false) }, [query])
  useEffect(() => {
    if (navigating) dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [navigating, index])
  useEffect(() => { if (index >= results.length) setIndex(results.length === 0 ? 0 : results.length - 1) }, [results.length, index])
  if (!open) return null

  const choose = (r: SearchResult | undefined): void => { if (r !== undefined) { onOpen(r, query); onClose() } }
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setNavigating(true)
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex(i => Math.min(i + 1, Math.max(0, results.length - 1))) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex(i => Math.max(0, i - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); choose(results[index]) }
  }

  return (
    <dialog ref={dialog} data-command-search="" role="dialog" aria-modal="true" aria-label="全局搜索" onCancel={e => { e.preventDefault(); onClose() }}
      onMouseDown={e => {
        if (e.target !== e.currentTarget) return
        const r = e.currentTarget.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) onClose()
      }}>
        <style>{searchCss}</style>
        <header><h2>搜索</h2>
          <button type="button" aria-label="关闭搜索" onClick={onClose}><WorkbenchIcon name="close" size={15} /></button>
        </header>
        <input ref={inputRef} type="search" data-command-search-input="" aria-label="搜索任务与会话" value={query} placeholder="搜索任务与会话"
          onChange={e => { setQuery(e.target.value) }} onKeyDown={onKeyDown} />
        <div data-search-range="">
          <small>{scope === 'all' || expandAll ? '全部项目' : tasks.find(t => t.projectId === scope)?.projectTitle ?? rooms.find(r => r.projectId === scope)?.projectTitle ?? '当前范围'}</small>
          {scope !== 'all' && onToggleExpandAll !== undefined && (
            <button type="button" data-command-search-expand-all="" aria-pressed={expandAll} onClick={onToggleExpandAll}>
              {expandAll ? '仅当前范围' : '搜索全部项目'}
            </button>
          )}
        </div>
        {status.kind === 'loading' && <div data-command-search-state="loading" aria-busy="true" role="status" style={{ ...muted, padding: '6px 12px' }}>{status.text}</div>}
        {status.kind === 'error' && (
          <div data-command-search-state="error" role="alert" style={{ color: T.error, fontSize: 12, padding: '6px 12px', display: 'flex', gap: 8, alignItems: 'baseline' }}>
            <span>{status.text}</span>
            {onRetry !== undefined && <button type="button" data-command-search-retry="" onClick={onRetry} style={{ border: `1px solid ${T.border2}`, borderRadius: 6, background: 'transparent', color: T.label, font: 'inherit', cursor: 'pointer' }}>重试</button>}
          </div>
        )}
        <div data-command-search-results="" role="listbox" aria-label="搜索结果" data-navigating={navigating}>
          {results.length === 0
            ? <div data-command-search-empty="" style={{ ...muted, padding: '10px 12px' }}>{query.trim() === '' ? '输入关键字检索任务与会话' : status.kind === 'ready' ? '没有命中' : '暂无命中'}</div>
            : results.map((r, i) => (
              <button key={`${r.kind}:${r.id}`} type="button" role="option" aria-selected={i === index} data-command-search-hit={`${r.kind}:${r.id}`} data-search-project={r.projectId ?? ''}
                onMouseEnter={() => { setNavigating(false); setIndex(i) }} onClick={() => { choose(r) }}>
                <WorkbenchIcon name={r.kind === 'task' ? 'task' : 'chat'} />
                <span>
                  <strong>{r.key !== undefined && <span data-search-key="">{r.key} · </span>}{r.title}</strong>
                  <small>
                    <span data-command-search-kind={r.kind}>{KIND_LABEL[r.kind]}</span>
                    {r.snippet !== undefined
                      ? <span data-command-search-snippet=""> · {r.snippet.before}<mark style={{ background: T.warnBg, color: 'inherit' }}>{r.snippet.hit}</mark>{r.snippet.after}</span>
                      : r.subtitle !== undefined && ` · ${r.subtitle}`}
                    {r.projectTitle !== undefined && <span data-search-project-title=""> · {r.projectTitle}</span>}
                  </small>
                </span>
                <time dateTime={r.at}>{agoText(r.at)}</time>
              </button>
            ))}
        </div>
    </dialog>
  )
}
