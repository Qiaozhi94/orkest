/**
 * F055 T007 / T008 / T009 / T010（AC-001..AC-008）：新运行时工作面主入口。
 *
 * - 保留既有 Orkest 左侧运行时机器列表栏（`.sp-list`）与主体壳；
 * - 右侧顶部单层下划线页签（固定「概览」+ 仅在线 CLI 家族页签），选中项离线时自动回落概览并聚焦诊断；
 * - 全页复用 dsh 0.2.2 `ui-primitives` 控件，零原生 `<select>`，消费 dsh 语义 token。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, StateDot, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RemovePreviewResult, RuntimeExecutorView, RuntimeManagementView } from '@qiaozhi/orkest-core-service/types'

import type { CoordinatorApi, CoreApi } from '../../data/api.ts'
import type { RuntimeManagementApi } from '../../data/runtime-api.ts'
import { openDshSettings } from '../../dsh-settings-opener.ts'
import { openPluginsOf } from '../../plugin-bundles.ts'
import type { WorkbenchHost } from '../../plugin-host.ts'
import { takeRuntimeFocus } from '../../runtime-focus.ts'
import type { RuntimeFocusMark } from '../../runtime-focus.ts'
import { LoginDialog, loginStarterOf } from '../runtime/login-dialog.tsx'
import { loginOpenerOf } from '../runtime/login-terminal.tsx'
import { loginCommandFor, machineMetaOf, resetAtTextOf, runtimeFocusOf, snapshotStoreTextOf } from '../runtime/runtime-model.ts'
import { useRuntimeView } from '../runtime/use-runtime-view.ts'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { RUNTIME_SHELL_CSS } from '../runtime/runtime-style.ts'
import { createMonotonicLoader } from './activity-model.ts'
import { FamilyDetailV2 } from './family-detail.tsx'
import { AccountRemoveModal, AccountRenameModal, AddCliModal, ManualReauthModal, RemoveFamilyModals } from './modals.tsx'
import { buildRuntimeV2ViewModel, drainingHeadlineOf } from './model.ts'
import type { InventoryLike, RuntimeAccountItem, RuntimeFamilyItem } from './model.ts'
import { RuntimeOverviewV2 } from './overview.tsx'
import { confirmManualAccountReauth, startManagedTerminalLogin } from './reauth-login.ts'
import type { ManualReauthPrompt } from './reauth-login.ts'
import { RUNTIME_V2_CSS } from './styles.ts'

declare const __ORKEST_RUNTIME_CSS__: string
const LATER = '后续版本开放'

export interface RuntimeV2SurfaceProps {
  readonly api: CoreApi
  readonly coordinator: CoordinatorApi | undefined
  readonly runtimeApi: RuntimeManagementApi | undefined
  readonly host: WorkbenchHost | undefined
  readonly onExecutorsChanged: () => void
}

export function RuntimeV2Surface({ api, coordinator, runtimeApi, host, onExecutorsChanged }: RuntimeV2SurfaceProps) {
  const state = useRuntimeView(api, onExecutorsChanged)
  const [activeTab, setActiveTab] = useState<string>('overview')
  const [offlineDetailId, setOfflineDetailId] = useState<string | undefined>()
  const [offlineAutoFallback, setOfflineAutoFallback] = useState(false)
  const [inventory, setInventory] = useState<readonly InventoryLike[] | undefined>()
  const [management, setManagement] = useState<RuntimeManagementView | undefined>()
  const [rechecking, setRechecking] = useState<ReadonlySet<string>>(new Set())
  const [addOpen, setAddOpen] = useState(false)
  const [editPathFamily, setEditPathFamily] = useState<RuntimeFamilyItem | undefined>()
  const [removeStep, setRemoveStep] = useState<'closed' | 'preview' | 'risk'>('closed')
  const [removeTargetId, setRemoveTargetId] = useState<string | undefined>()
  const [removePreview, setRemovePreview] = useState<RemovePreviewResult['preview'] | undefined>()
  const [accountToRemove, setAccountToRemove] = useState<RuntimeAccountItem | undefined>()
  const [accountToRename, setAccountToRename] = useState<RuntimeAccountItem | undefined>()
  const [toast, setToast] = useState<{ readonly id: number; readonly text: string } | undefined>()
  const [loginNotice, setLoginNotice] = useState<{ readonly executorId: string; readonly notice: NonNullable<RuntimeFocusMark['notice']> } | undefined>()

  const pushToast = useCallback((text: string): void => { setToast({ id: Date.now(), text }) }, [])
  const mgmtLoader = useRef(createMonotonicLoader<RuntimeManagementView>()).current

  const loadManagement = useCallback(async (): Promise<void> => {
    if (runtimeApi === undefined) return
    await mgmtLoader.run(
      async () => {
        const res = await runtimeApi.management().catch(() => undefined)
        return res !== undefined && !('code' in res) ? res : undefined
      },
      next => { setManagement(next) },
    )
  }, [runtimeApi, mgmtLoader])

  const view = state.status === 'ready' ? state.view : undefined
  useEffect(() => { void loadManagement() }, [loadManagement, state.status, view?.observedAt])
  useEffect(() => {
    let live = true
    void host?.inventory?.().then(entries => { if (live) setInventory(entries as readonly InventoryLike[]) }, () => undefined)
    return () => { live = false }
  }, [host, state.status])

  const vm = useMemo(() => (view === undefined ? undefined : buildRuntimeV2ViewModel({ view, ...(inventory === undefined ? {} : { inventory }), ...(management === undefined ? {} : { management }) })), [view, inventory, management])

  // AC-002：当选中中的在线页签变为离线时，自动移除页签、切回概览并打开对应诊断聚焦
  useEffect(() => {
    if (vm === undefined || activeTab === 'overview') return
    if (!vm.tabs.some(t => t.value === activeTab)) {
      setOfflineDetailId(activeTab)
      setOfflineAutoFallback(true)
      setActiveTab('overview')
      requestAnimationFrame(() => { document.getElementById('family-detail-root')?.focus() })
    }
  }, [vm, activeTab])

  const recheck = useCallback((executorId?: string): void => {
    const key = executorId ?? 'all'
    setRechecking(cur => new Set([...cur, key]))
    void api.recheckRuntime(executorId).catch(() => { pushToast('重新检查失败，请重试') }).finally(() => {
      setRechecking(cur => new Set([...cur].filter(x => x !== key)))
      void loadManagement()
      onExecutorsChanged()
    })
  }, [api, loadManagement, onExecutorsChanged, pushToast])

  useEffect(() => {
    const mark = takeRuntimeFocus()
    if (mark === undefined) return
    const focus = runtimeFocusOf(mark.executorId)
    setActiveTab(focus.tab)
    if (mark.notice !== undefined) setLoginNotice({ executorId: mark.executorId, notice: mark.notice })
    if (mark.recheck) recheck(mark.executorId)
  }, [recheck])

  const openSettings = useCallback((): void => { openDshSettings() }, [])
  const openPlugins = (pkg?: string): void => {
    if (!(pkg === undefined ? openPluginsOf(host, undefined) : host?.openPluginBundle?.(pkg) === true)) openSettings()
  }
  const startLogin = useMemo(() => loginStarterOf(host, api, onExecutorsChanged), [host, api, onExecutorsChanged])
  const openLoginTerminal = useMemo(() => loginOpenerOf(host, api), [host, api])
  const [profileDir, setProfileDir] = useState<string | undefined>()
  const [activeTerminalLogin, setActiveTerminalLogin] = useState<{ readonly acc: RuntimeAccountItem; readonly executor: RuntimeExecutorView; readonly command: string } | undefined>()
  const [manualReauthPrompt, setManualReauthPrompt] = useState<ManualReauthPrompt | undefined>()
  useEffect(() => {
    let live = true
    void api.coreFacts().then(f => { if (live) setProfileDir(f.profileDir) }, () => undefined)
    return () => { live = false }
  }, [api])
  const openRoom = (roomId: string, dispatchId?: string): void => { host?.openTarget?.({ roomId, ...(dispatchId === undefined ? {} : { dispatchId }) }) }

  const handleOpenFamily = (familyId: string): void => {
    const item = vm?.allFamilies.find(f => f.familyId === familyId)
    if (item === undefined) return
    if (item.group === 'online') { setActiveTab(familyId); setOfflineDetailId(undefined); setOfflineAutoFallback(false) }
    else { setActiveTab('overview'); setOfflineDetailId(familyId); setOfflineAutoFallback(false) }
  }

  const handleToggleFamily = async (familyId: string, enabled: boolean): Promise<void> => {
    if (runtimeApi === undefined) return
    const res = await runtimeApi.toggleCliFamily({ familyId, enabled })
    if ('message' in res && res.ok === false) { pushToast(res.message); return }
    if (!res.ok) { pushToast(res.reason ?? '操作失败'); return }
    pushToast(enabled ? `已启用 ${familyId}` : `已停用 ${familyId}（保留登录态）`)
    await loadManagement()
    onExecutorsChanged()
  }

  const handleStartRemove = async (familyId: string): Promise<void> => {
    if (runtimeApi === undefined) return
    const res = await runtimeApi.previewRemoveCli({ familyId })
    if ('message' in res && res.ok === false) { pushToast(res.message); return }
    if (!res.ok || res.preview === undefined) { pushToast(res.reason ?? '无法预览移除范围'); return }
    setRemoveTargetId(familyId)
    setRemovePreview(res.preview)
    setRemoveStep('preview')
  }

  const handleConfirmRemove = async (): Promise<void> => {
    if (runtimeApi === undefined || removeTargetId === undefined || removePreview === undefined) return
    const res = await runtimeApi.confirmRemoveCli({
      opId: `rm_${removeTargetId}_${Date.now()}`,
      familyId: removeTargetId,
      expectedRevision: removePreview.expectedRevision,
      previewDigest: removePreview.previewDigest,
    })
    setRemoveStep('closed')
    if ('message' in res && res.ok === false) { pushToast(res.message); return }
    if (res.family?.state === 'draining' && res.blockers !== undefined) {
      pushToast(drainingHeadlineOf(res.blockers).toast)
    } else if (!res.ok) {
      pushToast(res.reason ?? '凭据清除未完成，请按提示续办')
    } else {
      pushToast(`已移除 ${removeTargetId} 并确认退出登录`)
      setOfflineDetailId(undefined)
    }
    await loadManagement()
    onExecutorsChanged()
  }

  const selectedFamily = vm === undefined ? undefined : (activeTab !== 'overview' ? vm.online.find(f => f.familyId === activeTab) : (offlineDetailId === undefined ? undefined : vm.allFamilies.find(f => f.familyId === offlineDetailId)))
  const removeTargetFamily = vm?.allFamilies.find(f => f.familyId === removeTargetId)
  const meta = view === undefined || vm === undefined ? undefined : machineMetaOf(view, vm.allFamilies.length)
  const checkingAll = rechecking.has('all') || view?.probing === true
  const online = view?.machine.state === 'online'

  return (
    <div data-runtime-surface="" data-f055-runtime="" className="rt-surface rt2-surface">
      <style>{__ORKEST_RUNTIME_CSS__ + RUNTIME_SHELL_CSS + RUNTIME_V2_CSS}</style>
      <aside data-machine-list="" className="sp-list">
        <div className="sp-head">
          <p>运行时<small data-runtime-machine-count="">{view === undefined ? '正在读取…' : online ? '1 台在线' : '0 台在线'}</small></p>
          <button type="button" data-later="add-machine" disabled aria-disabled="true" aria-label="添加执行机器" title={`添加机器 · ${LATER}`}><WorkbenchIcon name="plus" size={15} /></button>
        </div>
        <div className="sp-scroll">
          <div className="sp-item active" data-machine-pick="local" aria-current="true">
            <StateDot state={online ? 'done' : 'error'} />
            <span><strong data-machine-hostname="">{view?.machine.hostname ?? '本机'}</strong><small>本机 · {vm === undefined ? '—' : `${vm.online.length}/${vm.allFamilies.length} 在线`}</small></span>
          </div>
        </div>
        <div className="sp-list-foot">
          <Button variant="outline" size="sm" disabled title={LATER}><WorkbenchIcon name="server" />管理执行主机</Button>
        </div>
      </aside>

      <section className="rt2-main">
        {state.status === 'error' && <div data-runtime-state="error" className="rt2-stage"><div className="rt2-banner rt2-banner--error">读不到运行时信息：{state.message}</div></div>}
        {state.status === 'loading' && <div data-runtime-state="loading" className="rt2-stage"><p className="rt2-meta">正在读取运行时信息…</p></div>}
        {view !== undefined && vm !== undefined && meta !== undefined && (
          <>
            <header data-runtime-head="" className="rt2-head">
              <div className="rt2-head-title">
                <div className="rt2-head-line"><h1>{view.machine.hostname}</h1><Tag tone="neutral">本机</Tag></div>
                <p data-runtime-meta="" className="rt2-meta">
                  在线 {vm.online.length} · 离线 {vm.offline.length} · 待核验 {vm.pending.length} · 成员进程 {meta.processes}{meta.recycled === undefined ? null : `（已回收 ${meta.recycled}）`} · 快照 {snapshotStoreTextOf(view.machine.snapshotStore)} · {resetAtTextOf(view.observedAt)} 检查
                </p>
              </div>
              <div className="rt2-actions">
                <Button variant="outline" size="sm" disabled title={LATER}>暂停派工</Button>
                <Button variant="outline" size="sm" data-runtime-recheck="all" disabled={checkingAll} onClick={() => { recheck() }}>{checkingAll ? '检查中…' : '重新检查'}</Button>
                <Button variant="primary" size="sm" data-rt-add-cli="" disabled={vm.accessMode !== 'full' || vm.manifestStatus === 'corrupted'} onClick={() => { setAddOpen(true) }}>添加 CLI</Button>
              </div>
            </header>

            <div className="rt2-tabs-wrap">
              <div data-runtime-tabs="" className="rt2-tabs" role="tablist" aria-label="运行时视图">
                {vm.tabs.map(t => (
                  <button
                    key={t.value}
                    type="button"
                    role="tab"
                    className="rt2-tab"
                    data-rt-tab={t.value}
                    aria-selected={activeTab === t.value}
                    onClick={() => { setActiveTab(t.value); setOfflineDetailId(undefined); setOfflineAutoFallback(false) }}
                  >
                    {t.familyId !== undefined && <StateDot state="done" />}
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div data-runtime-body="" className="rt2-stage">
              {selectedFamily === undefined ? (
                <RuntimeOverviewV2
                  view={view} vm={vm} checking={id => rechecking.has('all') || rechecking.has(id)}
                  onOpenFamily={handleOpenFamily} onRecheck={recheck} onAddCli={() => { setAddOpen(true) }}
                  onOpenPlugins={openPlugins} onOpenSettings={openSettings}
                  onRecoverManifest={() => { void runtimeApi?.recoverManifest().then(() => loadManagement()) }}
                />
              ) : (
                <FamilyDetailV2
                  view={view} api={api} family={selectedFamily} isOfflineFocus={offlineAutoFallback}
                  checking={rechecking.has('all') || rechecking.has(selectedFamily.familyId)}
                  coordinator={coordinator} runtimeApi={runtimeApi} rules={vm.modelRecommendRules}
                  {...(profileDir === undefined ? {} : { profileDir })}
                  onBackOverview={() => { setOfflineDetailId(undefined); setOfflineAutoFallback(false); setActiveTab('overview') }}
                  onRecheck={recheck}
                  onToggleFamily={enabled => { void handleToggleFamily(selectedFamily.familyId, enabled) }}
                  onOpenEditPath={() => { setEditPathFamily(selectedFamily); setAddOpen(true) }}
                  onOpenRemoveFamily={() => { void handleStartRemove(selectedFamily.familyId) }}
                  onCancelRemove={() => { void runtimeApi?.cancelRemoveCli({ familyId: selectedFamily.familyId }).then(() => { pushToast('已取消移除并恢复原状态'); void loadManagement() }) }}
                  onRetryRemove={() => { void runtimeApi?.retryRemoveCli({ familyId: selectedFamily.familyId }).then(() => { pushToast('已重新核验凭据清除进度'); void loadManagement() }) }}
                  onLoginAccount={acc => {
                    const executor = view?.executors.find(e => e.executorId === acc.executorId)
                    const cmd = loginCommandFor(acc.executorId, executor?.cliPath, profileDir)
                    if (cmd === undefined || startLogin === undefined) return
                    if (executor !== undefined) { setActiveTerminalLogin({ acc, executor, command: cmd }); return }
                    void startManagedTerminalLogin({
                      account: acc, command: cmd, runtimeApi, startLogin,
                      onVerified: () => { onExecutorsChanged(); void loadManagement() },
                      onError: pushToast,
                      onManualConfirmAvailable: setManualReauthPrompt,
                    }).catch(() => { pushToast('启动登录终端失败') })
                  }}
                  onOpenLoginTerminal={openLoginTerminal}
                  onStartLogin={startLogin}
                  {...(loginNotice === undefined ? {} : { loginNotice })}
                  onRenameAccount={acc => { setAccountToRename(acc) }}
                  onRemoveAccount={acc => { setAccountToRemove(acc) }}
                  onRestoreAccount={acc => { void runtimeApi?.restoreAccount({ familyId: acc.familyId, accountId: acc.accountId }).then(() => { pushToast(`已按原 ID 恢复 ${acc.profileName}`); void loadManagement() }) }}
                  onStopDispatch={id => { void api.stop(id).then(() => { pushToast('已发送停止请求'); void loadManagement() }) }}
                  onOpenRoom={openRoom} onOpenPlugins={openPlugins} onOpenSettings={openSettings} onExecutorsChanged={onExecutorsChanged}
                  onToast={pushToast} onError={pushToast} onRefreshManagement={() => { void loadManagement() }}
                />
              )}
            </div>
          </>
        )}
      </section>

      <AddCliModal open={addOpen} runtimeId={view?.machine.kind ?? 'local'} runtimeApi={runtimeApi} {...(editPathFamily === undefined ? {} : { editFamily: editPathFamily })} onClose={() => { setAddOpen(false); setEditPathFamily(undefined) }} onDone={msg => { pushToast(msg); void loadManagement(); onExecutorsChanged() }} onError={pushToast} />
      <RemoveFamilyModals family={removeTargetFamily} preview={removePreview} step={removeStep} onCancel={() => { setRemoveStep('closed') }} onProceedRisk={() => { setRemoveStep('risk') }} onConfirmRisk={() => { void handleConfirmRemove() }} />
      <AccountRemoveModal account={accountToRemove} onCancel={() => { setAccountToRemove(undefined) }} onConfirm={acc => { setAccountToRemove(undefined); void runtimeApi?.removeAccount({ familyId: acc.familyId, accountId: acc.accountId, waitProcessExit: true }).then(() => { pushToast(`已发起移除账号 ${acc.profileName}（${acc.executorId}）`); void loadManagement() }) }} />
      <AccountRenameModal account={accountToRename} onCancel={() => { setAccountToRename(undefined) }} onConfirm={(acc, nextName) => { setAccountToRename(undefined); void runtimeApi?.renameAccount({ familyId: acc.familyId, accountId: acc.accountId, profileName: nextName }).then(() => { pushToast(`已重命名为 ${nextName}`); void loadManagement() }) }} />
      {activeTerminalLogin !== undefined && view !== undefined && (
        <LoginDialog
          e={activeTerminalLogin.executor} hostname={view.machine.hostname} command={activeTerminalLogin.command}
          start={(_executorId, command) => startManagedTerminalLogin({
            account: activeTerminalLogin.acc, command, runtimeApi, startLogin,
            onVerified: () => { onExecutorsChanged(); void loadManagement(); pushToast(`已完成 ${activeTerminalLogin.acc.profileName} 重新授权`) },
            onError: pushToast, onManualConfirmAvailable: setManualReauthPrompt,
          })}
          onClose={() => { setActiveTerminalLogin(undefined) }}
          onUseTerminal={() => { const cur = activeTerminalLogin; setActiveTerminalLogin(undefined); void openLoginTerminal?.(cur.executor.executorId, cur.command) }}
        />
      )}
      <ManualReauthModal
        prompt={manualReauthPrompt} onCancel={() => { setManualReauthPrompt(undefined) }}
        onConfirm={p => {
          setManualReauthPrompt(undefined)
          if (runtimeApi === undefined) return
          void confirmManualAccountReauth({ account: p.account, reauthSessionId: p.reauthSessionId, runtimeApi }).then(r => {
            pushToast(r.ok ? `已确认 ${p.account.profileName} 登录态并恢复派工` : (r.error ?? '人工续办失败'))
            onExecutorsChanged(); void loadManagement()
          })
        }}
      />
      {toast !== undefined && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(undefined) }} />}
    </div>
  )
}
