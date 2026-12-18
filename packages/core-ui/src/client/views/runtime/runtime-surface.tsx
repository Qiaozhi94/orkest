/**
 * F014 T021（spec FR-001 / FR-002 / FR-003 / FR-017 / UX-002 / UX-004；design §6）：运行时工作面——左栏本机一行，主栏 概览 → dsh 原生 → 各执行器。
 * tab 三态在浏览器侧按 dsh 插件清单合成（`tabsOf`），计数行、tab 栏、适配器表共用这一次结果。
 * BUG-20261109003：结构与类名照基线稿（`index.html` 的 `.rt-surface`：`.sp-list` 左栏 + `.sp-main` 机器头 / 胶囊 tab / 正文），
 * 样式在 `runtime-style.ts`；「添加机器」「暂停全部派工」置灰，「后续版本开放」只在悬停说明里；只有正文区滚动。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/runtime-surface
 */
import { useEffect, useMemo, useState } from 'react'

import { AGY_FAMILY_ID, CODEX_FAMILY_ID, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import { OVERVIEW_TAB_KEY, runtimeCountsOf, runtimeTabKeyOf, tabsOf } from '@qiaozhi/orkest-core-domain'

import type { CoordinatorApi, CoreApi } from '../../data/api.ts'
import type { WorkbenchHost } from '../../plugin-host.ts'
import { AdapterPage, OffAdapterPage } from './adapter-page.tsx'
import { AgyAccounts } from './agy-accounts.tsx'
import { CodexAccounts } from './codex-accounts.tsx'
import { startPrivateCodexLogin } from './private-codex-login.ts'
import { NativePage } from './native-page.tsx'
import { RuntimeOverview } from './overview.tsx'
import { adapterRowsOf, machineMetaOf, resetAtTextOf, runtimeFocusOf, snapshotLineOf, snapshotStoreTextOf } from './runtime-model.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { Dot } from './runtime-parts.tsx'
import { RUNTIME_CSS } from './runtime-style.ts'
import { useRuntimeView } from './use-runtime-view.ts'
import { executorBundleOf, openPluginsOf } from '../../plugin-bundles.ts'
import { takeRuntimeFocus } from '../../runtime-focus.ts'
import { openDshSettings } from '../../dsh-settings-opener.ts'
import type { RuntimeFocusMark } from '../../runtime-focus.ts'
import { loginOpenerOf } from './login-terminal.tsx'
import { loginStarterOf } from './login-dialog.tsx'

declare const __ORKEST_RUNTIME_CSS__: string
const LATER = '后续版本开放'
/**
 * 打开 dsh 设置（「dsh 原生」页的去配置：模型与密钥、默认协调载体都在设置里）。dsh 的设置壳不公开「打开某一节」的入口，只能点它在竖栏的按钮；
 * 0.2.2 起那是账号菜单，要再点菜单里的「设置」（`dsh-settings-opener.ts`）。
 */
function openSettings(): void {
  openDshSettings()
}

/**
 * F013 T024（DOC-017）：去启用 / 去配置直达插件面板里该执行器的 bundle；宿主没有插件导航时退回打开 dsh 设置（旧行为）。
 * F041：不认识的执行器（替身、第三方）与「去装执行器」没有对应的包，打开插件列表（`openPluginsOf` 不带包）。
 */
function pluginOpener(host: WorkbenchHost | undefined): (packageName: string | undefined) => void {
  return packageName => { if (!(packageName === undefined ? openPluginsOf(host, undefined) : host?.openPluginBundle?.(packageName) === true)) openSettings() }
}

export function RuntimeSurface({ api, coordinator, host, onExecutorsChanged }: { api: CoreApi; coordinator: CoordinatorApi | undefined; host: WorkbenchHost | undefined; onExecutorsChanged: () => void }) {
  const openPlugins = pluginOpener(host)
  const state = useRuntimeView(api, onExecutorsChanged)
  const [active, setActive] = useState<string>(OVERVIEW_TAB_KEY)
  const [selectedCodex, setSelectedCodex] = useState(CODEX_FAMILY_ID)
  const [inventory, setInventory] = useState<Parameters<typeof tabsOf>[1]>(undefined)
  const [rechecking, setRechecking] = useState<ReadonlySet<string>>(new Set())
  const [checkError, setCheckError] = useState(false)
  useEffect(() => {
    let live = true
    void host?.inventory?.().then(entries => { if (live) setInventory(entries) }, () => undefined)
    return () => { live = false }
  }, [host, state.status])
  const view = state.status === 'ready' ? state.view : undefined
  const tabs = useMemo(() => tabsOf(view?.executors ?? [], inventory), [view?.executors, inventory])
  const counts = view === undefined ? undefined : runtimeCountsOf(view, tabs)
  const checkingAll = rechecking.has('all') || view?.probing === true
  const checkingExecutor = (id: string): boolean => rechecking.has('all') || rechecking.has(id)
  const recheck = (executorId?: string): void => {
    const key = executorId ?? 'all'
    setCheckError(false)
    setRechecking(current => new Set([...current, key]))
    void api.recheckRuntime(executorId).catch(() => { setCheckError(true) }).finally(() => {
      setRechecking(current => new Set([...current].filter(id => id !== key)))
      onExecutorsChanged()
    })
  }
  // F046 FR-004 / FR-005：挂载时取出「在终端登录」留下的焦点标记（取出即清除）——切到该执行器 tab、重新检查一次、显示降级或中断提示。
  const [loginNotice, setLoginNotice] = useState<{ readonly executorId: string; readonly notice: NonNullable<RuntimeFocusMark['notice']> } | undefined>()
  useEffect(() => {
    const mark = takeRuntimeFocus()
    if (mark === undefined) return
    const focus = runtimeFocusOf(mark.executorId)
    setActive(focus.tab)
    if (focus.tab === CODEX_FAMILY_ID) setSelectedCodex(focus.executorId)
    if (mark.notice !== undefined) setLoginNotice({ executorId: mark.executorId, notice: mark.notice })
    if (mark.recheck) recheck(mark.executorId)
  }, []) // 只在挂载时消费一次
  // F047 FR-007：agy 的登录命令按 Core 的 profile 数据根推导私有 HOME（读不到即不给命令）。
  const [profileDir, setProfileDir] = useState<string | undefined>()
  useEffect(() => {
    let live = true
    api.coreFacts().then(f => { if (live) setProfileDir(f.profileDir) }, () => undefined)
    return () => { live = false }
  }, [api])
  const openLogin = useMemo(() => loginOpenerOf(host, api), [host, api])
  const startLogin = useMemo(() => loginStarterOf(host, api, onExecutorsChanged), [host, api, onExecutorsChanged])
  const shown = tabs.find(t => t.key === active) ?? tabs[0]
  // F050：agy 各账号并在一个 tab——页面主体取缺省账号（没有就取该族第一个），账号小节列出全部。
  const codexSelected = shown?.key === CODEX_FAMILY_ID ? view?.executors.find(e => e.executorId === selectedCodex) : undefined
  const executor = codexSelected ?? view?.executors.find(e => e.executorId === shown?.key) ?? view?.executors.find(e => runtimeTabKeyOf(e.executorId) === shown?.key)
  const privateLogin = executor !== undefined && isPrivateCodexExecutor(executor.executorId)
  const prepareLoginTerminal = privateLogin && executor !== undefined ? async () => {
    const reply = await api.codexLogin?.({ kind: 'terminal', executorId: executor.executorId })
    if (reply?.kind !== 'terminal') throw new Error(reply?.kind === 'failed' ? reply.reason : 'Codex 登录服务不可用')
    return reply.command
  } : undefined
  const openRoom = (roomId: string, dispatchId?: string): void => { host?.openTarget?.({ roomId, ...(dispatchId === undefined ? {} : { dispatchId }) }) }
  const meta = view === undefined || counts === undefined ? undefined : machineMetaOf(view, counts.adapters)
  const rows = view === undefined ? [] : adapterRowsOf(view, tabs)
  const signals = new Map(rows.map(row => [row.key, row.status.kind]))
  const connected = rows.filter(row => row.status.kind === 'online').length
  const pending = rows.filter(row => row.status.kind === 'unknown').length
  const offline = rows.length - connected - pending
  const online = view?.machine.state === 'online'
  return (
    <div data-runtime-surface="" className="rt-surface">
      <style>{__ORKEST_RUNTIME_CSS__ + RUNTIME_CSS}</style>
      <aside data-machine-list="" className="sp-list">
        <div className="sp-head">
          <p>运行时<small data-runtime-machine-count="">{view === undefined ? '正在读取…' : online ? '1 台在线' : '0 台在线'}</small></p>
          <button type="button" data-later="add-machine" disabled aria-disabled="true" aria-label="添加执行机器" title={`添加机器 · ${LATER}`}><WorkbenchIcon name="plus" size={15} /></button>
        </div>
        <div className="sp-scroll">
          <div className="sp-item active" data-machine-pick="local" aria-current="true">
            <span className="signal" data-rt-dot={online ? 'online' : 'offline'} />
            <span><strong data-machine-hostname="">{view?.machine.hostname ?? '本机'}</strong><small>本机 · {counts === undefined ? '—' : `${connected}/${counts.adapters} 在线`}</small></span>
          </div>
        </div>
        <div className="sp-list-foot">
          <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" disabled title={LATER}><WorkbenchIcon name="server" />管理执行主机</button>
        </div>
      </aside>
      <section className="sp-main">
        {state.status === 'error' && <p data-runtime-state="error" className="rt-state error">读不到运行时信息：{state.message}</p>}
        {state.status === 'loading' && <p data-runtime-state="loading" className="rt-state">正在读取运行时信息…</p>}
        {view !== undefined && counts !== undefined && meta !== undefined && shown !== undefined && (
          <>
            <header data-runtime-head="" className="rt-head-bar">
              <div className="rt-head-title">
                <div className="rt-head-line"><h1>{view.machine.hostname}</h1><span className="dsh-tag" data-tone="neutral">本机</span></div>
                <p data-runtime-meta="" className="rt-head-meta">
                  在线 {connected} · 离线 {offline} · 待核验 {pending} · 成员进程 {meta.processes}{meta.recycled === undefined ? null : `（已回收 ${meta.recycled}）`} · 快照 {snapshotStoreTextOf(view.machine.snapshotStore)} · {resetAtTextOf(view.observedAt)} 检查
                </p>
              </div>
              <div className="rt-head-actions">
                <button type="button" className="dsh-btn dsh-btn--outline" title={LATER} disabled><WorkbenchIcon name="pause" />暂停派工</button>
                <button type="button" className="dsh-btn dsh-btn--outline" data-runtime-recheck="all" disabled={checkingAll} onClick={() => { recheck() }}>{checkingAll ? <span data-runtime-checking="">检查中…</span> : '重新检查'}</button>
                <button type="button" className="dsh-btn dsh-btn--primary" title="添加 CLI 尚未接入，请在插件面板安装" disabled><WorkbenchIcon name="plus" />添加 CLI</button>
              </div>
            </header>
            <div className="rt-tabs-bar">
              <div data-runtime-tabs="" className="rt-tabs" role="tablist" aria-label="适配器">
                {tabs.map(t => (
                  <button key={t.key} type="button" role="tab" className={t.key === shown.key ? 'active' : undefined} data-rt-tab={t.key} data-rt-tab-state={t.state} aria-selected={t.key === shown.key} onClick={() => { setActive(t.key) }}>
                    {t.kind !== 'overview' && <Dot kind={signals.get(t.key) ?? 'unknown'} />}{t.label}
                  </button>
                ))}
              </div>
            </div>
            {checkError && <p className="rt-state error" role="status">刷新失败，请重试。</p>}
            <div key={shown.key} data-runtime-body="" className="rt-body">
              {shown.kind === 'overview' && <RuntimeOverview view={view} rows={rows} tabs={tabs} coordinator={coordinator} onRecheck={recheck} checking={checkingExecutor} onOpenTab={(key, account) => {
                if (key === CODEX_FAMILY_ID && account !== undefined) setSelectedCodex(account)
                setActive(key)
              }} onOpenPluginSettings={() => { openPlugins(undefined) }} />}
              {shown.kind === 'overview' && (
                <details className="rt-detail" data-runtime-machine-diagnostics=""><summary>机器诊断</summary>
                  <p className="rt-meta">{meta.state} · <b data-runtime-count="adapters">{counts.adapters}</b> 个执行器</p>
                  <p data-machine-store="" className="rt-meta">{snapshotLineOf(view.machine.snapshotStore)}</p>
                  <p className="rt-meta">可用组合 <span data-runtime-count="combos">{counts.dispatchableCombos}</span> · 成员进程 {meta.processes} · 在飞 <span data-runtime-count="inflight">{counts.inflight}</span>{meta.recycled === undefined ? null : ` · 已回收 ${meta.recycled}`}</p>
                </details>
              )}
              {shown.kind === 'native' && <NativePage view={view} api={api} coordinator={coordinator} checking={checkingAll} onRecheck={() => { recheck() }} onOpenSettings={openSettings} onOpen={openRoom} />}
              {shown.kind === 'executor' && (() => {
                const off = shown.state === 'enabled' ? undefined : { tab: shown, onEnable: () => { openPlugins(executorBundleOf(shown.key)) } }
                if (executor === undefined) return off === undefined ? <p data-runtime-state="missing" className="rt-note">读不到这个执行器的运行时信息</p> : <OffAdapterPage off={off} />
                const accounts = shown.key === AGY_FAMILY_ID && off === undefined
                  ? <AgyAccounts view={view} checking={checkingExecutor} {...(loginNotice === undefined ? {} : { loginNotice })} recheckRuntime={({ executorId }) => { recheck(executorId) }} hostname={view.machine.hostname} {...(profileDir === undefined ? {} : { profileDir })} onOpenLoginTerminal={openLogin} onStartLogin={startLogin} />
                  : undefined
                const page = <AdapterPage key={executor.executorId} e={executor} api={api} coordinator={coordinator} checking={checkingExecutor(executor.executorId)} {...(off === undefined ? {} : { off })} onRecheck={() => { recheck(executor.executorId) }} onOpen={openRoom} onOpenPluginSettings={() => { openPlugins(executorBundleOf(executor.executorId)) }}
                  accounts={accounts} comboExecutors={accounts === undefined ? [executor] : view.executors.filter(e => runtimeTabKeyOf(e.executorId) === shown.key)}
                  hostname={view.machine.hostname} {...(profileDir === undefined ? {} : { profileDir })} onOpenLoginTerminal={openLogin} onStartLogin={privateLogin ? executorId => startPrivateCodexLogin(api, executorId, onExecutorsChanged) : startLogin} prepareLoginTerminal={prepareLoginTerminal} {...(loginNotice?.executorId === executor.executorId ? { loginNotice: loginNotice.notice } : {})} />
                return shown.key === CODEX_FAMILY_ID && off === undefined
                  ? <><CodexAccounts view={view} selected={executor.executorId} select={setSelectedCodex} />{page}</> : page
              })()}
            </div>
          </>
        )}
      </section>
    </div>
  )
}
