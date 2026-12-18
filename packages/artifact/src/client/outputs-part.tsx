/**
 * F056 FR-009 / F015 T024。左侧按文件分组，右侧只预览一个持久版本，默认最新。
 * 版本变更只比较相邻版本，历史区保留回执与下载。内容校验失败时只说明原因。
 * @module @qiaozhi/orkest-artifact/client/outputs-part
 */
import { useEffect } from 'react'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'

import type { ArtifactListView, ArtifactView, RevisionContentView } from '../types.ts'
import { COPY } from './copy.ts'
import type { LabelOf } from './labels.ts'
import { ActionButton, ViewPart } from './parts.tsx'
import { contentViewOf, outputsPartOf, receiptRowsOf, revisionRowsOf } from './resources-model.ts'
import type { Query, RejectedNote, RevisionRowView } from './resources-model.ts'
import { S, T } from './styles.ts'
import { groupFiles } from './version-model.ts'
import { AssetIcon, Source, VersionChanges, VersionPicker } from './version-panel.tsx'

declare const __ORKEST_OUTPUTS_CSS__: string

const MARKDOWN_LABELS: MarkdownLabels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }

/** 一个 revision 正文的读取态（键：持久引用）。 */
export type ContentQuery = { readonly status: 'loading' } | { readonly status: 'error'; readonly message: string } | { readonly status: 'done'; readonly value: RevisionContentView }

export interface OutputsHandlers {
  selectRevision(key: string): void
  download(ref: string): void
  openDispatch?(dispatchId: string, executionId?: string, outputRefId?: string): void
  refused(reason: string): void
  retry(): void
  revisionRef(key: string, el: HTMLElement | null): void
}

export interface OutputsState {
  readonly openRevisions: ReadonlySet<string>
  readonly contents: ReadonlyMap<string, ContentQuery>
  readonly focusedRevision: string | undefined
  /** 回执里「同一时段还有 <派工> 在写」的对方：执行 id → 对方派工标签。 */
  readonly overlapWith: (executionId: string) => string
}

function badgeOf(q: ContentQuery | undefined): 'missing' | 'hash_mismatch' | undefined {
  if (q?.status !== 'done') return undefined
  return q.value.status === 'missing' || q.value.status === 'hash_mismatch' ? q.value.status : undefined
}

function Content(props: { query: ContentQuery | undefined; retry: () => void }) {
  const q = props.query
  if (q === undefined || q.status === 'loading') return <p data-content-view="loading" style={S.notice}>正在读取并校验内容…</p>
  if (q.status === 'error') return <p data-content-view="error" role="alert" style={{ ...S.notice, ...S.noticeWarn }}>内容暂时读不出来：{q.message} <button type="button" className="plain" onClick={props.retry}>重新读取</button></p>
  const c = contentViewOf(q.value)
  return (
    <>
      {c.kind === 'unreadable' && <p data-content-unreadable={c.unreadable} role="alert" style={S.unreadable}>{c.text}</p>}
      {c.kind === 'markdown' && <div className="file-content" data-content-view="markdown"><MarkdownText text={c.text} labels={MARKDOWN_LABELS} variant="compact" /></div>}
      {c.kind === 'text' && <pre className="file-content" data-content-view="text">{c.text}</pre>}
      {c.kind === 'meta' && <div data-content-view="meta" style={S.content}><p style={S.note}>{c.text}</p></div>}
      {(c.kind === 'text' || c.kind === 'markdown') && c.note !== undefined && <p style={S.note}>{c.note}</p>}
    </>
  )
}

function Receipt({ row, state, on, labelOf }: { row: RevisionRowView; state: OutputsState; on: OutputsHandlers; labelOf: LabelOf }) {
  const r = row.revision
  const receipt = receiptRowsOf(r, { dispatchLabel: labelOf(r.dispatchId).full, overlapWith: state.overlapWith(r.executionId) })
  const content = state.contents.get(r.ref)
  return <>
    <dl data-receipt={`r${String(row.rev)}`} data-receipt-origin={r.contentOrigin} data-receipt-quality={r.snapshotQuality} style={S.receipt}>
      {receipt.map(f => (
        <div key={f.key} data-receipt-field={f.key} style={S.receiptRow}>
          <dt style={S.receiptDt}>{f.label}</dt>
          <dd title={f.title} style={{ ...S.receiptDd, ...(f.flag ? { color: T.warnLabel } : {}), ...(f.key === 'same' ? { color: T.secondary } : {}) }}>
            {f.key === 'dispatch' && on.openDispatch !== undefined ? (
              <button
                type="button"
                data-revision-open-dispatch={r.dispatchId}
                onClick={() => { on.openDispatch?.(r.dispatchId, r.executionId, r.outputRefId) }}
                style={{ border: 'none', padding: 0, background: 'transparent', color: T.brand, textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }}
              >
                {f.value}
              </button>
            ) : f.code === true ? <code style={S.receiptCode}>{f.value}</code> : f.value}
          </dd>
        </div>
      ))}
    </dl>
    {content?.status === 'done' && contentViewOf(content.value).download && (
      <div style={S.actions}>
        <ActionButton action={{ action: 'download', label: COPY.actions.download }} onRefused={on.refused}
          data={{ 'revision-download': r.ref }} onClick={() => { on.download(r.ref) }} />
      </div>
    )}
  </>
}

export function OutputsPart(props: {
  query: Query<ArtifactListView>; rejected: readonly RejectedNote[]; labelOf: LabelOf; now: Date
  selected: ArtifactView | undefined; onSelect(id: string): void; loadContent(ref: string): void
  state: OutputsState; on: OutputsHandlers
  historyOpen: boolean; onHistory(open: boolean): void
}) {
  const { query, selected, state, loadContent } = props
  const part = outputsPartOf(query, props.rejected.length)
  const rows = selected === undefined ? [] : revisionRowsOf(selected, props.labelOf, props.now)
  const row = rows.find(r => state.openRevisions.has(r.key)) ?? rows[0]
  const index = row ? rows.indexOf(row) : -1
  const target = rows[index + 1] ? row : rows[index - 1]
  const base = rows[index + 1] ?? row
  const r = row?.revision
  const ref = r?.ref
  const paired = base !== undefined && target !== undefined
  useEffect(() => {
    // 双版本在 VersionChanges 中一起读取。单版本也只读取固定引用。
    if (!paired && ref && !state.contents.has(ref)) loadContent(ref)
  }, [paired, ref, state.contents, loadContent])
  const rejected = props.rejected.map(n => <p key={n.key} data-declared-rejected={n.path} style={S.rejected}>{n.text}</p>)
  if (query.status !== 'ready' || !selected) return <ViewPart id="outputs" part={part} onRetry={props.on.retry}>{rejected}</ViewPart>
  const { on, labelOf } = props
  const choose = (next: RevisionRowView) => { on.selectRevision(next.key) }
  const focused = row !== undefined && row.key === state.focusedRevision
  return (
    <section data-view-part="outputs" data-part-state={part.state} data-artifact-layout="">
      <style>{__ORKEST_OUTPUTS_CSS__}</style>
      <div className="preview task-assets">
        <nav className="file-tree" data-artifact-files="" aria-label="交付文件">
          <div className="line sect"><h2>交付文件</h2><span className="count">{part.count}</span></div>
          {groupFiles(query.value.artifacts).map(([name, files]) => (
            <details key={name} open>
              <summary><AssetIcon name="folder" size={15} />{name}</summary>
              {files.map(file => (
                <button type="button" key={file.id} className="plain recent" data-artifact-file={file.path}
                  aria-current={file.id === selected.id ? 'true' : undefined} title={file.path} onClick={() => { props.onSelect(file.id) }}>
                  <AssetIcon name="file" size={15} />{file.path}
                </button>
              ))}
            </details>
          ))}
        </nav>
        {row && r ? (
          <section key={selected.id} className="panel padded" data-artifact-panel="" data-artifact-group={selected.id} data-revision={row.key}
            data-output-ref={r.outputRefId} data-focused={focused ? 'true' : undefined} ref={el => { on.revisionRef(row.key, el) }}>
            <div className="line wrap">
              <b title={selected.title}>{selected.path}</b>
              <VersionPicker rows={rows} row={row} select={choose} />
              <span className="grow" />
              <button type="button" disabled title="当前派工无法附加固定版本。" className="dsh-btn dsh-btn--primary dsh-btn--sm">引用到会话</button>
            </div>
            <div className="line wrap">
              <Source revision={r} labelOf={labelOf} now={props.now} on={on} />
              <span className="grow" /><small>{row.current ? '最新版本' : '历史版本'}</small>
            </div>
            {!row.current && <p className="muted" data-artifact-quote-blocked="" role="note">当前派工无法附加固定的历史版本。</p>}
            <div data-artifact-current={row.current ? row.rev : undefined} data-artifact-preview-rev={row.rev}>
              <Content query={state.contents.get(r.ref)} retry={() => { loadContent(r.ref) }} />
            </div>
            {base && target && <VersionChanges base={base.revision} target={target.revision} state={state} on={on} labelOf={labelOf} load={loadContent} />}
            <details className="asset-history" open={props.historyOpen} onToggle={e => { props.onHistory(e.currentTarget.open) }}>
              <summary data-revision-toggle={row.key}>版本历史 · {rows.length}</summary>
              {rows.map(item => {
                const badge = badgeOf(state.contents.get(item.revision.ref))
                return <button type="button" key={item.key} className="plain recent" data-history-version={item.rev}
                  aria-current={item.key === row.key ? 'true' : undefined} onClick={() => { choose(item) }}>
                  v{item.rev}{item.line.slice(1 + String(item.rev).length)}{item.key === row.key && ' · 当前查看'}
                  {badge !== undefined && <em style={S.revBad}>{COPY.unreadableBadge[badge]}</em>}
                </button>
              })}
              <Receipt row={row} state={state} on={on} labelOf={labelOf} />
            </details>
          </section>
        ) : <p role="status">{selected.path} 暂无可预览的版本</p>}
      </div>
      {rejected}
    </section>
  )
}
