/** 已接入机器的 CLI 与账号清单。 */
import { AGY_FAMILY_ID } from '@qiaozhi/orkest-contracts'
import { runtimeTabKeyOf } from '@qiaozhi/orkest-core-domain'
import type { RuntimeTab, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import type { CoordinatorApi } from '../../data/api.ts'
import { ComboTable } from './combo-table.tsx'
import { agyAccountRowsOf } from './agy-accounts-model.ts'
import { adapterRowsOf, authTextOf, comboRowsOf, noExecutorStateOf, statusOf } from './runtime-model.ts'
import { AccountQuota, QuotaText, Status } from './runtime-parts.tsx'

export function RuntimeOverview({ view, tabs, coordinator, checking, onRecheck, onOpenTab, onOpenPluginSettings }: {
  view: RuntimeView; tabs: readonly RuntimeTab[]; coordinator: CoordinatorApi | undefined; checking: boolean; onRecheck: () => void
  onOpenTab: (key: string) => void; onOpenPluginSettings: () => void
}) {
  const rows = adapterRowsOf(view, tabs)
  const agyAccounts = agyAccountRowsOf(view)
  const noExecutor = noExecutorStateOf(view, tabs)
  return (
    <div data-runtime-overview="">
      <h2 className="rt-h rt-inventory-heading">
        CLI 与账号
        <span className="rt-h-act">
          <button type="button" data-runtime-recheck="all" disabled={checking} onClick={onRecheck}>{checking ? <span data-runtime-checking="">检查中…</span> : '刷新状态'}</button>
        </span>
      </h2>
      {noExecutor === 'none_installed' && (
        <p data-runtime-empty="executors" data-runtime-empty-kind={noExecutor} className="rt-unknown">
          还没有配置 CLI 执行器。
          <button type="button" data-runtime-install="" onClick={onOpenPluginSettings}>去插件面板 →</button>
        </p>
      )}
      <div data-runtime-table="adapters" className="rt-inventory">
        {rows.map(row => {
          const tab = tabs.find(t => t.key === row.key)
          const accounts = tab?.kind === 'executor' && tab.state === 'enabled'
            ? view.executors.filter(e => runtimeTabKeyOf(e.executorId) === row.key) : []
          return (
            <section key={row.key} data-runtime-adapter-row={row.key} className="rt-provider">
              <header className="rt-provider-head">
                <div><h3>{row.label}</h3>{row.version !== '—' && <small data-runtime-cli-version="">{row.version}</small>}
                  {tab?.kind === 'executor' && accounts.length > 0 && <small>
                    {accounts.some(account => account.online || account.version !== undefined) ? 'CLI 已检测'
                      : accounts.every(account => account.reason?.startsWith('missing_binary') === true) ? '未找到 CLI' : 'CLI 安装状态未知'}
                  </small>}</div>
                <Status status={row.status} reasonLine />
                <button type="button" className="rt-action" data-runtime-manage={row.key} onClick={() => { onOpenTab(row.key) }}>{tab?.kind === 'executor' ? '管理' : '详情'}<span className="rt-screen-reader"> {row.label}</span></button>
              </header>
              {(tab?.kind === 'native' || accounts.length === 0) && <QuotaText quota={row.quota} />}
              {accounts.map(account => {
                const agy = row.key === AGY_FAMILY_ID ? agyAccounts.find(e => e.executorId === account.executorId) : undefined
                return (
                  <div key={account.executorId} className="rt-account-overview" data-runtime-account-overview={account.executorId}>
                    <strong>{agy?.removable === false ? '默认账号' : agy?.label ?? account.displayName}</strong>
                    <span>{account.auth === undefined ? '登录状态未知' : authTextOf(account)}{!account.online && accounts.length > 1 && <small className="rt-account-reason">{statusOf(account).why}</small>}</span>
                    <span>{account.subscriptionTier ?? '订阅未报告'}</span>
                    <AccountQuota executor={account} />
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
      <details className="rt-detail" data-runtime-ratings="">
        <summary>推荐档次</summary>
        <p className="rt-note">供协调推荐使用。未评级的组合仍可派工。</p>
        <ComboTable rows={comboRowsOf(view)} coordinator={coordinator} detail={false} grouped name="all" />
      </details>
    </div>
  )
}
