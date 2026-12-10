/**
 * F015 T024（`FR-010`, `UX-001`）—— 资源视图「产出」区（插件交互稿 AV-01–AV-04）：一个 Artifact 一组、revision 新的在前、
 * 只有最大 rev 标「当前」、默认全部收起；展开看回执（来源与质量照实标注）与正文（文本 / Markdown / 只元信息），可下载；
 * 内容缺失 / 校验失败只给原因、没有正文与下载；未登记的交付件逐条可见。只排版：数据与动作由 `resources-view.tsx` 给。
 * @module @qiaozhi/orkest-artifact/client/outputs-part
 */
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'

import type { ArtifactListView, RevisionContentView } from '../types.ts'
import { COPY } from './copy.ts'
import type { LabelOf } from './labels.ts'
import { ActionButton, GroupCard, ViewPart } from './parts.tsx'
import { contentViewOf, outputsPartOf, receiptRowsOf, revisionRowsOf } from './resources-model.ts'
import type { Query, RejectedNote, RevisionRowView } from './resources-model.ts'
import { S, T } from './styles.ts'

const MARKDOWN_LABELS: MarkdownLabels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }

/** 一个 revision 正文的读取态（键：持久引用）。 */
export type ContentQuery = { readonly status: 'loading' } | { readonly status: 'error'; readonly message: string } | { readonly status: 'done'; readonly value: RevisionContentView }

export interface OutputsHandlers {
  toggleRevision(key: string, ref: string): void
  download(ref: string): void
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

function Content(props: { query: ContentQuery | undefined; refValue: string; on: OutputsHandlers }) {
  const q = props.query
  if (q === undefined || q.status === 'loading') return <p data-content-view="loading" style={S.notice}>正在读取并校验内容…</p>
  if (q.status === 'error') return <p data-content-view="error" role="alert" style={{ ...S.notice, ...S.noticeWarn }}>内容暂时读不出来：{q.message}</p>
  const c = contentViewOf(q.value)
  return (
    <>
      {c.kind === 'unreadable' && <p data-content-unreadable={c.unreadable} role="alert" style={S.unreadable}>{c.text}</p>}
      {c.kind === 'markdown' && <div data-content-view="markdown" style={S.content}><MarkdownText text={c.text} labels={MARKDOWN_LABELS} variant="compact" /></div>}
      {c.kind === 'text' && <div data-content-view="text" style={S.content}><pre style={S.code}>{c.text}</pre></div>}
      {c.kind === 'meta' && <div data-content-view="meta" style={S.content}><p style={S.note}>{c.text}</p></div>}
      {(c.kind === 'text' || c.kind === 'markdown') && c.note !== undefined && <p style={S.note}>{c.note}</p>}
      {c.download && (
        <div style={S.actions}>
          <ActionButton action={{ action: 'download', label: COPY.actions.download }} onRefused={props.on.refused} data={{ 'revision-download': props.refValue }}
            onClick={() => { props.on.download(props.refValue) }} />
        </div>
      )}
    </>
  )
}

function RevisionRow(props: { row: RevisionRowView; labelOf: LabelOf; state: OutputsState; on: OutputsHandlers }) {
  const { row, state, on } = props
  const r = row.revision
  const open = state.openRevisions.has(row.key)
  const focused = state.focusedRevision === row.key
  const content = state.contents.get(r.ref)
  const badge = badgeOf(content)
  const receipt = receiptRowsOf(r, { dispatchLabel: props.labelOf(r.dispatchId).full, overlapWith: state.overlapWith(r.executionId) })
  return (
    <div ref={el => { on.revisionRef(row.key, el) }} data-revision={row.key} data-output-ref={r.outputRefId} data-focused={focused ? 'true' : undefined}
      style={focused ? { ...S.revRow, ...S.revRowFocused } : S.revRow}>
      <button type="button" aria-expanded={open} data-revision-toggle={row.key} style={S.revMain} onClick={() => { on.toggleRevision(row.key, r.ref) }}>
        <b style={{ color: T.label }}>r{row.rev}</b>
        <span>{row.line.slice(`r${String(row.rev)}`.length)}</span>
        {row.current && <em style={S.revCurrent}>当前</em>}
        {badge !== undefined && <em style={S.revBad}>{COPY.unreadableBadge[badge]}</em>}
      </button>
      {open && (
        <div style={S.revBody}>
          <dl data-receipt={`r${String(row.rev)}`} data-receipt-origin={r.contentOrigin} data-receipt-quality={r.snapshotQuality} style={S.receipt}>
            {receipt.map(f => (
              <div key={f.key} data-receipt-field={f.key} style={S.receiptRow}>
                <dt style={S.receiptDt}>{f.label}</dt>
                <dd title={f.title} style={{ ...S.receiptDd, ...(f.flag ? { color: T.warnLabel } : {}), ...(f.key === 'same' ? { color: T.secondary } : {}) }}>
                  {f.code === true ? <code style={S.receiptCode}>{f.value}</code> : f.value}
                </dd>
              </div>
            ))}
          </dl>
          <Content query={content} refValue={r.ref} on={on} />
        </div>
      )}
    </div>
  )
}

export function OutputsPart(props: { query: Query<ArtifactListView>; rejected: readonly RejectedNote[]; labelOf: LabelOf; now: Date; state: OutputsState; on: OutputsHandlers }) {
  const { query } = props
  const part = outputsPartOf(query, props.rejected.length)
  return (
    <ViewPart id="outputs" part={part} onRetry={props.on.retry}>
      {query.status === 'ready' && query.value.artifacts.map(a => (
        <GroupCard key={a.id} title={a.title} meta={`${a.path} · ${String(a.revisions.length)} 个 revision`} focused={false} data={{ 'artifact-group': a.id }}>
          {revisionRowsOf(a, props.labelOf, props.now).map(row => <RevisionRow key={row.key} row={row} labelOf={props.labelOf} state={props.state} on={props.on} />)}
        </GroupCard>
      ))}
      {props.rejected.map(n => <p key={n.key} data-declared-rejected={n.path} style={S.rejected}>{n.text}</p>)}
    </ViewPart>
  )
}
