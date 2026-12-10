/**
 * F016 T044 — 推荐草稿上的「附 N 条 Finding」只读条（UX-008）：实时读投影里的 `finding_brief`、不进正文、不能逐字编辑，
 * 可整条移除（发送时带 `dropFindingBrief`，Core 在写 pending_start 的同一步清空）。
 * @module @qiaozhi/orkest-core-ui/client/views/finding-brief-bar
 */
import { T } from './styles.ts'

export function FindingBriefBar(props: { count: number | undefined; dropped: boolean; onDrop: (dropped: boolean) => void }) {
  if (props.count === undefined) return null
  return (
    <div data-draft-finding-brief={props.dropped ? 'dropped' : String(props.count)} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      {props.dropped
        ? <span style={{ color: T.secondary }}>已移除随派工的 {props.count} 条 Finding</span>
        : <span>📎 附 {props.count} 条 Finding</span>}
      <button type="button" data-draft-finding-brief-toggle="" onClick={() => { props.onDrop(!props.dropped) }}
        style={{ border: 'none', background: 'none', color: T.brand, cursor: 'pointer', padding: 0, font: 'inherit' }}>
        {props.dropped ? '撤销移除' : '移除'}
      </button>
    </div>
  )
}
