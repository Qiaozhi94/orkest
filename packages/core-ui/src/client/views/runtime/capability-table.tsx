/**
 * F014 T021（spec FR-005）：能力位表——11 位穷尽，`approvals` / `approvals_active` 同行两格；✗ 带原因，`?` 写事实并给「重新探测」；声明与探测不一致如实列出。
 * BUG-20261109003：照基线 VS-28 三列（能力 / 取值 / 说明），✓ 行说明不写填充；来源（声明 / 探测 / 未知）挂在取值格的悬停与 `data-cap-source` 上，不另占一列。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/capability-table
 */
import type { RuntimeCapability } from '@qiaozhi/orkest-core-service/types'

import { approvalsBypassedOf, capabilityRowsOf, mismatchesOf, unprobedCountOf } from './runtime-model.ts'
import type { CapCell } from './runtime-model.ts'
import { Table } from './runtime-parts.tsx'

const markClass = (c: CapCell): string => (c.mark === '✓' ? 'cap-ok' : c.mark === '✗' ? 'cap-no' : 'cap-unknown')

/**
 * 审批一行的说明格（基线 VS-28 / VS-29「本机启用 ✗ 原因」）：协议支持的取值在取值格；说明格写本机启用与原因。
 * 协议不支持（✗ / ?）时它自己的原因必须在（FR-005），与本机启用同一句就只写一次。
 */
function ApprovalsCell({ row, active }: { row: CapCell; active: CapCell }) {
  const own = row.mark !== '✓' && row.reason !== '' ? row.reason : undefined
  const same = own !== undefined && own === active.reason
  return (
    <>
      <span data-cap-cell={active.id} data-cap-value={active.value} data-cap-source={active.source} title={`来源：${active.source}`}>
        <b className={markClass(active)}>本机启用 {active.mark}</b>
        {same ? <> <span data-cap-reason="">{own}</span></> : active.reason === '' ? null : <> {active.reason}</>}
      </span>
      {own !== undefined && !same && <> ｜ <span data-cap-reason="">{own}</span></>}
    </>
  )
}

export function CapabilityTable({ executorId, table, onRecheck, checking }: { executorId: string; table: readonly RuntimeCapability[]; onRecheck: () => void; checking: boolean }) {
  const unprobed = unprobedCountOf(table)
  const mismatches = mismatchesOf(table)
  return (
    <>
      <Table head={['能力', '取值', '说明']} className="caps" data-caps-table={executorId}>
        {capabilityRowsOf(table).map(r => (
          <tr key={r.id} data-cap-row={r.id} data-cap-value={r.value}>
            <td>{r.label}</td>
            <td className={markClass(r)} data-cap-source={r.source} title={`来源：${r.source}`}>{r.mark}</td>
            <td>{r.active === undefined ? (r.reason === '' ? null : <span data-cap-reason="">{r.reason}</span>) : <ApprovalsCell row={r} active={r.active} />}</td>
          </tr>
        ))}
      </Table>
      {approvalsBypassedOf(table) && <p data-approvals-note={executorId} className="rt-note">ⓘ 本机不经审批：派给它的活不会停下来等你确认，直接执行到底</p>}
      {unprobed > 0 && (
        <p data-caps-unknown={String(unprobed)} className="rt-unknown">
          ⚠ {unprobed} 位未探测 · 这台机器上还没跑过
          <button type="button" disabled={checking} onClick={onRecheck}>{checking ? '检查中…' : '重新探测'}</button>
        </p>
      )}
      {mismatches.length > 0 && (
        <div data-caps-mismatch={String(mismatches.length)}>
          {mismatches.map(m => <p key={m} className="rt-note warn">⚠ 声明与探测不一致：{m}</p>)}
        </div>
      )}
    </>
  )
}
