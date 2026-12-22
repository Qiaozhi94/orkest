/**
 * F055 T007（FR-001 / FR-002 / FR-005 / FR-006 / AC-001 / SC-002）：
 * 新运行时概览——在线默认展开、离线默认折叠标数、待核验组旁独立入口、宿主内建协调服务卡；
 * 严禁在概览渲染详细组合表（SC-002：90+ 组合下概览渲染 0 行详细组合）。
 */
import { useState } from 'react'
import { Button, DisclosureRow, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RuntimeView } from '@qiaozhi/orkest-core-service/types'

import type { RuntimeFamilyItem, RuntimeV2ViewModel } from './model.ts'
import { accountDisplayLabelOf } from './model.ts'
import { AccountQuota } from '../runtime/runtime-parts.tsx'

export interface RuntimeOverviewV2Props {
  readonly view: RuntimeView
  readonly vm: RuntimeV2ViewModel
  readonly checking: (familyId: string) => boolean
  readonly onOpenFamily: (familyId: string) => void
  readonly onRecheck: (familyId?: string) => void
  readonly onAddCli: () => void
  readonly onOpenPlugins: (pkg?: string) => void
  readonly onOpenSettings: () => void
  readonly onRecoverManifest: () => void
}

export function RuntimeOverviewV2({
  view, vm, checking, onOpenFamily, onRecheck, onAddCli, onOpenPlugins, onOpenSettings, onRecoverManifest,
}: RuntimeOverviewV2Props) {
  const [offlineOpen, setOfflineOpen] = useState(false)
  const [pendingOpen, setPendingOpen] = useState(false)

  if (vm.manifestStatus === 'corrupted') {
    return (
      <div data-runtime-overview="" data-rt-manifest="corrupted" className="rt2-banner rt2-banner--error" role="alert">
        <div>
          <strong>CLI 管理记录损坏或缺失</strong>
          <p className="rt2-meta">{vm.manifestError ?? '已冻结派工准入，请核对后恢复管理清单。'}</p>
        </div>
        <div className="rt2-actions">
          <Button variant="primary" size="sm" onClick={onRecoverManifest}>诊断并恢复清单</Button>
          <Button variant="outline" size="sm" onClick={() => { onRecheck() }}>重新检查</Button>
        </div>
      </div>
    )
  }

  if (vm.empty) {
    return (
      <div data-runtime-overview="" data-rt-empty="" className="rt2-banner">
        <div>
          <strong>尚未接入任何 CLI</strong>
          <p className="rt2-meta">添加本执行主机上已安装的 Codex、Claude Code、Antigravity、OpenCode 或 zcode 即可开始派工。</p>
        </div>
        <Button variant="primary" size="sm" data-rt-add-cli-empty="" onClick={onAddCli} disabled={vm.accessMode !== 'full'}>添加 CLI</Button>
      </div>
    )
  }

  return (
    <div data-runtime-overview="" className="rt2-section">
      {vm.pending.length > 0 && (
        <div data-rt-pending-banner="" className="rt2-banner rt2-banner--warn">
          <div>
            <strong>待核验 CLI（{vm.pending.length}）</strong>
            <p className="rt2-meta">以下 CLI 尚未返回确定结论，不计入离线且不占页签：{vm.pending.map(f => f.label).join('、')}</p>
          </div>
          <div className="rt2-actions">
            <Button variant="outline" size="sm" onClick={() => { setPendingOpen(v => !v) }}>{pendingOpen ? '收起' : '查看待核验'}</Button>
            <Button variant="outline" size="sm" onClick={() => { onRecheck() }}>重新检查</Button>
          </div>
        </div>
      )}

      {pendingOpen && vm.pending.length > 0 && (
        <section data-rt-pending-group="" className="rt2-section">
          <div className="rt2-grid">
            {vm.pending.map(f => (
              <FamilyCard key={f.familyId} family={f} checking={checking(f.familyId)} onOpen={() => { onOpenFamily(f.familyId) }} onRecheck={() => { onRecheck(f.familyId) }} onOpenPlugins={onOpenPlugins} />
            ))}
          </div>
        </section>
      )}

      <section data-rt-online-group="" className="rt2-section">
        <div className="rt2-section-head">
          <h2 className="rt2-section-title">在线 CLI（{vm.online.length}）</h2>
        </div>
        {vm.online.length === 0 ? (
          <p className="rt2-meta">当前无确认在线的 CLI，可展开下方离线组排查或重新检查。</p>
        ) : (
          <div className="rt2-grid">
            {vm.online.map(f => (
              <FamilyCard key={f.familyId} family={f} checking={checking(f.familyId)} onOpen={() => { onOpenFamily(f.familyId) }} onRecheck={() => { onRecheck(f.familyId) }} onOpenPlugins={onOpenPlugins} />
            ))}
          </div>
        )}
      </section>

      {vm.offline.length > 0 && (
        <section data-rt-offline-group="" data-expanded={String(offlineOpen)} className="rt2-section">
          <DisclosureRow
            icon={<StateDot state="error" />}
            title={`离线与停用 CLI（${vm.offline.length}）`}
            open={offlineOpen}
            expandable
            onToggle={() => { setOfflineOpen(v => !v) }}
          >
            <div className="rt2-grid" style={{ paddingTop: 10 }}>
              {vm.offline.map(f => (
                <FamilyCard key={f.familyId} family={f} checking={checking(f.familyId)} onOpen={() => { onOpenFamily(f.familyId) }} onRecheck={() => { onRecheck(f.familyId) }} onOpenPlugins={onOpenPlugins} />
              ))}
            </div>
          </DisclosureRow>
        </section>
      )}

      <section data-rt-host-coordinator="" className="rt2-card">
        <div className="rt2-card-head">
          <div className="rt2-card-name">
            <StateDot state={view.native.available ? 'done' : 'warning'} />
            <span>DeepSeek Harness 宿主协调服务</span>
            <Tag tone="neutral">宿主内建</Tag>
          </div>
          <Button variant="outline" size="sm" onClick={onOpenSettings}>宿主设置</Button>
        </div>
        <p className="rt2-meta">
          协调载体独立于成员执行器管理，不提供清除宿主凭据的移除操作；当前状态：{view.native.available ? '可用' : '未就绪'}
          {view.native.defaultRoute === undefined ? '' : ` · 默认载体 ${view.native.defaultRoute}`}
        </p>
      </section>
    </div>
  )
}

function FamilyCard({
  family, checking, onOpen, onRecheck, onOpenPlugins,
}: {
  readonly family: RuntimeFamilyItem
  readonly checking: boolean
  readonly onOpen: () => void
  readonly onRecheck: () => void
  readonly onOpenPlugins: (pkg?: string) => void
}) {
  const dotState = family.group === 'online' ? 'done' : family.group === 'pending' ? 'warning' : 'error'
  const activeAccounts = family.accounts.filter(a => !a.retired)
  return (
    <article data-runtime-family-card={family.familyId} data-family-group={family.group} className="rt2-card">
      <div className="rt2-card-head">
        <div className="rt2-card-name">
          <StateDot state={dotState} />
          <span>{family.label}</span>
          {family.isNative && <Tag tone="info">原生</Tag>}
          {family.lifecycleState === 'disabled' && <Tag tone="neutral">已停用</Tag>}
          {family.lifecycleState === 'draining' && <Tag tone="warning">退役等待</Tag>}
          {family.lifecycleState === 'cleaning_credentials' && <Tag tone="danger">清除凭据中</Tag>}
        </div>
        <div className="rt2-actions">
          <Button variant="ghost" size="sm" disabled={checking} onClick={onRecheck}>{checking ? '检查中…' : '重查'}</Button>
          {!family.pluginEnabled && !family.isNative && family.pluginPackage !== undefined
            ? <Button variant="outline" size="sm" onClick={() => { onOpenPlugins(family.pluginPackage) }}>去启用插件</Button>
            : <Button variant="outline" size="sm" data-open-family={family.familyId} onClick={onOpen}>{family.group === 'online' ? '管理' : '诊断与管理'}</Button>}
        </div>
      </div>
      {family.summaryReason !== undefined && <p className="rt2-meta">{family.summaryReason}</p>}
      {activeAccounts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {activeAccounts.map(acc => {
            const exec = family.executors.find(e => e.executorId === acc.executorId)
            return (
              <div key={acc.executorId} data-runtime-adapter-row={acc.executorId} data-runtime-account-overview={acc.executorId} className="rt2-row">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{accountDisplayLabelOf(acc, activeAccounts)}</span>
                    <Tag tone="quiet">{acc.deployment === 'local' ? '本地' : '云端'}</Tag>
                    {acc.email !== undefined && <span className="rt2-muted">{acc.email}</span>}
                    {acc.planLabel !== undefined && <Tag tone="neutral">{acc.planLabel}</Tag>}
                  </div>
                  {exec !== undefined && <AccountQuota executor={exec} inventory />}
                </div>
                <span className="rt2-muted">{acc.statusText}</span>
              </div>
            )
          })}
        </div>
      )}
    </article>
  )
}
