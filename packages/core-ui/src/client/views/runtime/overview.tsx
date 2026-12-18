/** 已接入机器的 CLI 与账号清单。 */
import { useState } from 'react'
import { AGY_FAMILY_ID, CODEX_FAMILY_ID, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import { NATIVE_TAB_KEY, runtimeTabKeyOf } from '@qiaozhi/orkest-core-domain'
import type { RuntimeTab, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import type { CoordinatorApi } from '../../data/api.ts'
import { ComboTable } from './combo-table.tsx'
import { agyAccountRowsOf } from './agy-accounts-model.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { type AdapterRow, authTextOf, comboRowsOf, loginOfferedFor, noExecutorStateOf, statusOf } from './runtime-model.ts'
import { AccountQuota, Dot, QuotaText, Status } from './runtime-parts.tsx'

export function RuntimeOverview({ view, tabs, rows, coordinator, onOpenTab, onOpenPluginSettings, checking, onRecheck }: {
  view: RuntimeView; tabs: readonly RuntimeTab[]; coordinator: CoordinatorApi | undefined; rows: readonly AdapterRow[]
  onRecheck: (id?: string) => void; checking: (id: string) => boolean
  onOpenTab: (key: string, account?: string) => void; onOpenPluginSettings: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const pending = rows.filter(row => row.status.kind === 'unknown')
  const pendingIds = view.executors.filter(e => pending.some(row => row.key === runtimeTabKeyOf(e.executorId))).map(e => e.executorId)
  const busy = view.probing || pendingIds.some(checking)
  // 概览优先列出带账号操作的 CLI，内置载体排在其后。页签仍按原顺序。
  const online = rows.filter(row => row.status.kind === 'online')
    .sort((a, b) => Number(a.key === NATIVE_TAB_KEY) - Number(b.key === NATIVE_TAB_KEY))
  const others = rows.filter(row => row.status.kind !== 'online')
  const agyAccounts = agyAccountRowsOf(view)
  const noExecutor = noExecutorStateOf(view, tabs)
  return (
    <div data-runtime-overview="">
      {noExecutor === 'none_installed' && (
        <p data-runtime-empty="executors" data-runtime-empty-kind={noExecutor} className="rt-unknown">
          还没有配置 CLI 执行器。
          <button type="button" data-runtime-install="" onClick={onOpenPluginSettings}>去插件面板 →</button>
        </p>
      )}
      {pending.length > 0 && (
        <section className="banner banner--warning" aria-label="待核验" data-group-section="pending">
          <div className="banner-main">
            <div className="banner-title"><Dot kind="unknown" />待核验 ({pending.length})
              <span className="banner-desc">{pending.map(row => row.label).join('、')}</span>
            </div>
            {expanded && pending.map(row => (
              <div key={row.key} className="banner-actions">
                <span>{row.label} · {row.status.text}</span>
                <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { onOpenTab(row.key) }}>详情</button>
              </div>
            ))}
          </div>
          <div className="banner-actions">
            <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" aria-expanded={expanded}
              onClick={() => { setExpanded(!expanded) }}>{expanded ? '收起' : '查看'}</button>
            <button type="button" className="dsh-btn dsh-btn--primary dsh-btn--sm" disabled={busy}
              onClick={() => { onRecheck(pendingIds.length === 1 ? pendingIds[0] : undefined) }}>{busy ? '重查中' : '重查'}</button>
          </div>
        </section>
      )}
      <div data-runtime-table="adapters">
        {([['online', '在线 CLI', online], ['other', '离线与待核验', others]] as const).map(([group, label, entries]) =>
          entries.length > 0 && <section key={group} className="section-block" data-group-section={group}>
            <div className="section-header"><h2 className="section-title"><Dot kind={group === 'online' ? 'online' : 'unknown'} />{label}<span className="section-count">({entries.length})</span></h2></div>
            <div className="family-grid">
              {entries.map(row => {
                const tab = tabs.find(t => t.key === row.key)
                const accounts = tab?.kind === 'executor' && tab.state === 'enabled'
                  ? view.executors.filter(e => runtimeTabKeyOf(e.executorId) === row.key) : []
                const protocol = accounts[0]?.protocolFamily
                const method = protocol === 'codex_app_server' ? 'codex app-server' : protocol === 'claude_stream_json' ? 'claude -p stream-json'
                  : protocol === 'acp' ? row.key + ' acp' : protocol
                const running = accounts.reduce((sum, account) => sum + account.inflight.length, 0)
                return (
                  <section key={row.key} data-runtime-adapter-row={row.key} className="family-card">
                    <header className="family-card-head rt-provider-head">
                      <div className="family-id-wrap">
                        <div className="cli-mark" aria-hidden="true">{row.key === CODEX_FAMILY_ID ? 'Cx' : row.key === AGY_FAMILY_ID ? 'Ag' : row.label.slice(0, 2)}</div>
                        <div className="family-title-block">
                          <div className="family-title-line">
                            <h3 className="family-name">{row.key === AGY_FAMILY_ID ? 'Antigravity' : row.label}</h3>
                            {running > 0 && <span className="dsh-tag" data-tone="info">运行中 {running}</span>}
                            {tab?.kind === 'native' && <span className="dsh-tag" data-tone="neutral">内置</span>}
                            {row.status.kind === 'online' && row.status.text === '在线'
                              ? <span className="rt-screen-reader" data-rt-status="online">在线</span>
                              : <Status status={row.status} reasonLine />}
                          </div>
                          <div className="family-meta">
                            {row.version !== '—' && <><span data-runtime-cli-version="">{row.version}</span><span>·</span></>}
                            {accounts.length > 0 && group === 'online' && method && <><span>{method}</span><span>·</span></>}
                            {accounts.length > 0 && group !== 'online' && <span>{accounts.some(a => a.online || a.version !== undefined) ? 'CLI 已检测'
                              : accounts.every(a => a.reason?.startsWith('missing_binary') === true) ? '未找到 CLI' : 'CLI 安装状态未知'}</span>}
                            <span>{row.comboCount} 组合</span>
                            {accounts.length === 0 && <QuotaText quota={row.quota} />}
                          </div>
                        </div>
                      </div>
                      <div className="family-head-actions">
                        <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-runtime-manage={row.key} onClick={() => { onOpenTab(row.key) }}>打开<span className="rt-screen-reader"> {row.label}</span></button>
                        <button type="button" className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm" disabled title="更多 CLI 操作尚未接入" aria-label={row.label + ' 更多操作'}><WorkbenchIcon name="more" /></button>
                      </div>
                    </header>
                    {accounts.length > 0 && <div className="account-list">{accounts.map(account => {
                      const agy = row.key === AGY_FAMILY_ID ? agyAccounts.find(e => e.executorId === account.executorId) : undefined
                      const auth = account.auth?.state
                      const needsLogin = auth === 'signed_out' && (isPrivateCodexExecutor(account.executorId) || loginOfferedFor(account))
                      const separate = agy?.removable === true || isPrivateCodexExecutor(account.executorId)
                      return (
                        <div key={account.executorId} className="account-row" data-runtime-account-overview={account.executorId}>
                          <div className="account-who">
                            <div className="account-name-line">
                              <span>{agy?.removable === false ? '默认账号' : agy?.label ?? account.displayName}</span>
                              {separate && <span className="dsh-tag" data-tone="outline">独立</span>}
                            </div>
                            {(account.subscriptionTier !== undefined || auth !== 'signed_out') && <span className="account-plan">{account.subscriptionTier ?? '订阅未报告'}</span>}
                          </div>
                          <div className={auth === 'signed_out' ? 'account-state account-state--warn' : auth === 'unknown' ? 'account-state account-state--error' : 'account-state'} title={authTextOf(account)}>
                            {auth && <Dot kind={auth === 'signed_in' ? 'online' : auth === 'signed_out' ? 'unknown' : 'failed'} />}
                            {auth === 'signed_in' ? '已登录' : auth === 'signed_out' ? '未登录' : auth === 'unknown' ? '状态未知' : '登录状态未知'}
                            {!account.online && accounts.length > 1 && <small className="rt-account-reason">{statusOf(account).why}</small>}
                          </div>
                          <AccountQuota executor={account} inventory />
                          <div className="account-actions">
                            {auth === 'unknown'
                              ? <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" disabled={view.probing || checking(account.executorId)} onClick={() => { onRecheck(account.executorId) }}>重查</button>
                              : <button type="button" className={needsLogin ? 'dsh-btn dsh-btn--primary dsh-btn--sm' : 'dsh-btn dsh-btn--ghost dsh-btn--sm'}
                                onClick={() => { onOpenTab(row.key, account.executorId) }} title={needsLogin ? '打开账号详情进行登录' : '打开执行器查看档次'}>{needsLogin ? '登录' : '档次'}</button>}
                          </div>
                        </div>
                      )
                    })}</div>}
                  </section>
                )
              })}
            </div>
          </section>
        )}
      </div>
      <details className="rt-detail" data-runtime-ratings="">
        <summary>推荐档次</summary>
        <p className="rt-note">供协调推荐使用。未评级的组合仍可派工。</p>
        <ComboTable rows={comboRowsOf(view)} coordinator={coordinator} detail={false} grouped name="all" />
      </details>
    </div>
  )
}
