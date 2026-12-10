/**
 * F050（spec FR-001 / FR-004 / FR-005、UX-001 / UX-002；design §6）——运行时页 agy tab 的「账号」小节。
 *
 * 一行一个账号：显示名（失焦即写）、账号 id、状态、订阅等级、组合数、私有目录、登录（复用 F046 登录行，命令按账号）、只查本行的「重新检查」、
 * 额外账号的「删除」（先确认，写明在跑执行数）；末尾一行「添加账号」。写入经设置页同一份读写入口（`settings-access`）：缺省改名写 `label`，
 * 额外账号整体替换 `accounts`；写成功后等运行时推送。设置服务不在时只读。插件停用 / 加载失败时运行时页不渲染本小节（tab 显示停用态）。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/agy-accounts
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'

import { writeSettingsField } from '@qiaozhi/orkest-contracts'
import type { RuntimeExecutorView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import { settingsAccess, subscribeSettingsAccess } from '../../settings/settings-access.ts'
import type { SettingsAccess } from '../../settings/settings-access.ts'
import { AGY_SETTINGS_NS, agyAccountRowsOf, agyDeleteConfirmation, createAgyAccountWriter } from './agy-accounts-model.ts'
import type { AgyAccountEdit, AgyAccountRow, AgyAccountsConfig } from './agy-accounts-model.ts'
import type { DegradeNotice } from '../../runtime-focus.ts'
import type { LoginStarter } from './login-dialog.tsx'
import { authTextOf } from './runtime-model.ts'
import { AccountQuota } from './runtime-parts.tsx'
import { LoginTerminalLine } from './login-terminal.tsx'
import type { LoginOpener } from './login-terminal.tsx'

const NO_FORM = { getSnapshot: () => undefined, subscribe: () => () => {} }

function useAccess(): SettingsAccess | undefined {
  return useSyncExternalStore(subscribeSettingsAccess, settingsAccess)
}

function useConfig(access: SettingsAccess | undefined): { readonly config: AgyAccountsConfig; readonly revision: number | undefined; readonly writable: boolean } {
  const form = access?.forms.get(AGY_SETTINGS_NS) ?? NO_FORM
  const snap = useSyncExternalStore(form.subscribe.bind(form), form.getSnapshot.bind(form))
  const value = (snap?.status === 'ready' ? snap.value : undefined) as AgyAccountsConfig | undefined
  return { config: value ?? {}, revision: snap?.revision, writable: snap?.status === 'ready' && snap.writable }
}

export function AgyAccounts({ view, checking, recheckRuntime, hostname, profileDir, onOpenLoginTerminal, onStartLogin, loginNotice }: {
  view: RuntimeView; checking: (executorId: string) => boolean
  /** 只查一个账号（F050 FR-004）。 */
  recheckRuntime: (input: { readonly executorId: string }) => void
  hostname: string; profileDir?: string; onOpenLoginTerminal?: LoginOpener; onStartLogin?: LoginStarter
  /** F050-CODE-005：「改用终端」回来时留下的降级 / 中断提示，交给对应账号那一行。 */
  loginNotice?: { readonly executorId: string; readonly notice: DegradeNotice | 'interrupted' }
}): ReactNode {
  const access = useAccess()
  const { config, writable } = useConfig(access)
  const [message, setMessage] = useState<string | undefined>()
  const rows = agyAccountRowsOf(view)
  // F050-CODE-001：编辑排成一列，每笔轮到写入时现读表单的最新值与修订号（不用渲染时捕获的旧值）
  const live = useRef(access)
  live.current = access
  const snapOf = () => { const form = live.current?.forms.get(AGY_SETTINGS_NS).getSnapshot(); return form?.status === 'ready' ? form : undefined }
  const writer = useRef(createAgyAccountWriter({
    getConfig: () => (snapOf()?.value as AgyAccountsConfig | undefined) ?? {},
    servicesAvailable: () => snapOf()?.writable === true,
    write: async ({ path, value }) => {
      const outcome = await writeSettingsField(live.current!.write, { ns: AGY_SETTINGS_NS, path, value, revision: snapOf()?.revision })
      if (outcome.kind !== 'saved') throw new Error(outcome.text)
    },
  })).current
  const apply = async (edit: AgyAccountEdit): Promise<boolean> => {
    const result = await writer.apply(edit)
    setMessage(result.ok ? undefined : result.reason)
    return result.ok
  }
  return (
    <section data-agy-accounts="" className="rt-agy-accounts">
      <h2 className="rt-h">账号</h2>
      {access === undefined || !writable ? <p data-agy-accounts-readonly="" className="rt-note warn">设置服务不可用：账号列表只读</p> : null}
      {rows.map(row => (
        <AccountRow key={row.executorId} row={row} configLabel={row.accountId === '' ? (config.label ?? '') : (config.accounts?.find(a => a.id === row.accountId)?.label ?? '')} executor={view.executors.find(e => e.executorId === row.executorId)!} view={view} checking={checking(row.executorId)} editable={access !== undefined && writable}
          onRename={label => apply({ kind: 'rename', ...(row.accountId === '' ? {} : { id: row.accountId }), label })}
          onRemove={() => apply({ kind: 'remove', id: row.accountId })}
          onRecheck={() => { recheckRuntime({ executorId: row.executorId }) }}
          hostname={hostname} {...(profileDir === undefined ? {} : { profileDir })} onOpenLoginTerminal={onOpenLoginTerminal} onStartLogin={onStartLogin}
          {...(loginNotice?.executorId === row.executorId ? { notice: loginNotice.notice } : {})} />
      ))}
      <AddAccount editable={access !== undefined && writable} onAdd={(id, label) => apply({ kind: 'add', account: { id, label } })} />
      {message === undefined ? null : <p data-agy-accounts-error="" className="rt-note warn">{message}</p>}
    </section>
  )
}

function AccountRow({ row, configLabel, executor, view, checking, editable, onRename, onRemove, onRecheck, hostname, profileDir, onOpenLoginTerminal, onStartLogin, notice }: {
  row: AgyAccountRow; configLabel: string; executor: RuntimeExecutorView; view: RuntimeView; checking: boolean; editable: boolean
  onRename: (label: string) => Promise<boolean>; onRemove: () => Promise<boolean>; onRecheck: () => void
  hostname: string; profileDir?: string; onOpenLoginTerminal: LoginOpener | undefined; onStartLogin: LoginStarter | undefined; notice?: DegradeNotice | 'interrupted'
}): ReactNode {
  const current = configLabel
  const [label, setLabel] = useState(current)
  useEffect(() => { setLabel(current) }, [current])
  const [confirming, setConfirming] = useState(false)
  return (
    <article data-agy-account={row.executorId} data-agy-account-state={row.online ? 'online' : 'offline'} className="rt-agy-account">
      <div className="rt-account-overview">
        <strong>{row.removable ? (current || row.accountId) : (current || '默认账号')}</strong>
        <span data-agy-account-status="">{executor.auth === undefined ? '登录状态未知' : authTextOf(executor)}{!row.online && row.reason !== undefined && <small className="rt-account-reason">{row.reason}</small>}</span>
        <span data-agy-account-tier="">{row.subscriptionTier === undefined ? '订阅未报告' : String(row.subscriptionTier)}</span>
        <AccountQuota executor={executor} />
      </div>
      <div className="rt-line rt-account-actions">
        {(executor.auth?.state !== 'signed_in' || notice !== undefined) && <LoginTerminalLine e={executor} hostname={hostname} {...(profileDir === undefined ? {} : { profileDir })} {...(notice === undefined ? {} : { notice })} onOpen={onOpenLoginTerminal} onStart={onStartLogin} />}
        <button type="button" data-agy-account-recheck={row.executorId} disabled={checking} onClick={onRecheck}>{checking ? '检查中…' : '重新检查'}</button>
      </div>
      <details className="rt-detail">
        <summary>账号设置</summary>
        <div className="rt-line">
          <small data-agy-account-id="">{row.accountId === '' ? '缺省' : row.accountId}</small>
          <input data-agy-account-label={row.executorId} aria-label="显示名" value={label} disabled={!editable} placeholder={row.accountId === '' ? 'agy' : '显示名'}
            onChange={e => { setLabel(e.target.value) }} onBlur={() => { if (label.trim() !== current.trim()) void onRename(label).then(ok => { if (!ok) setLabel(current) }) }} />
          {row.removable && !confirming ? <button type="button" data-agy-account-remove={row.executorId} disabled={!editable} onClick={() => { setConfirming(true) }}>删除</button> : null}
        </div>
        <details className="rt-detail"><summary>私有目录</summary><code data-agy-account-dir="">{row.geminiDir === '' ? '—' : row.geminiDir}</code></details>
        {confirming ? (
          <span data-agy-account-confirm={row.executorId}>
            <span>{agyDeleteConfirmation({ label: row.label, executorId: row.executorId, view })}</span>
            <button type="button" data-agy-account-remove-confirm={row.executorId} onClick={() => { setConfirming(false); void onRemove() }}>确认删除</button>
            <button type="button" onClick={() => { setConfirming(false) }}>取消</button>
          </span>
        ) : null}
      </details>
    </article>
  )
}

function AddAccount({ editable, onAdd }: { editable: boolean; onAdd: (id: string, label: string) => Promise<boolean> }): ReactNode {
  const [id, setId] = useState('')
  const [label, setLabel] = useState('')
  return (
    <details data-agy-account-add="" className="rt-detail">
      <summary>添加账号</summary>
      <div className="rt-line">
        <input data-agy-account-add-id="" aria-label="账号 id" placeholder="账号 id（小写字母、数字、连字符）" value={id} disabled={!editable} onChange={e => { setId(e.target.value) }} />
        <input data-agy-account-add-label="" aria-label="显示名" placeholder="显示名" value={label} disabled={!editable} onChange={e => { setLabel(e.target.value) }} />
        <button type="button" data-agy-account-add-submit="" disabled={!editable || id.trim() === ''} onClick={() => { void onAdd(id.trim(), label).then(ok => { if (ok) { setId(''); setLabel('') } }) }}>添加账号</button>
      </div>
    </details>
  )
}
