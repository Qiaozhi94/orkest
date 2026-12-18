/** 交付文件的正文、版本差异和来源。版本选择只改变预览，不修改任务或草稿。 */
import { useEffect, useMemo, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RevisionView } from '../types.ts'
import { clockText, type LabelOf } from './labels.ts'
import type { ContentQuery, OutputsHandlers, OutputsState } from './outputs-part.tsx'
import type { RevisionRowView } from './resources-model.ts'
import { compareVersions } from './version-model.ts'

const paths = {
  folder: 'M3 19V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1ZM3 10h18',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h6',
  branch: 'M6 3v12m3 3a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm12-12a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM18 9c0 7-9 3-10 7',
  down: 'm6 9 6 6 6-6',
  next: 'm9 6 6 6-6 6',
}
export function AssetIcon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7"><path d={paths[name]} /></svg>
}

export function VersionPicker({ rows, row, select }: {
  rows: readonly RevisionRowView[]; row: RevisionRowView; select: (row: RevisionRowView) => void
}) {
  const [open, setOpen] = useState(false)
  return <Menu open={open} portal onClose={() => { setOpen(false) }}
    items={rows.map(r => ({ id: r.key, label: <span data-artifact-version={r.rev}>v{r.rev}{r.current && ' · 最新'}{r.key === row.key && ' ✓'}</span> }))}
    onSelect={key => {
      const next = rows.find(r => r.key === key)
      if (next) select(next)
      setOpen(false)
    }}
    anchor={<button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-version-picker="" aria-label={`文件版本 v${String(row.rev)}`} aria-expanded={open} onClick={() => { setOpen(!open) }}>
      v{row.rev}<AssetIcon name="down" />
    </button>} />
}

export function Source({ revision: r, on, labelOf, now }: {
  revision: RevisionView; on: OutputsHandlers; labelOf: LabelOf; now?: Date
}) {
  const text = now ? `${labelOf(r.dispatchId).title} · ${clockText(r.createdAt, now)} 交付` : `v${String(r.rev)} 原派工`
  if (!on.openDispatch) return <small>{text}</small>
  return <button type="button" className="plain subtle" data-version-source={r.rev}
    onClick={() => { on.openDispatch?.(r.dispatchId, r.executionId, r.outputRefId) }}>{text}<AssetIcon name="next" size={13} /></button>
}

function VersionDiff({ before, after }: { before: ContentQuery | undefined; after: ContentQuery | undefined }) {
  const result = useMemo(() => {
    if (before?.status === 'error' || after?.status === 'error') return { notice: '版本读取失败，无法比较。' }
    if (before?.status !== 'done' || after?.status !== 'done') return { notice: '正在校验两个版本…' }
    return compareVersions(before.value, after.value)
  }, [before, after])
  if ('notice' in result) return <p className="muted" data-version-diff-note="">{result.notice}</p>
  return <pre className="asset-diff">{result.lines.map(({ kind, text }, i) =>
    <span key={i} className={kind}>{kind === 'added' ? '+ ' : kind === 'removed' ? '− ' : '  '}{text}</span>)}</pre>
}

export function VersionChanges({ base, target, state, on, labelOf, load }: {
  base: RevisionView; target: RevisionView; state: OutputsState; on: OutputsHandlers; labelOf: LabelOf; load: (ref: string) => void
}) {
  const before = state.contents.get(base.ref)
  const after = state.contents.get(target.ref)
  useEffect(() => {
    if (!before) load(base.ref)
    if (!after) load(target.ref)
  }, [base.ref, target.ref, before, after, load])
  const blocked = '当前派工无法附加两个固定版本的差异。'
  return <details className="diff" open data-revision-pair={`r${String(base.rev)}->r${String(target.rev)}`}
    data-revision-base-id={base.outputRefId} data-revision-target-id={target.outputRefId}>
    <summary>版本变更 · v{base.rev} → v{target.rev}</summary>
    <VersionDiff before={before} after={after} />
    <div className="line wrap">
      <Source revision={base} on={on} labelOf={labelOf} />
      <Source revision={target} on={on} labelOf={labelOf} />
      <button type="button" disabled title={blocked} className="dsh-btn dsh-btn--outline dsh-btn--sm"><AssetIcon name="branch" />引用版本差异</button>
      {(before?.status === 'error' || after?.status === 'error') && <button type="button" className="plain" onClick={() => {
        if (before?.status === 'error') load(base.ref)
        if (after?.status === 'error') load(target.ref)
      }}>重新读取</button>}
    </div>
    <p className="muted">{blocked}</p>
  </details>
}
