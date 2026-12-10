/**
 * F015 T024 —— VS-40 带行号的 hunk 视图、差异提示与 VS-41 恢复预览面板（React 移植）。
 * 行号由 `hunk-model.ts` 按 oldStart / newStart 累加，不重新求差；**不复用 dsh `DiffBlock`**（没有行号列且会重新求差）。
 * 恢复预览只预览与导出，按钮主文案不是「恢复」「回滚」（UX-002）。
 * @module @qiaozhi/orkest-artifact/client/diff-views
 */
import type { CSSProperties } from 'react'

import type { HunkRow } from './hunk-model.ts'
import { ActionButton } from './parts.tsx'
import type { DiffBody, RestoreView } from './resources-model.ts'
import { S, T } from './styles.ts'

const lineStyle = (kind: 'add' | 'del' | 'ctx'): CSSProperties => (kind === 'add' ? { ...S.hunkLine, ...S.hunkAdd } : kind === 'del' ? { ...S.hunkLine, ...S.hunkDel } : S.hunkLine)
const textStyle = (kind: 'add' | 'del' | 'ctx'): CSSProperties => ({ ...S.hunkText, color: kind === 'add' ? T.success : kind === 'del' ? T.error : T.secondary })

export function HunkView(props: { rows: readonly HunkRow[]; path: string }) {
  return (
    <div data-hunk-view={props.path} style={S.hunkView}>
      {props.rows.map((r, i) => {
        if (r.kind === 'head') return <div key={i} style={S.hunkHead}>{r.text}</div>
        if (r.kind === 'gap') return <div key={i} data-hunk-gap={String(r.hidden ?? 0)} style={S.hunkGap}>{r.text}</div>
        const kind = r.kind
        const oldNo = r.old === undefined ? '' : String(r.old)
        const newNo = r.new === undefined ? '' : String(r.new)
        return (
          <div key={i} data-hunk-row={kind} data-old={oldNo} data-new={newNo} style={lineStyle(kind)}>
            <span style={S.hunkNo}>{oldNo}</span><span style={S.hunkNo}>{newNo}</span><span style={textStyle(kind)}>{r.text}</span>
          </div>
        )
      })}
    </div>
  )
}

/** 差异正文：hunk 或一句话（二进制 / 超限 / 快照不完整 / 读取被拒），不留空白。 */
export function DiffBodyView(props: { body: DiffBody | undefined; path: string; loadingText?: string }) {
  const { body } = props
  if (body === undefined) return <p data-diff-notice="loading" style={{ ...S.notice, ...S.fullRow }}>{props.loadingText ?? '正在读取差异…'}</p>
  if (body.kind === 'hunks') return <div style={S.fullRow}><HunkView rows={body.rows} path={props.path} /></div>
  const warn = body.notice === 'snapshot_incomplete' || body.notice === 'error'
  return <p data-diff-notice={body.notice} style={{ ...S.notice, ...(warn ? S.noticeWarn : {}), ...S.fullRow }}>{body.text}</p>
}

export function RestorePreview(props: { view: RestoreView | undefined; path: string; loading: string; error?: string; onExport: () => void; onClose: () => void; onRefused: (r: string) => void }) {
  const { view } = props
  if (view === undefined) {
    return <p data-restore-preview={props.path} style={{ ...S.notice, ...(props.error === undefined ? {} : S.noticeWarn), ...S.fullRow }}>{props.error ?? props.loading}</p>
  }
  return (
    <section data-restore-preview={view.path} style={{ ...S.restore, ...S.fullRow }}>
      <header style={S.restoreHead}><strong style={{ fontSize: 12 }}>{view.title}</strong><small style={S.note}>{view.sub}</small></header>
      {view.warning.kind === 'modified'
        ? <p data-restore-warning="modified" style={S.restoreWarn}>⚠ {view.warning.text}</p>
        : <p data-restore-warning="none" style={S.note}>{view.warning.text}</p>}
      <DiffBodyView body={view.body} path={view.path} />
      <p style={S.note}>{view.note}</p>
      <div style={S.actions}>
        {view.actions.map(a => (
          <ActionButton key={a.action} action={a} onRefused={props.onRefused} data={{ [a.action === 'restore-export' ? 'restore-export' : 'restore-close']: view.path }}
            onClick={a.action === 'restore-export' ? props.onExport : props.onClose} />
        ))}
      </div>
    </section>
  )
}
