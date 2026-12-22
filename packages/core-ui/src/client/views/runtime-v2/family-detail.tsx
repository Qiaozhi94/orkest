/**
 * F055 T007 / T008 / T009（FR-002 / FR-004 / FR-005 / FR-006 / F055-DOC-020）：
 * 单层 CLI 详情视图——无二层主导航 Tab，严格按四板块自上而下排列：
 * ① 账号与额度（含退役等待清单与清理进度）
 * ② 运行与进程（合并运行中执行与成员进程 + 状态筛选）
 * ③ 推荐档次（默认折叠，见 TierSectionV2）
 * ④ 配置、能力位、工具与 Skill（默认折叠，离线自动展开，Skill 只读 + 置灰入口）
 */
import { useMemo, useState } from 'react'
import { Button, Menu, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ModelRecommendRuleView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import { isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { CoordinatorApi, CoreApi } from '../../data/api.ts'
import type { RuntimeManagementApi } from '../../data/runtime-api.ts'
import type { RuntimeFocusMark } from '../../runtime-focus.ts'
import { AgyAccounts } from '../runtime/agy-accounts.tsx'
import { CodexAccounts } from '../runtime/codex-accounts.tsx'
import type { LoginStarter } from '../runtime/login-dialog.tsx'
import { LoginTerminalLine, usesTerminalLogin } from '../runtime/login-terminal.tsx'
import type { LoginOpener } from '../runtime/login-terminal.tsx'
import { nativePageOf } from '../runtime/native-member-model.ts'
import { startPrivateCodexLogin } from '../runtime/private-codex-login.ts'
import { AccountQuota } from '../runtime/runtime-parts.tsx'
import { FamilyActivitySectionV2 } from './activity-section.tsx'
import { DetailDiagnosticsV2 } from './detail-diagnostics.tsx'
import { accountDisplayLabelOf, drainingHeadlineOf } from './model.ts'
import type { RuntimeAccountItem, RuntimeFamilyItem } from './model.ts'
import { reauthErrorMessageOf } from './reauth-login.ts'
import { TierSectionV2 } from './tier-section.tsx'

export interface FamilyDetailV2Props {
  readonly view: RuntimeView
  readonly api: CoreApi
  readonly family: RuntimeFamilyItem
  readonly isOfflineFocus?: boolean
  readonly checking: boolean
  readonly coordinator: CoordinatorApi | undefined
  readonly runtimeApi: RuntimeManagementApi | undefined
  readonly rules: readonly ModelRecommendRuleView[]
  readonly profileDir?: string
  readonly onBackOverview?: () => void
  readonly onRecheck: (executorId?: string) => void
  readonly onToggleFamily: (enabled: boolean) => void
  readonly onOpenEditPath: () => void
  readonly onOpenRemoveFamily: () => void
  readonly onCancelRemove: () => void
  readonly onRetryRemove: () => void
  readonly onLoginAccount: (account: RuntimeAccountItem) => void
  readonly onOpenLoginTerminal?: LoginOpener
  readonly onStartLogin?: LoginStarter
  readonly loginNotice?: { readonly executorId: string; readonly notice: NonNullable<RuntimeFocusMark['notice']> }
  readonly onRenameAccount: (account: RuntimeAccountItem) => void
  readonly onRemoveAccount: (account: RuntimeAccountItem) => void
  readonly onRestoreAccount: (account: RuntimeAccountItem) => void
  readonly onStopDispatch: (dispatchId: string) => void
  readonly onOpenRoom: (roomId: string, dispatchId?: string) => void
  readonly onOpenPlugins: (pkg?: string) => void
  readonly onOpenSettings: () => void
  readonly onExecutorsChanged: () => void
  readonly onToast: (msg: string) => void
  readonly onError: (msg: string) => void
  readonly onRefreshManagement: () => void
}

export function FamilyDetailV2({
  view, api, family, isOfflineFocus, checking, coordinator, runtimeApi, rules, profileDir,
  onBackOverview, onRecheck, onToggleFamily, onOpenEditPath, onOpenRemoveFamily, onCancelRemove, onRetryRemove,
  onLoginAccount, onOpenLoginTerminal, onStartLogin, loginNotice, onRenameAccount, onRemoveAccount, onRestoreAccount, onStopDispatch, onOpenRoom, onOpenPlugins, onOpenSettings, onExecutorsChanged,
  onToast, onError, onRefreshManagement,
}: FamilyDetailV2Props) {
  const [moreOpen, setMoreOpen] = useState(false)
  const [accountMenuId, setAccountMenuId] = useState<string | undefined>()
  const [privateLoginId, setPrivateLoginId] = useState<string | undefined>()
  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => family.executors[0]?.executorId ?? family.familyId)
  const activeExecutorId = family.familyId === 'codex' && family.executors.some(e => e.executorId === selectedAccountId) ? selectedAccountId : family.familyId

  const nativeState = family.isNative ? nativePageOf(view).state : undefined
  const activeAccounts = useMemo(() => family.accounts.filter(a => !a.retired), [family.accounts])
  const retiredAccounts = useMemo(() => family.accounts.filter(a => a.retired), [family.accounts])
  const drainingHead = family.blockers.length > 0 ? drainingHeadlineOf(family.blockers) : undefined

  const loginAccount = (account: RuntimeAccountItem): void => {
    if (!isPrivateCodexExecutor(account.executorId)) return onLoginAccount(account)
    if (!family.executors.some(e => e.executorId === account.executorId)) return onError('该 Codex 账号的执行器不可用，请刷新后重试')
    setPrivateLoginId(account.executorId)
  }

  const startPrivateLogin: LoginStarter = id => startPrivateCodexLogin(api, id, () => {
    onExecutorsChanged()
    const account = activeAccounts.find(a => a.executorId === id)
    if (!account?.requiresReauth || runtimeApi === undefined) return onRefreshManagement()
    void runtimeApi.verifyAccountReauth({
      familyId: account.familyId, accountId: account.accountId,
      ...(account.reauthGeneration === undefined ? {} : { generation: account.reauthGeneration }),
    }).then(res => {
      const message = reauthErrorMessageOf(res)
      if (message !== undefined) onError(message)
    }, () => onError('登录已完成，重新授权核验失败，请重试')).finally(onRefreshManagement)
  })

  const headerMenuItems: MenuEntry[] = []
  if (!family.isNative && family.actions.edit_path.allowed) headerMenuItems.push({ id: 'edit_path', label: '修改可执行文件路径' })
  if (family.actions.toggle_family.allowed) {
    headerMenuItems.push({ id: 'toggle', label: family.lifecycleState === 'disabled' ? '启用此 CLI' : '停用此 CLI（保留登录态）' })
  }
  if (!family.isNative && family.actions.remove_family.allowed) {
    if (headerMenuItems.length > 0) headerMenuItems.push({ type: 'separator', id: 'sep-remove' })
    headerMenuItems.push({ id: 'remove', label: '移除 CLI 并退出登录…', danger: true })
  }

  return (
    <div id="family-detail-root" tabIndex={-1} data-adapter-page={activeExecutorId} data-family-detail={family.familyId} {...(nativeState === undefined ? {} : { 'data-native-state': nativeState })} className="rt2-section">
      {isOfflineFocus && (
        <div data-rt-offline-focus-banner="" className="rt2-banner rt2-banner--warn" role="status">
          <div>
            <strong>{family.label} 当前不在线，已自动切回概览诊断视图</strong>
            {family.summaryReason !== undefined && <p className="rt2-meta">{family.summaryReason}</p>}
          </div>
          {onBackOverview !== undefined && <Button variant="outline" size="sm" onClick={onBackOverview}>返回概览</Button>}
        </div>
      )}

      <div className="rt2-card">
        <div className="rt2-card-head">
          <div className="rt2-card-name">
            <StateDot state={family.group === 'online' ? 'done' : family.group === 'pending' ? 'warning' : 'error'} />
            <span>{family.label}</span>
            {family.isNative && <Tag tone="info">原生执行器</Tag>}
            {family.lifecycleState === 'disabled' && <Tag tone="neutral">已停用</Tag>}
            {family.lifecycleState === 'draining' && <Tag tone="warning">退役等待</Tag>}
            {family.lifecycleState === 'cleaning_credentials' && <Tag tone="danger">清除凭据中</Tag>}
          </div>
          <div className="rt2-actions">
            {onBackOverview !== undefined && family.group !== 'online' && <Button variant="ghost" size="sm" onClick={onBackOverview}>← 概览</Button>}
            <Button variant="outline" size="sm" data-runtime-recheck={activeExecutorId} disabled={checking} onClick={() => { onRecheck(activeExecutorId) }}>{checking ? '检查中…' : '重新检查'}</Button>
            {family.isNative && <Button variant="outline" size="sm" onClick={onOpenSettings}>宿主设置</Button>}
            {headerMenuItems.length > 0 && (
              <Menu
                open={moreOpen}
                anchor={<Button variant="outline" size="sm" data-rt-family-more={family.familyId} aria-label="更多管理操作" onClick={() => { setMoreOpen(v => !v) }}>⋯</Button>}
                align="end"
                onClose={() => { setMoreOpen(false) }}
                items={headerMenuItems}
                onSelect={id => {
                  setMoreOpen(false)
                  if (id === 'edit_path') onOpenEditPath()
                  else if (id === 'toggle') onToggleFamily(family.lifecycleState === 'disabled')
                  else if (id === 'remove') onOpenRemoveFamily()
                }}
              />
            )}
          </div>
        </div>
        {family.summaryReason !== undefined && <p className="rt2-meta">{family.summaryReason}</p>}
      </div>

      {/* 退役等待 / 凭据清除进度横幅（含 F055-DOC-020 标题逻辑） */}
      {family.lifecycleState === 'draining' && drainingHead !== undefined && (
        <div data-rt-draining-banner="" className="rt2-banner rt2-banner--warn">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
            <strong data-rt-draining-title="">{drainingHead.title}</strong>
            {family.blockers.map(b => (
              <div key={b.id} className="rt2-row">
                <span style={{ fontSize: 13 }}>{b.title ?? b.waitReason ?? b.kind} · {b.executorId}（{b.accountId}）</span>
                <div className="rt2-actions">
                  {b.roomId !== undefined && <Button variant="ghost" size="sm" onClick={() => { onOpenRoom(b.roomId!, b.dispatchId) }}>定位会话</Button>}
                  {b.stoppable && b.dispatchId !== undefined && family.actions.stop_execution.allowed && (
                    <Button variant="outline" size="sm" onClick={() => { onStopDispatch(b.dispatchId!) }}>停止</Button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <div className="rt2-actions">
            <Button variant="ghost" size="sm" onClick={onRefreshManagement}>刷新进度</Button>
            {family.actions.cancel_remove.allowed && <Button variant="outline" size="sm" onClick={onCancelRemove}>取消移除并恢复</Button>}
          </div>
        </div>
      )}

      {family.lifecycleState === 'cleaning_credentials' && (
        <div data-rt-cleaning-banner="" className="rt2-banner rt2-banner--error">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
            <strong>凭据清除待续办（清除完成前禁止变更或重新登录）</strong>
            {family.cleanupResults.map(r => (
              <div key={r.accountId} className="rt2-row">
                <span style={{ fontSize: 13 }}>{r.profileName}（{r.accountId}）：{r.outcome} — {r.reason}</span>
              </div>
            ))}
          </div>
          <div className="rt2-actions">
            {family.actions.remove_family.allowed && <Button variant="outline" size="sm" data-rt-repreview-remove="" onClick={onOpenRemoveFamily}>重新预览并确认</Button>}
            {family.actions.retry_remove.allowed && <Button variant="primary" size="sm" onClick={onRetryRemove}>重试清除 / 复查</Button>}
          </div>
        </div>
      )}

      {/* ① 账号与额度 */}
      <section data-rt-accounts-section={family.familyId} className="rt2-card">
        <div className="rt2-section-head">
          <h3 className="rt2-section-title">账号与额度</h3>
        </div>
        {activeAccounts.length === 0 ? (
          <p className="rt2-meta">暂无活动账号记录。</p>
        ) : activeAccounts.map(acc => {
          const needsLogin = !family.isNative && (acc.requiresReauth || !acc.signedIn)
          const accItems: MenuEntry[] = [{ id: 'recheck', label: '重新检查此账号' }]
          if (family.actions.manage_accounts.allowed) accItems.push({ id: 'rename', label: '重命名 Profile…' })
          if (family.actions.login_account.allowed && !family.isNative) accItems.push({ id: 'login', label: acc.requiresReauth ? '重新登录' : '登录 / 切换账号' })
          if (family.actions.manage_accounts.allowed && !family.isNative) {
            accItems.push({ type: 'separator', id: `sep-${acc.executorId}` })
            accItems.push({ id: 'remove', label: '移除此账号…', danger: true })
          }
          return (
            <div key={acc.executorId} data-rt-account-row={acc.executorId} className="rt2-row">
              <div className="rt2-acc-cols">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <strong style={{ fontSize: 13 }}>{accountDisplayLabelOf(acc, activeAccounts)}</strong>
                    <Tag tone="quiet">{acc.deployment === 'local' ? '本地' : '云端'}</Tag>
                  </div>
                  <div className="rt2-muted">{acc.email ?? acc.endpointUrl ?? acc.executorId}</div>
                </div>
                <span className="rt2-acc-status">
                  <StateDot state={acc.online && acc.signedIn && !acc.requiresReauth ? 'done' : acc.unknown ? 'warning' : 'error'} />
                  <span>{acc.statusText}</span>
                </span>
                <div>
                  <div className="rt2-muted">{acc.planLabel ?? '— · 未上报订阅计划'}</div>
                  {(() => { const exec = family.executors.find(e => e.executorId === acc.executorId); return exec === undefined ? null : <AccountQuota executor={exec} inventory /> })()}
                </div>
                <div className="rt2-actions">
                  {needsLogin && family.actions.login_account.allowed && (
                    <Button variant="primary" size="sm" onClick={() => { loginAccount(acc) }}>{acc.requiresReauth ? '重新登录' : '登录'}</Button>
                  )}
                  <Menu
                    open={accountMenuId === acc.executorId}
                    anchor={
                      <Button
                        variant="ghost"
                        size="sm"
                        data-rt-account-more={acc.executorId}
                        aria-label={`${acc.profileName} 更多操作`}
                        onClick={() => { setAccountMenuId(cur => cur === acc.executorId ? undefined : acc.executorId) }}
                      >⋯</Button>
                    }
                    align="end"
                    onClose={() => { setAccountMenuId(undefined) }}
                    items={accItems}
                    onSelect={id => {
                      setAccountMenuId(undefined)
                      if (id === 'recheck') onRecheck(acc.executorId)
                      else if (id === 'rename') onRenameAccount(acc)
                      else if (id === 'login') loginAccount(acc)
                      else if (id === 'remove') onRemoveAccount(acc)
                    }}
                  />
                </div>
              </div>
            </div>
          )
        })}

        {family.familyId === 'codex' && family.actions.manage_accounts.allowed && <CodexAccounts view={view} selected={selectedAccountId} select={setSelectedAccountId} />}
        {family.familyId === 'agy' && family.actions.manage_accounts.allowed && (
          <AgyAccounts
            view={view}
            checking={() => checking}
            recheckRuntime={({ executorId }) => { onRecheck(executorId) }}
            hostname={view.machine.hostname}
            {...(profileDir === undefined ? {} : { profileDir })}
            onOpenLoginTerminal={family.actions.login_account.allowed ? onOpenLoginTerminal : undefined}
            onStartLogin={family.actions.login_account.allowed ? onStartLogin : undefined}
          />
        )}
        {(family.familyId === 'codex' || family.familyId === 'agy') && !family.actions.manage_accounts.allowed && family.actions.manage_accounts.reason !== undefined && (
          <p className="rt2-meta" data-rt-accounts-locked="">{family.actions.manage_accounts.reason}</p>
        )}
        {family.executors.filter(e => (usesTerminalLogin(e.executorId) || isPrivateCodexExecutor(e.executorId)) && family.actions.login_account.allowed).map(e => {
          const isPriv = isPrivateCodexExecutor(e.executorId)
          const prepareTerminal = isPriv ? async () => {
            const reply = await api.codexLogin?.({ kind: 'terminal', executorId: e.executorId })
            if (reply?.kind !== 'terminal') throw new Error(reply?.kind === 'failed' ? reply.reason : 'Codex 登录服务不可用')
            return reply.command
          } : undefined
          return (
            <LoginTerminalLine
              key={`login-${e.executorId}`}
              e={e}
              hostname={view.machine.hostname}
              {...(profileDir === undefined ? {} : { profileDir })}
              {...(prepareTerminal === undefined ? {} : { prepareTerminal })}
              {...(loginNotice?.executorId === e.executorId ? { notice: loginNotice.notice } : {})}
              onOpen={onOpenLoginTerminal}
              onStart={isPriv ? startPrivateLogin : onStartLogin}
              {...(isPriv ? { dialogControl: {
                open: privateLoginId === e.executorId,
                onChange: (open: boolean) => setPrivateLoginId(open ? e.executorId : undefined),
              } } : {})}
            />
          )
        })}
        {retiredAccounts.length > 0 && (
          <div style={{ paddingTop: 8, borderTop: '1px solid var(--dsw-alias-border-l1)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="rt2-muted">已移除登记（保留私有目录与历史，可按原 ID 恢复）</span>
            {retiredAccounts.map(acc => (
              <div key={acc.executorId} className="rt2-row">
                <span style={{ fontSize: 13 }}>{acc.profileName}（{acc.executorId}）· {acc.exiting ? '等待进程退出' : '已移除'}</span>
                <Button variant="outline" size="sm" disabled={acc.exiting || !family.actions.manage_accounts.allowed} onClick={() => { onRestoreAccount(acc) }}>按原 ID 恢复</Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ② 运行与进程（按稳定身份合并在途执行与成员进程 + 状态筛选） */}
      <FamilyActivitySectionV2 family={family} api={api} onOpenRoom={onOpenRoom} onStopDispatch={onStopDispatch} />

      {/* ③ 推荐档次（默认折叠） */}
      <TierSectionV2
        view={view} family={family} coordinator={coordinator} runtimeApi={runtimeApi} rules={rules}
        onSaved={onToast} onError={onError} onRefreshManagement={onRefreshManagement}
      />

      {/* ④ 配置、能力位、工具与 Skill（默认折叠、离线自动展开） */}
      <DetailDiagnosticsV2
        view={view} family={family} activeExecutorId={activeExecutorId} checking={checking}
        onRecheck={onRecheck} onOpenPlugins={onOpenPlugins} onOpenSettings={onOpenSettings}
      />
    </div>
  )
}
