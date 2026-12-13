/**
 * F033 T059（`FR-017`）—— 派工消息头上的处置与说明（原在时间线上方的在飞区）：
 * - 执行状态未知（`unknown`）：「重新探测」「放弃」（F003 IR-005）；
 * - 审批：协议不支持显示置灰说明；本机审批说明由 `approvalsNoteOf` 判定（F003 FR-010 / F007 UX-003）。
 * - F018 UX-003：该执行器在任务当前审批档下的已知例外（不经 Orkest、不受红线保护的调用）；
 * 紧随「名字 · 状态 · 耗时」之后渲染；终态执行不再显示处置按钮。
 * - F018 design §5.5：成员进程「仍按旧策略」（Core 在 RoomView 的 `staleApprovalProcesses` 里判定：启动档与当前档在执行器的
 *   `process_bound_tiers` 上不一致，如 Claude 严格档注入随进程启动）。
 * @module @qiaozhi/orkest-core-ui/client/views/member-header-ops
 */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalTier, ExecutionRef, ExecutorStatus, StaleApprovalProcess } from '@qiaozhi/orkest-core-service/types'

import { capable, CAP_LABELS, GREYOUT_COPY } from '../copy.ts'
import { isRejection } from '../data/api.ts'
import type { CoreApi } from '../data/api.ts'
import { approvalsNoteOf } from '../inflight-model.ts'
import { DEFAULT_TIER, staleProcessNoteOf, tierExceptionOf } from '../approval-policy-model.ts'
import { greyed, muted, T } from './styles.ts'

export function MemberHeaderOps({ execution, executor, live, api, approvalTier = DEFAULT_TIER, stale }: {
  execution: ExecutionRef; executor: ExecutorStatus | undefined; live: boolean; api: CoreApi; approvalTier?: ApprovalTier; stale?: StaleApprovalProcess | undefined
}) {
  const [message, setMessage] = useState<string | undefined>()
  const report = (p: Promise<unknown>): void => { p.then(r => { setMessage(isRejection(r) ? r.message : undefined) }, (e: unknown) => { setMessage(String(e)) }) }
  const approvalsNote = approvalsNoteOf(executor)
  const approvalsOff = executor !== undefined && !capable(executor, 'approvals')
  const exception = tierExceptionOf(executor, approvalTier)
  return (
    <>
      {live && execution.observed_state === 'unknown' && (
        <span data-member-ops="" style={{ display: 'inline-flex', gap: 6, marginLeft: 8 }}>
          <Button size="sm" variant="outline" data-reprobe="" onClick={() => { report(api.reprobe(execution.execution_id)) }}>重新探测</Button>
          <Button size="sm" variant="outline" data-abandon="" onClick={() => { report(api.abandon(execution.execution_id)) }}>放弃</Button>
        </span>
      )}
      {live && approvalsOff && executor !== undefined && (
        <div data-approvals-greyed="" title={GREYOUT_COPY.unsupported(executor, 'approvals')} style={{ ...muted, ...greyed, cursor: 'default' }}>
          ░ {CAP_LABELS.approvals} · {GREYOUT_COPY.unsupported(executor, 'approvals')}
        </div>
      )}
      {live && approvalsNote !== undefined && <div data-approvals-note="" style={muted}>{approvalsNote}</div>}
      {/* BUG-20261017008：保护性说明不删，常显缩成一句，全文在悬停提示里。 */}
      {live && exception !== undefined && <div data-tier-exception={approvalTier} title={exception} style={muted}>ⓘ 部分调用不经审批</div>}
      {live && stale !== undefined && <div data-stale-policy={stale.launchTier} style={{ color: T.warnLabel, fontSize: 12 }}>⚠ {staleProcessNoteOf(stale)}</div>}
      {message !== undefined && <div role="alert" data-member-ops-error="" style={{ color: T.error, fontSize: 12 }}>{message}</div>}
    </>
  )
}
