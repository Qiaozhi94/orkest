/**
 * F008 UX-003 — Room 内提问卡（基线稿 VS-16 扩成多题）：卡头「？提问 · <成员> 需要你回答」，每题一段（header 与原文；
 * 单选 + 「其它」自由文本 / 多选复选），全部作答后「提交」可点，「跳过这次提问」始终可点；子 agent 发起的注明来源。
 * 提交或跳过后整卡只读、保留每题答案或「已跳过」；适配器已替它结算的（原文重复）只读呈现原因。
 * @module @qiaozhi/orkest-core-ui/client/views/question-card
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../data/api.ts'
import type { CoreApi } from '../data/api.ts'
import { matchesFocusRequest, navigationState } from '../navigation-state.ts'
import { OTHER, answerText, answersOf, canSubmit, questionsOf, setOther, toggle } from '../question-model.ts'
import type { Draft, QuestionStatus } from '../question-model.ts'
import { card, muted, T } from './styles.ts'

export type Answered = { readonly action: 'decline' } | { readonly action: 'accept'; readonly answers: Readonly<Record<string, string | readonly string[]>> }

export function QuestionCard(props: {
  item: ExecutionStreamItem; status: QuestionStatus; memberName: string; executionId: string; api: CoreApi
  answered?: Answered; onAnswered: (answer: Answered) => void
}) {
  const { item, status } = props
  const questions = questionsOf(item)
  const [draft, setDraft] = useState<Draft>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const requestId = item.requestId ?? ''
  const cardRef = useRef<HTMLElement>(null)
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const focusedRequest = matchesFocusRequest(nav.focusRequest, { kind: 'input', executionId: props.executionId, requestId: item.requestId })
  useEffect(() => {
    if (focusedRequest) cardRef.current?.scrollIntoView?.({ block: 'center' })
  }, [focusedRequest])
  const submit = (answer: Answered): void => {
    setBusy(true)
    setError(undefined)
    void props.api.answerInput({ executionId: props.executionId, requestId, ...answer }).then(r => {
      if (isRejection(r)) setError(r.message)
      else props.onAnswered(answer)
    }, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)) }).finally(() => { setBusy(false) })
  }
  const pending = status === 'pending'
  return (
    <section ref={cardRef} data-question-card={requestId} data-request-id={requestId} data-execution-id={props.executionId} data-focused={focusedRequest ? 'true' : undefined} data-question-status={status}
      style={{ ...card, borderColor: pending ? T.warn : T.border, background: pending ? T.warnBg : T.layer1, margin: '6px 0' }}>
      <header style={{ fontWeight: 600, marginBottom: 4 }}>？提问 · {props.memberName} 需要你回答</header>
      {item.origin !== undefined && <div data-question-origin="" style={{ ...muted, fontSize: 12 }}>{item.origin}</div>}
      {questions === undefined
        ? <div data-question-prompt="" style={{ whiteSpace: 'pre-wrap' }}>{item.message}</div>
        : questions.map(q => (
          <fieldset key={q.id} data-question={q.id} disabled={!pending || busy} style={{ border: 'none', padding: 0, margin: '6px 0' }}>
            <legend style={{ fontWeight: 600, fontSize: 13 }}>{q.header === undefined ? '' : `${q.header} · `}{q.question}</legend>
            {pending ? (
              <>
                {q.options.map(o => (
                  <label key={o.id} style={{ display: 'block', fontSize: 13 }} {...(o.description === undefined ? {} : { title: o.description })}>
                    <input type={q.multiSelect ? 'checkbox' : 'radio'} name={`${requestId}:${q.id}`} data-question-option={o.id}
                      checked={(draft[q.id]?.picked ?? []).includes(o.id)} onChange={() => { setDraft(d => toggle(d, q, o.id)) }} /> {o.label}
                  </label>
                ))}
                {!q.multiSelect && (
                  <label style={{ display: 'block', fontSize: 13 }}>
                    <input type="radio" name={`${requestId}:${q.id}`} data-question-option="other" checked={(draft[q.id]?.picked ?? []).includes(OTHER)} onChange={() => { setDraft(d => setOther(d, q, d[q.id]?.other ?? '')) }} /> 其它：
                    <input type="text" data-question-other="" value={draft[q.id]?.other ?? ''} onChange={e => { const text = e.target.value; setDraft(d => setOther(d, q, text)) }}
                      style={{ font: 'inherit', fontSize: 12, marginLeft: 4, padding: '1px 4px', border: `1px solid ${T.border2}`, borderRadius: 4, background: T.bg, color: T.label }} />
                  </label>
                )}
              </>
            ) : (
              <div data-question-answer="" style={{ ...muted, fontSize: 13 }}>
                {props.answered === undefined ? '' : props.answered.action === 'decline' ? '已跳过' : answerText(q, props.answered.answers[q.id])}
              </div>
            )}
          </fieldset>
        ))}
      {pending && (
        <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
          <Button size="sm" variant="primary" data-question-action="submit" disabled={busy || questions === undefined || !canSubmit(questions, draft)}
            onClick={() => { const answers = questions === undefined ? undefined : answersOf(questions, draft); if (answers !== undefined) submit({ action: 'accept', answers }) }}>提交</Button>
          <Button size="sm" variant="outline" data-question-action="decline" disabled={busy} onClick={() => { submit({ action: 'decline' }) }}>跳过这次提问</Button>
        </div>
      )}
      {status === 'answered' && <span data-question-note="" style={muted}>{props.answered?.action === 'decline' ? '✓ 已跳过 · 执行继续' : '✓ 已回答 · 执行继续'}</span>}
      {status === 'resolved' && props.answered === undefined && <span data-question-note="" style={muted}>这条提问已处理（或已随执行结束失效）</span>}
      {status === 'readonly' && <span data-question-note="" style={muted}>此提问无法在会话中作答，已由 Orkest 跳过</span>}
      {error !== undefined && <span role="alert" data-question-error="" style={{ display: 'block', color: T.error, fontSize: 12 }}>{error}</span>}
    </section>
  )
}
