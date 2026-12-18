/**
 * F016 T029 — 验收视图（`task.view` key `acceptance`；spec `UX-001`～`UX-007`，design §6）：四段——当前范围 / 三张卡 + 「上次查看后」
 * 变更行 / 主张—论证—证据树 / Finding 列表，加验收结论。读取中 / 空（引导写第一条主张）/ 出错各有文案。
 * @module @qiaozhi/orkest-evidence/client/acceptance-view
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { TaskViewOwnerProps } from '@qiaozhi/orkest-contracts/client'

import { CARD_LABEL, EMPTY_TEXT, LOADING_TEXT, cardFilterOf, focusSelectorOf, sinceSeenText, startReviewOf } from './acceptance-model.ts'
import { openFindingsOf } from './acceptance-summary-model.ts'
import type { CardFilter } from './acceptance-model.ts'
import type { EvidenceAction } from './api.ts'
import { VerdictDialog } from './verdict-dialog.tsx'
import { ClaimRow } from './claims-part.tsx'
import type { ConnectionStore } from './connection.ts'
import { FindingsPart, RecheckPicker } from './findings-part.tsx'
import { S, T } from './styles.ts'
import { useAcceptance } from './use-acceptance.ts'

export function AcceptanceView(props: TaskViewOwnerProps & { connection: ConnectionStore }) {
  const conn = useSyncExternalStore(props.connection.subscribe, props.connection.getSnapshot)
  const { query, notice, act } = useAcceptance(conn.evidence, props.taskId)
  const [filter, setFilter] = useState<CardFilter>('all')
  const [recheck, setRecheck] = useState<readonly string[]>([])
  const run = (action: EvidenceAction, input: Record<string, unknown>) => act(action, input)
  // 打开时的定位（Core 任务头动作 / 别处带 focus 打开）：挂载或 focus 变化时滚到该主张 / Finding；不当作状态来源。
  const target = focusSelectorOf(props.focus)
  const ready = query.status === 'ready'
  useEffect(() => {
    if (target === undefined || !ready) return
    globalThis.document?.querySelector(target)?.scrollIntoView({ block: 'center' })
  }, [target, ready])
  if (query.status === 'loading') return <div data-acceptance-view="loading" style={{ ...S.view, ...S.muted }}>{LOADING_TEXT}</div>
  if (query.status === 'error') return <div data-acceptance-view="error" role="alert" style={S.view}>验收视图读取失败：{query.message}</div>
  const view = query.value
  const total = view.cards.verified + view.cards.pending + view.cards.attention
  const open = openFindingsOf(view)
  const verified = total > 0 && view.cards.verified === total && open.length === 0
  const stage = open.length > 0 ? '待修复' : verified ? '已验证' : '待验证'
  const since = sinceSeenText(view.sinceSeen)
  const verdict = props.focus?.kind === 'verdict'
  return (
    <div data-acceptance-view="ready" style={S.view}>
      {verdict && <VerdictDialog key={view.taskId} view={view} act={act} close={() => { props.navigate?.({ kind: 'view', viewKey: 'acceptance' }) }} />}
      {!verdict && notice !== undefined && <div role="alert" style={S.warn}>{notice}</div>}
      <div data-detail-grid="" className="task-layout progress-layout">
        <div className="task-main">
          <section className="progress-brief task-brief" data-detail-brief="">
            <div className="line progress-kicker">
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2 4 5v6q0 7 8 11 8-4 8-11V5L12 2Zm-4 10 3 3 5-6" /></svg>
              独立验证<span className={verified ? 'tag green' : 'tag amber'}>{stage}</span>
            </div>
            <h2>{view.cards.verified}/{total} 已独立验证 · {open.length} 条未关闭发现</h2>
            <p>{verified ? '所有验证项均有独立记录。' : open.length ? '处理未关闭的发现后，请发起复验。' : total ? '仍有验证项需要独立验证。' : EMPTY_TEXT}</p>
            {since !== undefined && <div style={S.muted} data-acceptance-since="">{since}</div>}
          </section>
          {view.findings.length > 0 && <section>
            <div className="line progress-heading"><h2>{open.length ? '待修复' : '检视发现'}</h2><span className="count">{open.length}</span></div>
            <FindingsPart view={view} act={run} navigate={props.navigate} />
          </section>}
          <section>
            <div className="line progress-heading"><h2>验证项</h2><span className="count">{total}</span></div>
            <div data-claim-tree="" className="panel">
              {view.claims.length === 0 ? <div data-acceptance-empty="" style={S.muted}>{EMPTY_TEXT}</div>
                : cardFilterOf(view, filter).map(c => <ClaimRow key={c.id} claim={c} act={run} taskId={view.taskId} navigate={props.navigate} />)}
            </div>
          </section>
          {view.acceptance && <div className="manual-record" data-acceptance-verdict={view.acceptance.verdict}>
            人工记录 · {view.acceptance.verdict === 'accepted' ? '验收通过' : '验收不通过'}
            {view.acceptance.note && <p>{view.acceptance.note}</p>}
            {!verified && <small>人工结论不改变独立验证结果。</small>}
          </div>}
        </div>
        <aside className="task-side">
          <section>
            <div className="line progress-heading"><h2>检视与复验</h2></div>
            <ol className="task-activity">
              {(['verified', 'pending', 'attention'] as const).map(k => (
                <li key={k} className={k === 'verified' ? 'complete' : k === 'pending' ? 'active' : 'risk'}>
                  <small>{k === 'verified' ? '检视' : k === 'pending' ? '待验证' : '待处理'}</small>
                  <button type="button" className="plain activity-link" data-acceptance-card={k} aria-pressed={filter === k}
                    style={filter === k ? { background: T.activeBg } : undefined} onClick={() => { setFilter(filter === k ? 'all' : k) }}>
                    <span className="grow"><b>{view.cards[k]} {CARD_LABEL[k]}</b><small>{filter === k ? '显示全部验证项' : '查看对应验证项'}</small></span>
                  </button>
                </li>
              ))}
            </ol>
            {view.cards.notApplicable > 0 && <div data-acceptance-na="" style={S.muted}>另有 {view.cards.notApplicable} 条已声明不适用</div>}
          </section>
          {!!props.pendingRequests?.length && <section data-acceptance-requests="">
            <div className="line progress-heading"><h2>待处理</h2><span className="count">{props.pendingRequests.length}</span></div>
            <div className="panel">{props.pendingRequests.map(item => (
              <div className="progress-row" key={item.request ? JSON.stringify(item.request) : item.dispatchId}>
                <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
                  <path d={item.question ? 'M4 4h16v13H9l-5 4Z' : 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5L12 2Zm-4 10 3 3 5-6'} />
                </svg>
                <span className="grow">{item.text}</span>
                <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" disabled={!props.navigate}
                  onClick={() => { props.navigate?.({ kind: 'room', dispatchId: item.dispatchId, ...(item.request ? { request: item.request } : {}) }) }}>
                  {item.request ? (item.question ? '答复' : '审批') : '查看'}
                </button>
              </div>
            ))}</div>
          </section>}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { const text = globalThis.prompt?.('新主张'); if (text) run('createClaim', { taskId: view.taskId, text }) }}>写一条主张</button>
            <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-start-review="" aria-label="发起检视（全部适用主张）" onClick={() => {
              // 待复检只取仍在候选里的（视图刷新后状态可能已变），点按后复位——判定只在 startReviewOf（F016-CODE-064，有单测）。
              const start = startReviewOf(view, recheck)
              run('startReview', start.input)
              setRecheck(start.picked)
            }}>发起检视</button>
            <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { run('designVerification', { taskId: view.taskId, claimIds: view.claims.filter(c => c.rev > 0 && c.status !== 'not_applicable').map(c => c.id) }) }}>为主张设计验证</button>
          </div>
          <RecheckPicker view={view} picked={recheck} onChange={setRecheck} />
        </aside>
      </div>
    </div>
  )
}
