/** F056 原稿「记录人工结论」。人工判定不改变独立验证的结果。 */
import { useEffect, useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AcceptanceView } from '../types.ts'
import type { AcceptanceData } from './use-acceptance.ts'
import { acceptanceConfirmOf } from './acceptance-model.ts'
import { openFindingsOf } from './acceptance-summary-model.ts'
import { S } from './styles.ts'

export function VerdictDialog({ view, act, close }: { view: AcceptanceView; act: AcceptanceData['act']; close: () => void }) {
  const [note, setNote] = useState('')
  const [confirmed, setConfirmed] = useState<string>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  const open = openFindingsOf(view)
  const total = view.cards.verified + view.cards.pending + view.cards.attention
  const needsCheck = acceptanceConfirmOf(view, 'accepted').confirm.length > 0 || open.length > 0
  // 等待提交时轮询仍会继续。主张版本、验证状态或未关闭发现变化后，旧勾选失效。
  const scope = JSON.stringify([view.claims.map(c => [c.id, c.rev, c.status]), open.map(f => f.id)])
  useEffect(() => { setConfirmed(undefined) }, [scope])
  const submit = async (verdict: 'accepted' | 'rejected') => {
    if (busy.current) return
    const need = acceptanceConfirmOf(view, verdict)
    if (verdict === 'accepted' && needsCheck && confirmed !== scope) { setError('请先核对未验证项和未关闭发现。'); return }
    if (need.noteRequired && !note.trim()) { setError('请填写验收说明。'); return }
    busy.current = true
    setPending(true)
    setError(undefined)
    try {
      const result = await act('decideAcceptance', {
        taskId: view.taskId, verdict, note: note.trim(), confirmNonVerified: need.confirm.length > 0,
      })
      if (result?.ok) close()
      else setError(result?.message ?? '验收服务暂时不可用。')
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败，请重试。')
    } finally {
      busy.current = false
      setPending(false)
    }
  }
  return <Modal open title="提交验收结论" closeLabel="关闭验收结论" onClose={() => { if (!busy.current) close() }}
    footer={<div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
      <Button variant="outline" disabled={pending} data-acceptance-reject="" onClick={() => { void submit('rejected') }}>不通过</Button>
      <Button variant="primary" disabled={pending} data-acceptance-accept="" onClick={() => { void submit('accepted') }}>验收通过</Button>
    </div>}>
    <div data-verdict-form="" style={{ display: 'grid', gap: 14 }}>
      <div>{view.cards.verified}/{total} 已独立验证 · {open.length} 条未关闭发现</div>
      {needsCheck && <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input type="checkbox" checked={confirmed === scope} disabled={pending} onChange={e => { setConfirmed(e.currentTarget.checked ? scope : undefined) }} />
        已核对未验证项和未关闭发现
      </label>}
      <label style={{ display: 'grid', gap: 6 }}>验收说明
        <textarea rows={3} value={note} placeholder="输入验收说明" disabled={pending} onChange={e => { setNote(e.currentTarget.value) }}
          style={{ font: 'inherit', color: 'inherit', background: 'var(--dsw-alias-bg-module-platform)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: 10, resize: 'vertical' }} />
      </label>
      {error && <div role="alert" style={S.warn}>{error}</div>}
    </div>
  </Modal>
}
