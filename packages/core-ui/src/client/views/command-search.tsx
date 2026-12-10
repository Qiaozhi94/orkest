/**
 * F038 T022（`FR-006` / `UX-004` / `AC-006`；design §6）—— 顶部全局搜索弹层（基线 `command-overlay` 形态）：
 * Orkest 搜索命令或左栏「搜索」打开；输入即在上方任务与会话列表上检索（`searchAll`）；↑↓ 选择、Enter 打开、Esc 关闭。
 * 只读已推送的投影，不新增 Core 检索接口；成员会话在传入前已剔除（静默失效 #39）。
 * @module @qiaozhi/orkest-core-ui/client/views/command-search
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { searchAll } from './command-search-model.ts'
import type { SearchInput, SearchResult, SearchStatus } from './command-search-model.ts'
import { muted, T } from './styles.ts'

const KIND_LABEL: Readonly<Record<SearchResult['kind'], string>> = { task: '任务', room: '会话', native: '会话' }

export interface CommandSearchProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly tasks: SearchInput['tasks']
  readonly rooms: SearchInput['rooms']
  readonly native?: SearchInput['native']
  readonly onOpen: (result: SearchResult) => void
  /** 数据源状态（读取中 / 读取失败）；缺省按已就绪。 */
  readonly status?: SearchStatus
  readonly onRetry?: () => void
}

export function CommandSearch({ open, onClose, tasks, rooms, native = [], onOpen, status = { kind: 'ready' }, onRetry }: CommandSearchProps): ReactNode {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const returnRef = useRef<Element | null>(null)
  const results = open ? searchAll({ tasks, rooms, native, query }) : []

  useEffect(() => {
    if (!open) return undefined
    returnRef.current = globalThis.document.activeElement
    setQuery(''); setIndex(0); inputRef.current?.focus()
    return () => { const el = returnRef.current; if (el instanceof HTMLElement && el.isConnected) el.focus() }
  }, [open])
  useEffect(() => { setIndex(0) }, [query])
  useEffect(() => { if (index >= results.length) setIndex(results.length === 0 ? 0 : results.length - 1) }, [results.length, index])
  if (!open) return null

  const choose = (r: SearchResult | undefined): void => { if (r !== undefined) { onOpen(r); onClose() } }
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex(i => Math.min(i + 1, Math.max(0, results.length - 1))) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex(i => Math.max(0, i - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); choose(results[index]) }
  }

  return (
    <div data-command-search="" role="dialog" aria-modal="true" aria-label="全局搜索" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '12vh', background: 'rgba(0,0,0,0.25)' }}>
      <div style={{ width: 'min(560px, 92vw)', background: T.layer1, border: `1px solid ${T.border}`, borderRadius: 10, boxShadow: '0 10px 40px rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <input ref={inputRef} data-command-search-input="" aria-label="搜索任务与会话" value={query} placeholder="搜索任务与会话"
          onChange={e => { setQuery(e.target.value) }} onKeyDown={onKeyDown}
          style={{ font: 'inherit', padding: '10px 12px', border: 'none', borderBottom: `1px solid ${T.border}`, background: T.bg, color: T.label, outline: 'none' }} />
        {status.kind === 'loading' && <div data-command-search-state="loading" aria-busy="true" role="status" style={{ ...muted, padding: '6px 12px' }}>{status.text}</div>}
        {status.kind === 'error' && (
          <div data-command-search-state="error" role="alert" style={{ color: T.error, fontSize: 12, padding: '6px 12px', display: 'flex', gap: 8, alignItems: 'baseline' }}>
            <span>{status.text}</span>
            {onRetry !== undefined && <button type="button" data-command-search-retry="" onClick={onRetry} style={{ border: `1px solid ${T.border2}`, borderRadius: 6, background: 'transparent', color: T.label, font: 'inherit', cursor: 'pointer' }}>重试</button>}
          </div>
        )}
        <div data-command-search-results="" role="listbox" style={{ maxHeight: 320, overflow: 'auto' }}>
          {results.length === 0
            ? <div data-command-search-empty="" style={{ ...muted, padding: '10px 12px' }}>{query.trim() === '' ? '输入关键字检索任务与会话' : status.kind === 'ready' ? '没有命中' : '暂无命中'}</div>
            : results.map((r, i) => (
              <button key={`${r.kind}:${r.id}`} type="button" role="option" aria-selected={i === index} data-command-search-hit={`${r.kind}:${r.id}`}
                onMouseEnter={() => { setIndex(i) }} onClick={() => { choose(r) }}
                style={{ width: '100%', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 8px', textAlign: 'left', padding: '6px 12px', border: 'none', background: i === index ? T.hover : 'transparent', color: T.label, font: 'inherit', cursor: 'pointer' }}>
                <span data-command-search-kind={r.kind} style={{ ...muted, gridRow: 'span 2' }}>{KIND_LABEL[r.kind]}</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.key !== undefined && <span data-search-key="" style={{ color: T.secondary, marginRight: 6 }}>{r.key}</span>}{r.title}</span>
                {r.snippet !== undefined
                  ? <span data-command-search-snippet="" style={muted}>{r.snippet.before}<mark style={{ background: T.warnBg, color: 'inherit' }}>{r.snippet.hit}</mark>{r.snippet.after}</span>
                  : r.subtitle !== undefined && <span style={muted}>{r.subtitle}</span>}
              </button>
            ))}
        </div>
        <div style={{ ...muted, padding: '6px 12px', borderTop: `1px solid ${T.border}` }}>↑↓ 选择 · Enter 打开 · Esc 关闭</div>
      </div>
    </div>
  )
}
