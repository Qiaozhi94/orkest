/**
 * 时间线里一条 Dispatch 的呈现（T024，spec UX-005 / AC-010 / AC-013）：
 * - `pending_start`：内嵌 3 秒倒计时 + 撤销（基线稿 VS-12 节点 ①），也是产品层首响的落点；
 * - `cancelled`：「⊘ 已撤销 · 未产生执行记录」（节点 ③）；
 * - 已交付：「✓ 已指派」（节点 ②）+ 成员消息——头像 = CLI 徽章、名字 = 模型组合、灰字 = 状态 + 耗时、tint 气泡；
 *   工具事件折叠在消息内，最终回答完整展开（不以摘要替代正文），正本不可达时显示 typed unavailable。
 * @module @qiaozhi/orkest-core-ui/client/views/dispatch-row
 */
import { MemberReply, ProcessButton, ReplyRow } from './task/room-view.tsx'
import { pendingStartRemainingSec, shouldShowAssignedLine } from './dispatch-row-model.ts'
import { MemberIcon, RoomProcess } from './task/room-style.tsx'
import { WorkbenchIcon } from './workbench-icon.tsx'
import { useContext, useEffect, useLayoutEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, MarkdownText, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalTier, Dispatch, ExecutionAnswer, ExecutionRef, ExecutorStatus, RoomView } from '@qiaozhi/orkest-core-service/types'

import { ARCHIVE_STOPPED_COPY, badgeOf, claimFailureCopyOf, clockText, elapsedText, dispatchFailureReasonOf, failureResetCopyOf, memberNameOf, modelChangedCopyOf, observedCopyOf } from '../copy.ts'
import { isRejection } from '../data/api.ts'
import type { CoreApi } from '../data/api.ts'
import type { ExecutionLive, Loadable, WorkbenchStore } from '../data/store.ts'
import { sawDispatchRow } from '../metrics.ts'
import { isTerminalObserved } from '../timeline-model.ts'
import { approvalStatusOf } from '../approval-model.ts'
import { Receipt, ReplyAction, SentQuote, SentStamp } from './message-links.tsx'
import { memberLabelOf } from './message-links-model.ts'
import { memberOriginOf, modeLabelOf } from '../dispatch-model.ts'
import { ApprovalCard } from './approval-card.tsx'
import { QuestionCard } from './question-card.tsx'
import type { Answered } from './question-card.tsx'
import { questionStatusOf } from '../question-model.ts'
import { ContextGiven } from './context-given.tsx'
import { FailureNotice } from './failure-notice.tsx'
import { MemberHeaderOps } from './member-header-ops.tsx'
import { muted, T } from './styles.ts'
import { handoffBlockRejectedCopy } from './handoff-block-copy.ts'
import { savedAllowNoteOf } from './saved-allow-copy.ts'
import { ProcessDetails, SideEffects, CurrentStep } from './process-view.tsx'
import { currentStepOf } from './tool-line-model.ts'
import { OutputRows } from './output-rows.tsx'

export const START_WINDOW_MS = 3000

export function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return undefined
    const id = setInterval(() => { setNow(Date.now()) }, intervalMs)
    return () => { clearInterval(id) }
  }, [intervalMs, active])
  return now
}

const line = { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 6, fontSize: 13 } as const

function PendingRow({ dispatch, api }: { dispatch: Dispatch; api: CoreApi }) {
  const now = useNow(200)
  const [error, setError] = useState<string | undefined>()
  useLayoutEffect(() => { sawDispatchRow(dispatch.dispatch_id) }, [dispatch.dispatch_id])
  const left = pendingStartRemainingSec(dispatch, now, START_WINDOW_MS)
  const undo = (): void => {
    api.cancelPendingStart(dispatch.dispatch_id).then(r => { if (isRejection(r)) setError(r.message) }, (e: unknown) => { setError(String(e)) })
  }
  return (
    <div data-pending-row="" style={{ ...line, border: `1px dashed ${T.border2}` }}>
      <span data-countdown={left}>⏱ {left}s</span>
      <span>正在指派给 {memberNameOf(dispatch.combo_snapshot)} …</span>
      <Button size="sm" variant="outline" data-undo="" disabled={left === 0} onClick={undo}>撤销</Button>
      {error !== undefined && <span role="alert" style={{ color: T.error }}>{error}</span>}
    </div>
  )
}

/** Markdown 渲染器的界面文案：模块级常量，引用稳定（换了对象会丢掉流式渲染缓存）。 */
export const MARKDOWN_LABELS: MarkdownLabels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }

/**
 * 成员回答按 Markdown 排版（BUG-20260929001）：复用 dsh 原生会话同一个渲染器 `MarkdownText`（GFM、代码高亮，
 * 禁用原始 HTML 与不安全协议）；执行中按流式增量解析。回答完整展开，不截断、不以摘要代替。
 */
function AnswerText({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <div data-answer-text="" style={{ lineHeight: 1.6, overflowWrap: 'anywhere' }}>
      <MarkdownText text={text} streaming={streaming} labels={MARKDOWN_LABELS} />
    </div>
  )
}

function AnswerBody({ answer, liveText, onRetry, archived = false, failureResetsAt, failureDetail }: { answer: Loadable<ExecutionAnswer> | undefined; liveText: string; onRetry?: () => void; archived?: boolean; failureResetsAt?: number; failureDetail?: string }) {
  if (answer === undefined || answer.status === 'loading') return liveText.length > 0 ? <AnswerText text={liveText} streaming /> : <span style={muted}>正在读取回答…</span>
  if (answer.status === 'error') {
    return (
      <span data-answer="error" role="alert" style={{ color: T.error }}>
        回答读不出来：{answer.message}{onRetry !== undefined && <Button size="sm" variant="outline" data-answer-retry="" onClick={onRetry} style={{ marginLeft: 8 }}>重试</Button>}
      </span>
    )
  }
  const a = answer.value
  switch (a.kind) {
    case 'complete': return (
      <div data-answer="complete">
        <AnswerText text={a.text} />
        {a.handoffBlockRejected !== undefined && <small data-handoff-block-rejected="" role="note" style={{ ...muted, display: 'block', marginTop: 4 }}>{handoffBlockRejectedCopy(a.handoffBlockRejected)}</small>}
      </div>
    )
    case 'stopped': return <div data-answer="stopped">{a.partial.length > 0 && <AnswerText text={a.partial} />}<span style={muted}>{archived ? `（${ARCHIVE_STOPPED_COPY}，回答不完整）` : '（已停止，回答不完整）'}</span></div>
    case 'failed': return <div data-answer="failed">{a.partial.length > 0 && <AnswerText text={a.partial} />}<span style={{ color: T.error }}>执行失败：{dispatchFailureReasonOf(a.code, failureDetail ?? a.detail)}{failureResetsAt === undefined ? null : <span data-failure-resets-at={failureResetsAt}> · {failureResetCopyOf(failureResetsAt)}</span>}</span></div>
    case 'interrupted': return <span data-answer="interrupted" style={{ color: T.warnLabel }}>执行被中断，没有完整回答</span>
    case 'in_progress': return liveText.length > 0 ? <AnswerText text={liveText} streaming /> : <span style={muted}>思考中…</span>
    case 'unavailable': return <span data-answer="unavailable" role="note" style={{ color: T.warnLabel }}>⚠ 回答正本不可达：{a.reason}</span>
  }
}

export { memberLabelOf } from './message-links-model.ts'

function AgentMessage(props: {
  dispatch: Dispatch; execution: ExecutionRef; executor: ExecutorStatus | undefined; live: ExecutionLive | undefined; answer: Loadable<ExecutionAnswer> | undefined; api: CoreApi; store: WorkbenchStore
  view: RoomView | undefined
  /** F018 UX-003：任务当前审批档（成员卡写本档例外）。 */
  approvalTier?: ApprovalTier
}) {
  const openProcess = useContext(RoomProcess)
  const { dispatch, execution, live } = props
  const terminal = isTerminalObserved(execution.observed_state)
  // 放弃：Dispatch 已 failed(unreachable)，ExecutionRef 按规格保持 unknown（不伪造结论）——呈现「已放弃」（spec §5 终态映射表）。
  const abandoned = dispatch.state === 'failed' && dispatch.failure_code === 'unreachable'
  const now = useNow(1000, !terminal && !abandoned)
  const start = Date.parse(execution.started_at ?? dispatch.submitted_at ?? dispatch.created_at)
  const end = execution.ended_at !== undefined ? Date.parse(execution.ended_at) : abandoned && dispatch.settled_at !== undefined ? Date.parse(dispatch.settled_at) : now
  const items = live?.items ?? []
  const liveText = items.filter(i => i.kind === 'text').map(i => i.delta ?? '').join('')
  const executorName = props.executor?.displayName ?? execution.executor_id
  const claimFailure = props.view?.claimFailures?.find(c => c.executionId === execution.execution_id)
  // F008 UX-003：本页提交 / 跳过的提问（requestId → 答案），卡片据此转只读并保留答案。
  const [inputAnswers, setInputAnswers] = useState<Readonly<Record<string, Answered>>>({})
  const currentStep = currentStepOf(items)
  const cardIndexes = items.flatMap((item, index) => (item.kind === 'approval_request' || item.kind === 'input_request' ? [index] : []))
  const approvalStatuses = new Map(live === undefined ? [] : cardIndexes.filter(index => items[index]?.kind === 'approval_request')
    .map(index => [index, approvalStatusOf(live, index, execution.observed_state)] as const))
  const questionStatus = (index: number) => {
    const id = items[index]?.requestId
    return questionStatusOf(items, index, execution.observed_state, id !== undefined && inputAnswers[id] !== undefined)
  }
  const isPendingCard = (index: number): boolean => (approvalStatuses.get(index) ?? questionStatus(index)) === 'pending'
  const isApprovalRecord = (index: number): boolean => {
    const status = approvalStatuses.get(index)
    return status === 'answered' || status === 'expired'
  }
  const renderCard = (index: number): ReactNode => {
    const item = items[index]
    if (live === undefined || item === undefined) return null
    const status = approvalStatuses.get(index)
    return status !== undefined
      ? <ApprovalCard key={`a${index}`} item={item} status={status} executorName={executorName}
          executionId={execution.execution_id} api={props.api} store={props.store} {...(props.approvalTier === undefined ? {} : { taskTier: props.approvalTier })} {...(item.requestId === undefined || live.answerNotes?.[item.requestId] === undefined ? {} : { note: live.answerNotes[item.requestId] })} />
      : <QuestionCard key={`q${index}`} item={item} memberName={memberLabelOf(dispatch, props.view)} executionId={execution.execution_id} api={props.api}
          status={questionStatus(index)}
          {...(item.requestId === undefined || inputAnswers[item.requestId] === undefined ? {} : { answered: inputAnswers[item.requestId]! })}
          onAnswered={answer => { if (item.requestId !== undefined) { const id = item.requestId; setInputAnswers(prev => ({ ...prev, [id]: answer })) } }} />
  }
  const modelNote = terminal && props.answer?.status === 'ready' ? modelChangedCopyOf(executorName, props.answer.value) : undefined
  // F040-CODE-027：该轮发出前查到的、用户在 OpenCode 里保存过的「总是允许」（或读不出）——这些调用不会出审批卡。
  const savedAllowNote = savedAllowNoteOf(execution)
  const process = !openProcess && <ProcessDetails items={items} approvals={cardIndexes.filter(isApprovalRecord).map(renderCard)} />
  const member = memberLabelOf(dispatch, props.view)
  const state = execution.observed_state
  const tone = abandoned || state === 'unknown' || state === 'failed' || state === 'interrupted' || state === 'stopped' ? 'red'
    : state === 'completed' ? 'green' : state === 'waiting_approval' || state === 'waiting_input' ? 'amber' : 'blue running'
  const symbol = tone === 'green' ? 'done' : tone === 'red' ? 'alert' : tone === 'amber' ? (state === 'waiting_input' ? 'chat' : 'shield') : 'spinner'
  const origin = props.view && memberOriginOf(props.view, dispatch.target_participant_id)
  const receipt = dispatch.submitted_at && `✓ 已指派 · ${member} · ${modeLabelOf(dispatch.mode, props.view)} · ${clockText(dispatch.submitted_at)}`
  const accent = execution.observed_state === 'completed' ? T.success
    : execution.observed_state === 'failed' ? T.error
      : execution.observed_state === 'waiting_approval' || execution.observed_state === 'waiting_input' ? T.warnLabel : T.link
  const heading = <>
    {openProcess ? <>
      <b className="nameplate" data-model-member="" title={[executorName, receipt, origin].filter(Boolean).join(' · ')}>
        <MemberIcon executor={execution.executor_id} fallback={badgeOf(execution.executor_id)} />
        <strong data-member-name="">{member}</strong>
      </b>
      <span className="tag">{modeLabelOf(dispatch.mode, props.view)}</span>
    </> : <>
      <strong data-member-name="" title={[executorName, receipt, origin].filter(Boolean).join(' · ')} style={{ fontSize: 13, fontWeight: 600 }}>{member}</strong>
      <span data-member-mode="" style={{ fontSize: 11.5, padding: '1px 6px', borderRadius: 999, background: T.layer2, color: T.secondary }}>{modeLabelOf(dispatch.mode, props.view)}</span>
    </>}
    <span data-member-status="" data-member-reply-status="" className={openProcess ? 'execution-state' : undefined} style={openProcess ? undefined : { ...muted, color: T.secondary, whiteSpace: 'nowrap' }}>
      {openProcess ? <span className={`room-status ${tone}`} data-member-spinner={symbol === 'spinner' ? '' : undefined}><WorkbenchIcon name={symbol} /></span>
        : !terminal && !abandoned && execution.observed_state !== 'unknown' && <span data-member-spinner="" style={{ display: 'inline-flex', marginRight: 4 }}><StateDot state="ongoing" size={10} /></span>}
      {abandoned ? '已放弃' : observedCopyOf(execution)}{!openProcess && ' · '}<small data-member-reply-elapsed="">{elapsedText(end - start)}</small>
    </span>
    <div className={openProcess ? 'reply-timing' : undefined} style={openProcess ? undefined : { display: 'contents' }}>
      <time data-member-reply-time="" className={openProcess ? 'reply-time' : undefined} style={openProcess ? undefined : { fontSize: 12, color: T.secondary }}>{clockText(execution.started_at ?? dispatch.submitted_at ?? dispatch.created_at)}</time>
      {openProcess && <ProcessButton label={`查看 ${member} 的过程`}
        onOpen={() => { openProcess(dispatch.dispatch_id, execution.execution_id) }}>过程</ProcessButton>}
    </div>
    {openProcess && <ReplyAction source={{ kind: 'execution', id: execution.execution_id }} />}
    {/* F033 T059：状态未知的处置与审批说明从时间线上方的在飞区挪到这里，紧随状态。 */}
    <MemberHeaderOps execution={execution} executor={props.executor} live={!terminal && !abandoned} api={props.api} {...(props.approvalTier === undefined ? {} : { approvalTier: props.approvalTier })}
      stale={props.view?.staleApprovalProcesses?.find(s => s.executionId === execution.execution_id)} />
  </>
  const notes = <>
    {execution.rotated_from_session_id !== undefined && (
      <>
        <span />
        {/* spec FR-006：原会话不可续用时换新会话，时间线写明（成员不记得之前的工具操作，要给出解释）。 */}
        {dispatch.session_summary_of === undefined
          ? <div data-session-rotated="" style={{ ...muted, color: T.warnLabel }}>原会话不可用，已新开会话</div>
          : <div data-session-rotated="summary" style={muted}>已换到新会话，带上了交接摘要</div>}
      </>
    )}
    {claimFailure !== undefined && (
      <>
        <span />
        {/* F036 FR-002：宿主重启时这位成员的会话没被接上——续派前就告诉用户可能换新会话。 */}
        <div data-claim-failure="" style={{ ...muted, color: T.warnLabel }}>⚠ {claimFailureCopyOf(claimFailure.reason, props.executor?.capabilities['resume'])}</div>
      </>
    )}
    {modelNote !== undefined && (
      <>
        <span />
        {/* F008 FR-009：本轮实际模型与会话开始时不同（从落盘日志派生，D2）。 */}
        <div data-model-changed="" style={muted}>{modelNote}</div>
      </>
    )}
  </>
  const response = <>
    {/* 待答问题置顶，待审批摘要紧跟对应回复与交付件。 */}
    {live !== undefined && cardIndexes.filter(index => isPendingCard(index) && !approvalStatuses.has(index)).map(renderCard)}
    {/* 等审批 / 回答时不写「正在运行」——命令还没开始，待处理的卡片就是当前步骤。 */}
    {!terminal && !abandoned && !cardIndexes.some(isPendingCard) && <CurrentStep items={items} now={now} />}
    <SideEffects items={items} />
    {process}
    {abandoned ? <span data-answer="abandoned" style={{ color: T.warnLabel }}>已放弃：执行不可达，这次执行不再跟踪（回答不可读）</span> : terminal ? <AnswerBody answer={props.answer} liveText={liveText} archived={execution.stop_cause === 'dsh_archive'} {...(dispatch.failure_detail === undefined ? {} : { failureDetail: dispatch.failure_detail })} {...(dispatch.failure_resets_at === undefined ? {} : { failureResetsAt: dispatch.failure_resets_at })} onRetry={() => { props.store.retryAnswer(execution.execution_id) }} /> : (liveText.length > 0 ? <AnswerText text={liveText} streaming /> : currentStep === undefined && !cardIndexes.some(isPendingCard) ? <span style={muted}>{execution.observed_state === 'unknown' ? '状态未知：执行可能仍在进行' : '思考中…'}</span> : null)}
    {live !== undefined && cardIndexes.filter(i => !isPendingCard(i) && !isApprovalRecord(i)).map(renderCard)}
    {openProcess && <OutputRows view={props.view} dispatchId={dispatch.dispatch_id} />}
    {live !== undefined && cardIndexes.filter(index => approvalStatuses.get(index) === 'pending').map(renderCard)}
  </>
  const footer = savedAllowNote !== undefined && <><span /><small data-saved-allow-rules="" role="note" style={{ ...muted, color: T.warnLabel }}>⚠ {savedAllowNote}</small></>
  if (openProcess) return <MemberReply style={{ borderColor: accent }} heading={heading} notes={notes} footer={footer}>{response}</MemberReply>
  // BUG-20261004001：宽表格不能把内容列撑出时间线。
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '26px minmax(0, 1fr)', gap: '6px 7px' }}>
      <span aria-hidden="true" data-avatar={execution.executor_id} style={{ width: 26, height: 26, borderRadius: 8, background: T.layer2, display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700 }}>
        {badgeOf(execution.executor_id)}
      </span>
      <div data-member-header="" data-member-reply-header="" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>{heading}</div>
      {notes}
      <div data-bubble="" style={{ gridColumn: '1/-1', borderLeft: `3px solid ${accent}`, paddingLeft: 16, minWidth: 0, overflowWrap: 'anywhere' }}>{response}</div>
      {footer}
    </div>
  )
}

export function DispatchRow(props: {
  dispatch: Dispatch; execution?: ExecutionRef; missing: readonly string[]; focused: boolean; executors: readonly ExecutorStatus[]
  live: Readonly<Record<string, ExecutionLive>>; answers: Readonly<Record<string, Loadable<ExecutionAnswer>>>; api: CoreApi; store: WorkbenchStore
  /** F004：成员序号、来源标签与「这次给了它什么」需要整个 Room 的记录；缺省时不显示这些。 */
  view?: RoomView
  /** F018 UX-003：任务当前审批档（成员卡写本档例外）。 */
  approvalTier?: ApprovalTier
}) {
  const { dispatch, execution } = props
  const taskRoom = useContext(RoomProcess) !== undefined
  const name = memberLabelOf(dispatch, props.view)
  const followups = (props.view?.steerFollowups ?? []).filter(f => f.dispatchId === dispatch.dispatch_id)
  const row = {
    'data-reply-execution': execution?.execution_id, 'data-dispatch-row': dispatch.dispatch_id, 'data-dispatch-state': dispatch.state,
    'data-observed': execution?.observed_state ?? '', 'data-focused': props.focused ? 'true' : undefined,
    'data-dispatch-mode': dispatch.mode ?? 'legacy',
    style: { display: 'flex', flexDirection: 'column', gap: 6, borderRadius: 8, outline: props.focused ? `2px solid ${T.warn}` : undefined },
  } as const
  const content = <>
    {dispatch.state === 'pending_start' && <PendingRow dispatch={dispatch} api={props.api} />}
    {dispatch.state === 'cancelled' && <div style={{ ...line, color: T.tertiary }}>⊘ 已撤销 · 未产生执行记录</div>}
    {shouldShowAssignedLine(dispatch, execution !== undefined) && <div style={{ ...line, color: T.tertiary }}>✓ 已指派 · {name} · {modeLabelOf(dispatch.mode, props.view)} · {clockText(dispatch.submitted_at!)}</div>}
    {execution === undefined && <FailureNotice dispatch={dispatch} name={name} hasExecution={false} api={props.api} />}
    {props.missing.length > 0 && (
      <div data-dangling={props.missing.join(',')} role="note" style={{ ...line, color: T.warnLabel }}>
        ⚠ 引用缺失：{props.missing.map(m => ({ source_message: '来源消息', execution_ref: '执行记录', participant: '成员' }[m] ?? m)).join('、')}不在本地记录里
      </div>
    )}
    {execution !== undefined && (
      <AgentMessage dispatch={dispatch} execution={execution} executor={props.executors.find(e => e.executorId === execution.executor_id)}
        live={props.live[execution.execution_id]} answer={props.answers[execution.execution_id]} api={props.api} store={props.store} view={props.view}
        {...(props.approvalTier === undefined ? {} : { approvalTier: props.approvalTier })} />
    )}
    {/* F015 T015：本次派工的产出行（Core 记录渲染，能力不可用时也不隐藏）。 */}
    {!taskRoom && execution !== undefined && <OutputRows view={props.view} dispatchId={dispatch.dispatch_id} />}
    {taskRoom ? followups.map(f => (
      <div key={f.operationId} data-message={f.messageId} data-steer-followup={f.operationId} data-steer-status={f.status}>
        <SentStamp id={f.messageId} at={f.createdAt} />
        <div className="bubble followup"><SentQuote source={props.view?.messages.find(m => m.message_id === f.messageId)?.reply_to} />{f.body}</div>
        <Receipt entry={{ dispatch, execution }} followup={f} />
      </div>
    )) : followups.length > 0 && (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginLeft: 36 }}>
        {followups.map(f => (
          <div key={f.operationId} data-message={f.messageId} data-steer-followup={f.operationId} data-steer-status={f.status} style={{ padding: '6px 10px', borderRadius: 8, background: T.layer1, border: `1px solid ${T.border}`, fontSize: 13 }}>
            <div style={{ ...muted, fontSize: 11, marginBottom: 2 }}>追加给 {name} · {clockText(f.createdAt)}{f.status === 'pending' ? ' · 待核对' : f.status === 'failed' ? ' · 送达失败' : ''}</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{f.body}</div>
          </div>
        ))}
      </div>
    )}
    {execution !== undefined && <FailureNotice dispatch={dispatch} name={name} hasExecution api={props.api} />}
    {props.view !== undefined && (!taskRoom || execution === undefined) && <ContextGiven dispatch={dispatch} view={props.view} />}
  </>
  return taskRoom ? <ReplyRow row={{ ...row, tabIndex: -1 }}>{content}</ReplyRow> : <article {...row}>{content}</article>
}
