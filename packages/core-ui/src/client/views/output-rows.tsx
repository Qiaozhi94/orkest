/**
 * F015 T015 / BUG-20261215007 — Room 派工结果下方的精简 Diff 产出卡片（spec FR-008 / UX-004）。
 * - 统一任务会话与独立会话的视觉：紧凑卡片头部（文件总数 + 聚合 +N / -M + 折叠）+ 整行可点文件列表；
 * - 取消右侧冗余「打开」按钮，原位展示单文件 `+N / -M`（二进制显示 `Binary`，无快照差异显示 `—`，不硬造 0）；
 * - 超过 3 个产出文件默认展示前 3 行并提供「展开其余 N 个文件…」按钮；
 * - Artifact 能力不可用时保留行记录与 diff 统计，禁用跳转并就地展示不可用说明（ADR-0010 决策 4）。
 * @module @qiaozhi/orkest-core-ui/client/views/output-rows
 */
import { createContext, useContext, useState } from 'react'
import type { PluginCapabilityState } from '@qiaozhi/orkest-contracts'
import type { TaskViewFocus } from '@qiaozhi/orkest-contracts/client'
import { UI_DISABLED_OPACITY, UI_FONT_MONO, UI_RADIUS } from '@qiaozhi/orkest-contracts/ui-tokens'
import type { OutputDiffStat, RoomView } from '@qiaozhi/orkest-core-service/types'

import { WorkbenchIcon } from './workbench-icon.tsx'
import { RoomProcess } from './task/room-style.tsx'
import { diffStatusGlyphOf, OUTPUT_PREVIEW_LIMIT, outputGroupSummaryOf, outputRowsOf, visibleOutputRowsOf } from './output-row-model.ts'
import type { OutputRow } from './output-row-model.ts'
import { T } from './styles.ts'

/** 工作面提供：Artifact 能力状态、不可用原因与「打开」（切资源 tab 并带 focus）。 */
export interface ArtifactAccess {
  readonly state: PluginCapabilityState
  readonly reason: string
  open(focus: TaskViewFocus): void
}

export const ArtifactAccessContext = createContext<ArtifactAccess>({ state: 'absent', reason: '当前未安装', open: () => {} })

function statusBadgeStyle(status: OutputDiffStat['status']): { readonly color: string; readonly background: string } {
  switch (status) {
    case 'added': return { color: T.success, background: T.successBg }
    case 'deleted': return { color: T.error, background: T.errorBg }
    case 'renamed': return { color: T.warnLabel, background: T.warnBg }
    case 'modified': return { color: T.business, background: T.businessBg }
  }
}

function DiffStatLabel({ stat }: { stat: OutputDiffStat | undefined }) {
  if (stat === undefined) return <span data-output-diff="none" style={{ color: T.tertiary }}>—</span>
  if (stat.binary === true) return <span data-output-diff="binary" style={{ color: T.tertiary, fontWeight: 500 }}>Binary</span>
  const showAdded = stat.added > 0 || stat.deleted === 0
  const showDeleted = stat.deleted > 0
  return (
    <span data-output-diff="lines" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      {showAdded && <span data-output-added={stat.added} style={{ color: stat.added > 0 ? T.success : T.tertiary }}>+{stat.added}</span>}
      {showDeleted && <span data-output-deleted={stat.deleted} style={{ color: T.error }}>-{stat.deleted}</span>}
    </span>
  )
}

function OutputFileRow({ row, access, first }: { row: OutputRow; access: ArtifactAccess; first: boolean }) {
  const unavailable = row.open.kind === 'unavailable'
  const reason = unavailable ? `${row.open.text} · Artifact ${access.reason}` : undefined
  const label = row.fileName + (row.rev === undefined ? '' : ` · v${row.rev}`)
  const badge = row.diffStat === undefined ? undefined : statusBadgeStyle(row.diffStat.status)
  return (
    <div data-output-row={row.id} data-output-state={row.open.kind}
      style={{ borderTop: first ? undefined : `1px solid ${T.border}` }}>
      <button type="button" className="orkest-output-row-btn" data-output-open="" disabled={unavailable}
        title={reason ?? `${row.sourcePath ?? row.title} · ${row.kind}`}
        aria-label={`打开 ${label} · ${row.kind}`}
        onClick={() => { if (row.open.kind === 'focus') access.open(row.open.focus) }}
        style={{
          display: 'flex', alignItems: 'center', gap: 8, width: '100%', boxSizing: 'border-box',
          padding: '7px 12px', border: 0, background: 'transparent', color: T.label, font: 'inherit',
          textAlign: 'left', cursor: unavailable ? 'not-allowed' : 'pointer',
          opacity: unavailable ? UI_DISABLED_OPACITY : 1,
        }}>
        {row.diffStat !== undefined && badge !== undefined ? (
          <span aria-hidden="true" data-output-status={row.diffStat.status} style={{
            display: 'inline-grid', placeItems: 'center', width: 16, height: 16, flexShrink: 0,
            borderRadius: UI_RADIUS.xs, fontFamily: UI_FONT_MONO, fontSize: 10.5, fontWeight: 700,
            color: badge.color, background: badge.background,
          }}>{diffStatusGlyphOf(row.diffStat.status)}</span>
        ) : (
          <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0, color: T.tertiary }}>
            <WorkbenchIcon name="file" size={14} />
          </span>
        )}
        <span style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 6, overflow: 'hidden' }}>
          <span data-output-filename="" style={{
            fontFamily: UI_FONT_MONO, fontSize: 12.5, fontWeight: 600, color: T.label,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 0, maxWidth: '100%',
          }}>{row.fileName}</span>
          {row.dirPath !== undefined && (
            <span data-output-dirpath="" style={{
              fontFamily: UI_FONT_MONO, fontSize: 11.5, color: T.tertiary,
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0,
            }}>{row.dirPath}</span>
          )}
          {row.rev !== undefined && (
            <span data-output-rev={row.rev} style={{
              fontFamily: UI_FONT_MONO, fontSize: 11, color: T.secondary, background: T.layer2,
              borderRadius: UI_RADIUS.xs, padding: '0 5px', lineHeight: '17px', flexShrink: 0,
            }}>v{row.rev}</span>
          )}
        </span>
        <span style={{ flexShrink: 0, fontFamily: UI_FONT_MONO, fontVariantNumeric: 'tabular-nums', fontSize: 12, fontWeight: 600 }}>
          <DiffStatLabel stat={row.diffStat} />
        </span>
      </button>
      {reason !== undefined && (
        <div data-output-note="" role="note" style={{
          padding: '0 12px 6px 36px', fontSize: 11.5, lineHeight: '16px', color: T.warnLabel,
        }}>{reason}</div>
      )}
    </div>
  )
}

export function OutputRows({ view, dispatchId }: { view: RoomView | undefined; dispatchId: string }) {
  const taskRoom = useContext(RoomProcess) !== undefined
  const access = useContext(ArtifactAccessContext)
  const [cardOpen, setCardOpen] = useState(true)
  const [expandedAll, setExpandedAll] = useState(false)
  if (view === undefined) return null
  const rows = outputRowsOf(view, dispatchId, access.state)
  if (rows.length === 0) return null
  const summary = outputGroupSummaryOf(rows)
  const { visible, hiddenCount } = visibleOutputRowsOf(rows, expandedAll)
  const canExpandMore = rows.length > OUTPUT_PREVIEW_LIMIT
  const showTotalAdded = summary.totalAdded > 0 || summary.totalDeleted === 0
  const showTotalDeleted = summary.totalDeleted > 0

  return (
    <div data-output-rows={dispatchId} data-output-card="" style={{
      display: 'flex', flexDirection: 'column', border: `1px solid ${T.border}`, borderRadius: UI_RADIUS.md,
      background: T.layer1, overflow: 'hidden', marginTop: 8,
      ...(taskRoom ? { width: '100%', boxSizing: 'border-box' } : { marginLeft: 36, maxWidth: 724 }),
    }}>
      <button type="button" className="orkest-output-card-header" data-output-card-header="" aria-expanded={cardOpen}
        onClick={() => { setCardOpen(o => !o) }}
        style={{
          display: 'flex', alignItems: 'center', gap: 7, width: '100%', boxSizing: 'border-box',
          padding: '7px 12px', border: 0, borderBottom: cardOpen ? `1px solid ${T.border}` : 0,
          background: T.layer2, color: T.label, font: 'inherit', fontSize: 12.5, fontWeight: 600,
          textAlign: 'left', cursor: 'pointer',
        }}>
        <span aria-hidden="true" style={{ display: 'inline-flex', color: T.tertiary, flexShrink: 0 }}>
          <WorkbenchIcon name={cardOpen ? 'down' : 'next'} size={13} />
        </span>
        <span aria-hidden="true" style={{ display: 'inline-flex', color: T.secondary, flexShrink: 0 }}>
          <WorkbenchIcon name="file" size={13} />
        </span>
        <span style={{ flex: '1 1 auto', minWidth: 0 }}>{summary.count} 个产出文件</span>
        {summary.hasDiffStats && (
          <span data-output-summary-diff="" style={{
            display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0,
            fontFamily: UI_FONT_MONO, fontVariantNumeric: 'tabular-nums', fontSize: 12, fontWeight: 600,
          }}>
            {showTotalAdded && <span style={{ color: summary.totalAdded > 0 ? T.success : T.tertiary }}>+{summary.totalAdded}</span>}
            {showTotalDeleted && <span style={{ color: T.error }}>-{summary.totalDeleted}</span>}
          </span>
        )}
      </button>
      {cardOpen && (
        <div data-output-list="">
          {visible.map((row, idx) => <OutputFileRow key={row.id} row={row} access={access} first={idx === 0} />)}
          {canExpandMore && (
            <button type="button" className="orkest-output-expand" data-output-expand=""
              aria-expanded={expandedAll} onClick={() => { setExpandedAll(v => !v) }}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, width: '100%',
                boxSizing: 'border-box', padding: '6px 12px', border: 0, borderTop: `1px solid ${T.border}`,
                background: 'transparent', color: T.link, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer',
              }}>
              {expandedAll ? `收起至前 ${OUTPUT_PREVIEW_LIMIT} 个文件` : `展开其余 ${hiddenCount} 个文件…`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
