/**
 * Room 内审批卡（T036，spec FR-010 / AC-014；F018 T029，spec FR-005 / UX-002，基线稿 VS-15）：工具与参数摘要、执行器给的选项、
 * 来问原因、Orkest 自己的选项，已应答 / 已失效两种只读态。
 *
 * - 执行器的选项跟执行器事件走（F007 IR-004）：带 `options` 时按它渲染，持久允许类置灰并提示「由 Orkest 记住」；不带时保持「允许 / 拒绝」二选。
 * - 来问原因与 Orkest 的选项来自 `approvalCardInfo`（待答账本里的判定结论 + 任务当前档）；任务改档后按新档重取（F018-CODE-007）：「记住此规则（本项目）」带候选前缀、
 *   「总是允许（本次派工）」严格档不显示、「允许，并把本任务切到自动档」红线卡与摘要缺失卡不显示（显隐以服务端为准）。
 * - 应答一律带执行 id：`answerApproval({ executionId, requestId, decision, action? })`；`repeated` 时提示本次选择未生效，
 *   回送失败而规则 / 升档已写下时如实提示。
 * - 调用目录只显示归一化摘要里可信的 cwd；ACP 的 `detail.input.cwd` 是会话目录，不当成调用目录显示。
 * @module @qiaozhi/orkest-core-ui/client/views/approval-card
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalActionInput, ApprovalCardInfo, ApprovalSettlement, ApprovalTier, ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

import { matchesFocusRequest, navigationState } from '../navigation-state.ts'

import { isRejection } from '../data/api.ts'
import type { WorkbenchStore } from '../data/store.ts'
import { approvalChoicesOf, approvalContextOf, detailSummary, toolNameOf } from '../approval-model.ts'
import type { ApprovalStatus } from '../approval-model.ts'
import { answerOutcomeOf, askReasonKindOf, askReasonText, orkestOptionsOf, autoAllowLineOf, callCwdOf, cardInfoNextOf, subjectSummaryOf, tierLabel } from '../approval-card-model.ts'
import type { OrkestOptions } from '../approval-card-model.ts'
import type { CoreApi } from '../data/api.ts'
import { WorkbenchIcon } from './workbench-icon.tsx'
import { card, muted, T } from './styles.ts'

const KIND_COPY: Readonly<Record<string, string>> = { command_execution: '执行命令', file_write: '写文件', network: '访问网络', other: '执行操作' }

/**
 * 卡片信息读不到「待答」时重试：界面的事件流可能先于 Core 的事件绑定拿到请求（判定还没登记；存储慢时可积压好几秒）。
 * 先密后疏、一直核对到 Core 给出结论；只有 `approval_settled`（有应答记录）才收卡（F018-CODE-009，`cardInfoNextOf`）。
 */

/**
 * `gone`：Core 已有这条请求的应答记录（流里看不出，例如刷新后并行两张、只答过一张）。
 * `checking`：Core 暂时既没登记也没应答记录——继续核对，按钮照常可用。
 */
type InfoState =
  | { readonly status: 'loading' } | { readonly status: 'checking' } | { readonly status: 'ready'; readonly info: ApprovalCardInfo }
  | { readonly status: 'unavailable'; readonly message: string } | { readonly status: 'gone' }

/** `taskTier` 只作重取的触发：卡上的档与选项显隐以服务端返回为准。 */
function useCardInfo(api: CoreApi, executionId: string, requestId: string | undefined, active: boolean, taskTier: ApprovalTier | undefined): InfoState {
  const [state, setState] = useState<InfoState>({ status: 'loading' })
  useEffect(() => {
    if (!active || requestId === undefined) return undefined
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (attempt: number): void => {
      api.approvalCardInfo({ executionId, requestId }).then(r => {
        if (!live) return
        if (!isRejection(r)) { setState({ status: 'ready', info: r }); return }
        const next = cardInfoNextOf(r.code, attempt)
        if (next.kind === 'gone') { setState({ status: 'gone' }); return }
        if (next.kind === 'unavailable') { setState({ status: 'unavailable', message: r.message }); return }
        if (next.checking) setState({ status: 'checking' })
        timer = setTimeout(() => { load(attempt + 1) }, next.delayMs)
      }, (e: unknown) => { if (live) setState({ status: 'unavailable', message: e instanceof Error ? e.message : String(e) }) })
    }
    load(0)
    return () => { live = false; if (timer !== undefined) clearTimeout(timer) }
  }, [api, executionId, requestId, active, taskTier])
  return state
}

/** 结算事实：`undefined` = 还在读；`null` = 读不到（旧 Core、记录缺失），按只读卡显示。 */
type SettlementState = ApprovalSettlement | null | undefined

/** 请求离开待答后读一次结算事实（应答记录先于回送写下，读不到时短暂重试）；BUG-20261007002。 */
function useSettlement(api: CoreApi, executionId: string, requestId: string | undefined, active: boolean): SettlementState {
  const [state, setState] = useState<SettlementState>(undefined)
  useEffect(() => {
    if (!active || requestId === undefined) return undefined
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (attempt: number): void => {
      api.approvalSettlement({ executionId, requestId }).then(r => {
        if (!live) return
        if (!isRejection(r)) { setState(r); return }
        if (r.code === 'approval_not_settled' && attempt < 3) { timer = setTimeout(() => { load(attempt + 1) }, 500); return }
        setState(null)
      }, () => { if (live) setState(null) })
    }
    load(0)
    return () => { live = false; if (timer !== undefined) clearTimeout(timer) }
  }, [api, executionId, requestId, active])
  return state
}

const optionRow = { display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' } as const

function OrkestSection({ options, busy, onAnswer }: { options: OrkestOptions; busy: boolean; onAnswer: (action: ApprovalActionInput) => void }) {
  const [pick, setPick] = useState(options.remember[0]?.key ?? '')
  const chosen = options.remember.find(c => c.key === pick) ?? options.remember[0]
  return (
    <div data-approval-orkest="" style={{ borderTop: `1px dashed ${T.border2}`, marginTop: 8, paddingTop: 6 }}>
      <div style={{ fontSize: 12, fontWeight: 600 }}>Orkest 的选项 <span style={{ ...muted, fontWeight: 400 }}>· 本任务{tierLabel(options.tier)}</span></div>
      <div style={optionRow}>
        <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
          <Button size="sm" variant="outline" disabled={busy || chosen === undefined} data-approval-orkest-action="remember"
            {...(options.rememberUnavailable === undefined ? {} : { title: options.rememberUnavailable })}
            onClick={() => { if (chosen !== undefined) onAnswer({ kind: 'remember', rules: chosen.rules }) }}>记住此规则（本项目）</Button>
          {options.remember.length > 0 && (
            <select aria-label="要记住的规则" data-approval-prefix="" value={chosen?.key} disabled={busy} onChange={e => { setPick(e.target.value) }}
              style={{ font: 'inherit', fontSize: 12, maxWidth: 320, padding: '2px 4px', borderRadius: 4, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }}>
              {options.remember.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          )}
        </span>
        {options.grant && <Button size="sm" variant="outline" disabled={busy} data-approval-orkest-action="grant" onClick={() => { onAnswer({ kind: 'grant_dispatch' }) }}>总是允许（本次派工）</Button>}
        {options.upgrade && <Button size="sm" variant="outline" disabled={busy} data-approval-orkest-action="upgrade" onClick={() => { onAnswer({ kind: 'upgrade_task_to_auto' }) }}>允许，并把本任务切到自动档</Button>}
      </div>
      {options.rememberUnavailable !== undefined && <div data-approval-remember-note="" style={{ ...muted, marginTop: 4 }}>{options.rememberUnavailable}</div>}
      {options.strictNote !== undefined && <div data-approval-strict-note="" style={{ ...muted, marginTop: 4 }}>{options.strictNote}</div>}
      {options.redLineNote !== undefined && <div data-approval-red-line-note="" style={{ ...muted, marginTop: 4 }}>{options.redLineNote}</div>}
    </div>
  )
}

export function ApprovalCard(props: {
  item: ExecutionStreamItem; status: ApprovalStatus; executorName: string; executionId: string; api: CoreApi; store: WorkbenchStore
  /** 本页应答附带的说明（「已记住…」「拒绝（批量）」「本次选择未生效」）。 */
  note?: string
  /** 任务当前档：变了就重取卡片信息（档名、「总是允许」与严格档说明随之变）。 */
  taskTier?: ApprovalTier
}) {
  const { item, executorName, executionId } = props
  const requestId = item.requestId
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ readonly text: string; readonly detail?: string } | undefined>()
  const cardRef = useRef<HTMLElement>(null)
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const focusedRequest = matchesFocusRequest(nav.focusRequest, { kind: 'approval', executionId, requestId })
  useEffect(() => {
    if (focusedRequest) cardRef.current?.scrollIntoView?.({ block: 'center' })
  }, [focusedRequest])
  const info = useCardInfo(props.api, executionId, requestId, props.status === 'pending', props.taskTier)
  // 流上判为待处理、Core 账本里却已没有：以 Core 为准，按已应答呈现（F018-CODE-004）
  const status: ApprovalStatus = props.status === 'pending' && info.status === 'gone' ? 'answered' : props.status
  const ready = info.status === 'ready' ? info.info : undefined
  // 本页没答过、但已不在待答：问 Core 是谁答的——Core 自动应答只记一行「放行 · 依据」，不画审批卡（BUG-20261007002）
  const settlement = useSettlement(props.api, executionId, requestId, props.status === 'answered')
  const answer = (decision: 'allow' | 'deny', action: ApprovalActionInput = { kind: 'once' }): void => {
    if (requestId === undefined) return
    setBusy(true)
    setError(undefined)
    props.api.answerApproval({ executionId, requestId, decision, ...(action.kind === 'once' ? {} : { action }) }).then(result => {
      const outcome = answerOutcomeOf(action, result, ready?.tier)
      if (outcome.decision !== undefined) props.store.markAnswered(executionId, requestId, outcome.decision, outcome.note)
      else setError({ text: outcome.error ?? '应答未送达', ...(outcome.errorDetail === undefined ? {} : { detail: outcome.errorDetail }) })
    }, (e: unknown) => { setError({ text: `应答未送达：${e instanceof Error ? e.message : String(e)}` }) }).finally(() => { setBusy(false) })
  }
  // 先用 Core 归一化的摘要（执行器无关），读不到再按执行器原始详情解析（BUG-20261007003）
  const summary = subjectSummaryOf(ready?.subject) ?? detailSummary(item.detailJson)
  const tool = toolNameOf(item.detailJson) || (ready?.subject?.tool ?? '')
  const cwd = callCwdOf(ready?.subject)
  const choices = approvalChoicesOf(item.optionsJson, executorName)
  const context = approvalContextOf(item.detailJson)
  const firstAllow = choices.find(c => c.decision === 'allow')
  const reasonKind = ready === undefined ? undefined : askReasonKindOf(ready.askReason)
  const red = status === 'pending' && reasonKind === 'red_line'
  const options = ready === undefined || firstAllow === undefined ? undefined : orkestOptionsOf(ready)
  const autoLine = status === 'answered' ? autoAllowLineOf(settlement ?? undefined) : undefined
  if (autoLine !== undefined) {
    const call = [settlement?.subject?.tool ?? tool, subjectSummaryOf(settlement?.subject) ?? summary].filter(x => x.length > 0).join(' ')
    return (
      <div data-approval-card={requestId ?? ''} data-approval-status="auto" data-approval-auto={settlement?.basis.kind} style={{ ...muted, margin: '4px 0' }}>
        ✓ {autoLine}{call.length > 0 ? <> · <code style={{ overflowWrap: 'anywhere' }}>{call}</code></> : null}
      </div>
    )
  }
  // 核对只在后台进行。流仍显示待答但 Core 已处理的请求，随其余结算记录进入「过程」。
  if ((props.status === 'pending' && info.status === 'gone') || (status === 'pending' && info.status === 'loading') || (status === 'answered' && settlement === undefined && props.note === undefined)) return null
  if (status === 'allow' || status === 'deny') {
    return (
      <div data-approval-card={requestId ?? ''} data-request-id={requestId ?? ''} data-execution-id={executionId} data-approval-status={status} style={{ ...muted, margin: '4px 0' }}>
        {status === 'allow' ? '✓ 已允许 · 执行继续' : '✕ 已拒绝 · 该操作不会执行'}
        {props.note !== undefined && <span data-approval-note="" style={{ marginLeft: 6 }}>{props.note}</span>}
      </div>
    )
  }
  const details = (
    <div style={{ ...card, borderColor: red ? T.error : status === 'pending' ? T.warn : T.border, background: status === 'pending' ? T.warnBg : T.layer1, margin: '6px 0' }}>
      <header style={{ fontWeight: 600, marginBottom: 4 }}>⚠ 审批 · {executorName} 请求{KIND_COPY[item.approvalKind ?? 'other'] ?? '执行操作'}</header>
      {status === 'pending' && ready !== undefined && reasonKind !== undefined && (
        <div data-approval-reason={reasonKind} style={{ fontSize: 12, marginBottom: 4 }}>
          来问原因：<b style={{ color: red ? T.error : T.label }}>{askReasonText(ready.askReason, { ...(ready.redLineId === undefined ? {} : { id: ready.redLineId }), ...(ready.redLineLabel === undefined ? {} : { label: ready.redLineLabel }) })}</b>
        </div>
      )}
      {tool.length > 0 && <div data-approval-tool="" style={{ fontWeight: 600, fontSize: 13 }}>{tool}</div>}
      {(context.risk !== undefined || context.subagent !== undefined) && (
        <div data-approval-context="" style={{ ...muted, fontSize: 12 }}>
          {context.risk !== undefined && <span data-approval-risk="">{context.risk}</span>}
          {context.risk !== undefined && context.subagent !== undefined && ' · '}
          {context.subagent !== undefined && <span data-approval-subagent="">{context.subagent}</span>}
        </div>
      )}
      {summary.length > 0 && <pre data-approval-detail="" style={{ margin: '4px 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 }}>{summary}</pre>}
      {cwd !== undefined && <div data-approval-cwd="" style={muted}>目录：{cwd}</div>}
      {status === 'pending' && (
        <>
          <div style={optionRow}>
            {choices.map(choice => {
              const decision = choice.decision
              return (
                <Button key={choice.key} variant={choice === firstAllow ? 'primary' : 'outline'} size="sm" disabled={busy || decision === undefined}
                  data-approval-action={decision ?? ''} data-approval-allow={decision === 'allow' ? '' : undefined} data-approval-option={choice.key} {...(choice.unavailable === undefined ? {} : { title: choice.unavailable })}
                  onClick={() => { if (decision !== undefined) answer(decision) }}>{choice.label}</Button>
              )
            })}
          </div>
          {choices.filter(c => c.unavailable !== undefined).map(c => (
            <div key={c.key} data-approval-unavailable={c.key} style={{ ...muted, marginTop: 4 }}>{c.unavailable}</div>
          ))}
          {options !== undefined && <OrkestSection options={options} busy={busy} onAnswer={action => { answer('allow', action) }} />}
          {info.status === 'checking' && <div data-approval-info-checking="" style={{ ...muted, marginTop: 4 }}>Orkest 还没登记这条请求，正在核对：来问原因与 Orkest 的选项稍后出现</div>}
          {info.status === 'unavailable' && <div data-approval-info-unavailable="" style={{ ...muted, marginTop: 4 }}>来问原因与 Orkest 的选项暂读不到：{info.message}</div>}
        </>
      )}
      {status === 'answered' && <span style={muted}>已应答</span>}
      {status === 'expired' && <span style={muted}>已失效 · 执行已不再等待这次审批</span>}
      {status !== 'pending' && props.note !== undefined && <div data-approval-note="" style={{ ...muted, marginTop: 2 }}>{props.note}</div>}
      {error !== undefined && (
        <span role="alert" data-approval-error="" {...(error.detail === undefined ? {} : { title: error.detail })} style={{ display: 'block', color: T.error, fontSize: 12 }}>{error.text}</span>
      )}
    </div>
  )
  const compact = status === 'pending' && !red && !focusedRequest && info.status === 'ready'
  return (
    <section ref={cardRef} data-approval-card={requestId ?? ''} data-request-id={requestId ?? ''} data-execution-id={executionId}
      data-focused={focusedRequest ? 'true' : undefined} data-approval-status={status} data-approval-red-line={red ? '' : undefined}>
      {compact ? (
        <details data-approval-disclosure="">
          <summary className="inline-request subtle" title={summary}>
            <WorkbenchIcon name="shield" size={14} />
            <span>{summary || tool || KIND_COPY[item.approvalKind ?? 'other']}</span>
            <WorkbenchIcon name="next" size={13} />
          </summary>
          {details}
        </details>
      ) : details}
    </section>
  )
}
