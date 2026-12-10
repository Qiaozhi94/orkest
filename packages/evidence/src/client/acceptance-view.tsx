/**
 * F016 T029 — 验收视图（`task.view` key `acceptance`；spec `UX-001`～`UX-007`，design §6）：四段——当前范围 / 三张卡 + 「上次查看后」
 * 变更行 / 主张—论证—证据树 / Finding 列表，加验收结论。读取中 / 空（引导写第一条主张）/ 出错各有文案。
 * @module @qiaozhi/orkest-evidence/client/acceptance-view
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { TaskViewOwnerProps } from '@qiaozhi/orkest-contracts/client'

import { CARD_LABEL, EMPTY_TEXT, LOADING_TEXT, acceptanceConfirmOf, cardFilterOf, focusSelectorOf, sinceSeenText, startReviewOf } from './acceptance-model.ts'
import type { CardFilter } from './acceptance-model.ts'
import type { EvidenceAction } from './api.ts'
import { ClaimRow } from './claims-part.tsx'
import type { ConnectionStore } from './connection.ts'
import { FindingsPart, RecheckPicker } from './findings-part.tsx'
import { S } from './styles.ts'
import { useAcceptance } from './use-acceptance.ts'

export function AcceptanceView(props: TaskViewOwnerProps & { connection: ConnectionStore }) {
  const conn = useSyncExternalStore(props.connection.subscribe, props.connection.getSnapshot)
  const { query, notice, act } = useAcceptance(conn.evidence, props.taskId)
  const [filter, setFilter] = useState<CardFilter>('all')
  const [recheck, setRecheck] = useState<readonly string[]>([])
  const run = (action: EvidenceAction, input: Record<string, unknown>) => { void act(action, input) }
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
  const since = sinceSeenText(view.sinceSeen)
  const decide = (verdict: 'accepted' | 'rejected') => {
    const need = acceptanceConfirmOf(view, verdict)
    if (need.confirm.length > 0 && globalThis.confirm?.(`有 ${String(need.confirm.length)} 条主张未达「已独立验证」，仍要验收通过？`) !== true) return
    const note = need.noteRequired ? globalThis.prompt?.('写一句说明') ?? '' : ''
    if (need.noteRequired && note.trim() === '') return
    run('decideAcceptance', { taskId: view.taskId, verdict, note, confirmNonVerified: need.confirm.length > 0 })
  }
  return (
    <div data-acceptance-view="ready" style={S.view}>
      {notice !== undefined && <div role="alert" style={S.warn}>{notice}</div>}
      <div style={S.cards}>
        {(['verified', 'pending', 'attention'] as const).map(k => (
          <button key={k} type="button" data-acceptance-card={k} aria-pressed={filter === k} style={S.card} onClick={() => { setFilter(f => (f === k ? 'all' : k)) }}>
            <div style={{ fontSize: 18 }}>{view.cards[k]}</div><div style={S.muted}>{CARD_LABEL[k]}</div>
          </button>
        ))}
      </div>
      {view.cards.notApplicable > 0 && <div data-acceptance-na="" style={S.muted}>另有 {view.cards.notApplicable} 条已声明不适用</div>}
      {since !== undefined && <div data-acceptance-since="" style={S.muted}>{since}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" style={S.button} onClick={() => { const text = globalThis.prompt?.('新主张'); if (text) run('createClaim', { taskId: view.taskId, text }) }}>写一条主张</button>
        <button type="button" style={S.button} data-start-review="" onClick={() => {
          // 待复检只取仍在候选里的（视图刷新后状态可能已变），点按后复位——判定只在 startReviewOf（F016-CODE-064，有单测）。
          const start = startReviewOf(view, recheck)
          run('startReview', start.input)
          setRecheck(start.picked)
        }}>发起检视</button>
        <button type="button" style={S.button} onClick={() => { run('designVerification', { taskId: view.taskId, claimIds: view.claims.filter(c => c.rev > 0 && c.status !== 'not_applicable').map(c => c.id) }) }}>为主张设计验证</button>
      </div>
      <RecheckPicker view={view} picked={recheck} onChange={setRecheck} />
      <div data-claim-tree="" style={S.section}>
        {view.claims.length === 0 ? <div data-acceptance-empty="" style={S.muted}>{EMPTY_TEXT}</div>
          : cardFilterOf(view, filter).map(c => <ClaimRow key={c.id} claim={c} act={run} taskId={view.taskId} navigate={props.navigate} />)}
      </div>
      <FindingsPart view={view} act={run} navigate={props.navigate} />
      <div data-acceptance-verdict={view.acceptance?.verdict ?? 'none'} style={S.section}>
        {view.acceptance !== undefined && <div style={S.muted}>当前验收结论：{view.acceptance.verdict === 'accepted' ? '验收通过' : '验收不通过'}{view.acceptance.note === '' ? '' : `（${view.acceptance.note}）`}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" style={S.button} data-acceptance-accept="" onClick={() => { decide('accepted') }}>验收通过</button>
          <button type="button" style={S.button} data-acceptance-reject="" onClick={() => { decide('rejected') }}>验收不通过</button>
        </div>
      </div>
    </div>
  )
}
