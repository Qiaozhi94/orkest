/** F054 UX-001: select and manage registered Codex accounts on one tab. */
import { useRef, useState, useSyncExternalStore } from 'react'
import { writeSettingsField } from '@qiaozhi/orkest-contracts'
import type { RuntimeView } from '@qiaozhi/orkest-core-service/types'
import { settingsAccess, subscribeSettingsAccess } from '../../settings/settings-access.ts'
import { codexAccountEditOf, codexAccountRowsOf, type CodexAccountEdit, type CodexAccountsConfig } from './codex-accounts-model.ts'

const NS = 'orkest-executor-codex'
const NO_FORM = { getSnapshot: () => undefined, subscribe: () => () => undefined }
const LABELS: Record<string, string> = { signed_in: '已登录', signed_out: '未登录', unknown: '待确认', unavailable: '不可用' }

export function CodexAccounts({ view, selected, select }: { view: RuntimeView; selected: string; select: (id: string) => void }) {
  const access = useSyncExternalStore(subscribeSettingsAccess, settingsAccess)
  const form = access?.forms.get(NS) ?? NO_FORM
  const snapshot = useSyncExternalStore(form.subscribe.bind(form), form.getSnapshot.bind(form))
  const config = snapshot?.status === 'ready' ? snapshot.value as CodexAccountsConfig | undefined : undefined
  const writable = snapshot?.status === 'ready' && snapshot.writable
  const [accountId, setAccountId] = useState('')
  const [message, setMessage] = useState<string>()
  const [removing, setRemoving] = useState<string>()
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)

  const apply = async (edit: CodexAccountEdit): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setMessage(undefined)
    try {
      const current = settingsAccess()
      const fresh = current?.forms.get(NS).getSnapshot()
      if (current === undefined || fresh?.status !== 'ready' || !fresh.writable) { setMessage('设置服务不可写'); return }
      const result = codexAccountEditOf(fresh.value as CodexAccountsConfig | undefined, edit)
      if (!result.ok) { setMessage(result.reason); return }
      const outcome = await writeSettingsField(current.write, { ns: NS, path: ['accounts'], value: result.accounts, revision: fresh.revision })
      if (outcome.kind !== 'saved') { setMessage(outcome.text); return }
      if (edit.kind === 'add') setAccountId('')
      else setRemoving(undefined)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '无法保存 Codex 账号')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  const rows = codexAccountRowsOf(config, view.executors)
  return <section className="rt-card" data-codex-accounts="">
    <h3>账号</h3>
    {!writable && <p className="rt-note">设置只读，仍可查看和登录现有账号。</p>}
    {rows.map(row => <div className="rt-line" data-codex-account={row.executorId} key={row.executorId}>
      <button type="button" aria-pressed={selected === row.executorId} onClick={() => { select(row.executorId) }}>{row.accountId}</button>
      <span>{LABELS[row.state] ?? row.state}</span>
      {row.reason !== undefined && <small className="rt-why">{row.reason}</small>}
      {!row.isDefault && removing !== row.accountId && <button type="button" disabled={!writable || saving} onClick={() => { setRemoving(row.accountId) }}>移除</button>}
      {removing === row.accountId && <>
        <small>此账号的运行中进程会停止，历史会话仍可查看。</small>
        <button type="button" disabled={!writable || saving} onClick={() => { void apply({ kind: 'remove', accountId: row.accountId }) }}>确认移除</button>
        <button type="button" onClick={() => { setRemoving(undefined) }}>取消</button>
      </>}
    </div>)}
    <form className="rt-line" onSubmit={event => { event.preventDefault(); void apply({ kind: 'add', accountId: accountId.trim() }) }}>
      <input aria-label="Codex 账号 ID" placeholder="账号 ID" value={accountId} disabled={!writable || saving} onChange={event => { setAccountId(event.target.value) }} />
      <button type="submit" disabled={!writable || saving || accountId.trim() === ''}>添加账号</button>
    </form>
    {message !== undefined && <p className="rt-note warn" role="alert">{message}</p>}
  </section>
}
