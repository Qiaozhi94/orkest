/**
 * F014 T021 / T022（spec FR-004 / FR-010 / FR-011 / FR-012 / FR-015）：CLI 类 adapter 页。只读：运行中清单只能打开 Room，配置只能跳去插件面板（F013 起直达该执行器的包）。
 * BUG-20261109003：照基线 VS-28——整页在一张 `.rt-card` 里；卡片标题行是执行器名与「重新检查」（wireframes D2）；状态行「● 在线 · 今天 HH:MM · 版本」；
 * 登录态旁是「终端登录命令」按钮；组合表四列；能力位表三列；生效配置「CLI 路径 … [去配置 →]」一行；成员进程、工具表照 VS-57 / VS-58。
 * 停用 / 不可用 / 启动失败的执行器保留整张卡（基线 `?executor=disabled`），状态行写原因并给「去启用 →」。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/adapter-page
 */
import { useState } from 'react'
import type { ReactNode } from 'react'

import type { RuntimeExecutorView, RuntimeTab } from '@qiaozhi/orkest-core-service/types'

import type { CoordinatorApi, CoreApi } from '../../data/api.ts'
import { modeLabelOf } from '../../dispatch-model.ts'
import { CapabilityTable } from './capability-table.tsx'
import { ComboTable } from './combo-table.tsx'
import { SessionNoteRow } from '../session-note.tsx'
import { authTextOf, clockOf, comboRowsOfExecutor, loginCommandOf, memberRowsOf, observedAtTextOf, observedNotesOf, offStatusOf, recycleFactOf, resetAtTextOf, statusOf, toolFactsOf, toolSectionOf } from './runtime-model.ts'
import type { ComboRow, MemberRow, StatusLine } from './runtime-model.ts'
import { AccountQuota, Heading, Line, Status, Table } from './runtime-parts.tsx'
import { LoginTerminalLine, usesTerminalLogin } from './login-terminal.tsx'
import type { LoginOpener } from './login-terminal.tsx'
import type { LoginStarter } from './login-dialog.tsx'
import type { DegradeNotice } from '../../runtime-focus.ts'

/** 停用 / 不可用 / 启动失败：状态行写原因并给「去启用 →」（基线 `?executor=disabled`）。 */
export interface AdapterOff { readonly tab: RuntimeTab; readonly onEnable: () => void }

export function Inflight({ e, onOpen }: { e: RuntimeExecutorView; onOpen: (roomId: string, dispatchId: string) => void }) {
  if (e.inflight.length === 0) return <p data-runtime-empty="inflight" className="rt-note">当前没有运行中的执行</p>
  return (
    <Table head={['任务 / 会话', '成员', '行为', '开始', '状态']} data-runtime-table="inflight">
      {e.inflight.map(r => (
        <tr key={r.executionId} data-runtime-inflight-row={r.dispatchId} data-clickable="" onClick={() => { onOpen(r.roomId, r.dispatchId) }}>
          <td><a href="#" className="rt-link" onClick={ev => { ev.preventDefault() }}>{r.title || '未命名'}</a></td>
          <td>{r.comboLabel}</td>
          <td>{r.mode === undefined ? '—' : modeLabelOf(r.mode)}</td>
          <td>{clockOf(r.startedAt)}</td>
          <td>{r.observedState}</td>
        </tr>
      ))}
    </Table>
  )
}

export function Members({ e, api }: { e: RuntimeExecutorView; api: CoreApi }) {
  const rows = memberRowsOf(e.memberProcesses)
  const recycle = recycleFactOf(e)
  return (
    <>
      <Heading note={recycle.kind === 'recycles' && (e.idleRecycleMinutes ?? 0) > 0 ? `空闲 ${String(e.idleRecycleMinutes)} 分钟后回收进程，再派时续接原会话` : undefined}>成员进程</Heading>
      {recycle.kind === 'no_resume' && <p data-process-no-resume="" className="rt-note">ⓘ {recycle.note}</p>}
      {recycle.kind === 'no_verb' && <p data-process-no-verb="" className="rt-note">ⓘ {recycle.note}</p>}
      {rows.length === 0
        ? <p data-runtime-empty="members" className="rt-note">本次启动后还没有该执行器的成员进程</p>
        : (
          <Table head={['任务 / 会话', '成员', '状态', '内存', '会话长度']} className="rt-processes" data-runtime-table="members">
            {rows.map(r => (
              <tr key={r.sessionId} data-member-process={r.sessionId} data-member-state={r.state}>
                <td>{r.owner}</td>
                <td>{r.member}</td>
                <td>{r.stateText}</td>
                <td data-member-memory="">{r.memory}</td>
                <td><SessionLength row={r} api={api} /></td>
              </tr>
            ))}
          </Table>
        )}
    </>
  )
}

function SessionLength({ row, api }: { row: MemberRow; api: CoreApi }) {
  if (row.roomId === undefined || row.participantId === undefined) return <>—</>
  if (row.rotationPending) return <SessionNoteRow note={{ kind: 'pending' }} api={api} roomId={row.roomId} participantId={row.participantId} />
  if (row.longSession === undefined) return <>—</>
  return <SessionNoteRow note={{ kind: 'long', text: row.longSession, title: row.contextTitle ?? '', busy: row.state === 'running' }} api={api} roomId={row.roomId} participantId={row.participantId} />
}

function ToolCell({ items, name }: { items: readonly string[]; name: string }) {
  return <td data-tool-list={name}>{items.length === 0 ? <span className="rt-note">没有观测到</span> : <span className="rt-tools">{items.map(n => <code key={n}>{n}</code>)}</span>}</td>
}

/** 工具表（VS-58）：观测到时两列（CLI 内置 / MCP）+ 观测时刻与来源会话；没观测到写事实；静态事实照列。 */
function Tools({ e }: { e: RuntimeExecutorView }) {
  const s = toolSectionOf(e)
  const source = e.observedToolsSource
  return (
    <>
      <h2 className="rt-h">工具表{s.empty === undefined && <small data-tool-scope="">{s.heading}{s.note === undefined ? '' : ` · ${s.note}`}</small>}</h2>
      {s.empty === undefined
        ? (
          <>
            <table className="rt-table rt-tool-table" data-tool-table={e.executorId}>
              <thead><tr><th>CLI 内置 {s.builtin.length}</th><th>MCP {s.mcp.length}</th></tr></thead>
              <tbody><tr><ToolCell items={s.builtin} name="builtin" /><ToolCell items={s.mcp} name="mcp" /></tr></tbody>
            </table>
            <p data-tool-observed="" className="rt-note">观测于 {clockOf(s.observedAt)}{source === undefined ? '' : ` · 来源会话：${source.title || '未命名'} · ${source.comboLabel}`}</p>
          </>
        )
        : <p data-tool-scope="" className="rt-note">{s.empty}</p>}
      {toolFactsOf(e.executorId).map(f => <p key={f} data-tool-fact="" className="rt-note">ⓘ {f}</p>)}
    </>
  )
}

/** F014 FR-012：生效的审批配置与用量（基线没画这两节，按基线的节标题与信息行样式呈现）。 */
function Carried({ e }: { e: RuntimeExecutorView }) {
  const s = e.approvalSurface
  return (
    <>
      {s !== undefined && (
        <div data-approval-surface="">
          <Heading>生效的审批配置</Heading>
          <Line label="注入规则"><span>{s.injected.join('；') || '—'}</span></Line>
          {s.locallyAllowed !== undefined && <Line label="本机放行" data-locally-allowed=""><span>{s.locallyAllowed.join('；') || '没有'}</span></Line>}
          {s.note !== undefined && <p data-no-user-plugins="" className="rt-note">ⓘ {s.note}</p>}
        </div>
      )}
      {e.localUsage !== undefined && (
        <div data-usage-scopes="">
          <Heading>用量</Heading>
          <Line label="本机" data-usage-local=""><span>{e.localUsage.label} · {e.localUsage.window}{e.localUsage.totalTokens === undefined ? '' : ` · ${String(e.localUsage.totalTokens)} tokens`}{e.localUsage.turns === undefined ? '' : ` · ${String(e.localUsage.turns)} 轮`}（不含 Orkest 成员）</span></Line>
          <Line label="成员" data-usage-member=""><span>{e.memberUsage === undefined ? '近 7 天没有 Orkest 成员用量' : `${e.memberUsage.label} · ${e.memberUsage.window} · ${String(e.memberUsage.totalTokens)} tokens · ${String(e.memberUsage.turns)} 轮${e.memberUsage.unreadable === undefined ? '' : ` · ${String(e.memberUsage.unreadable)} 个会话读不出`}`}</span></Line>
          <p className="rt-note">ⓘ 两个口径不相加</p>
        </div>
      )}
    </>
  )
}

/** 停用的执行器：组合行一律标「不可派工 · <执行器>已停用」（基线 VS-28 停用态）。 */
function offRowsOf(rows: readonly ComboRow[], off: AdapterOff | undefined): readonly ComboRow[] {
  if (off === undefined) return rows
  const why = off.tab.reason?.split('——')[0] ?? `${off.tab.label} 不可用`
  return rows.map(r => ({ ...r, dispatchable: false, overridable: false, reason: why }))
}

/** 登录态旁的「终端登录命令」（基线 VS-28）：Orkest 不代管登录，点开显示要在终端运行的命令。 */
function LoginCommand({ command }: { command: string }) {
  const [shown, setShown] = useState(false)
  return (
    <>
      <button type="button" data-login-command={command} aria-expanded={shown} title={`在终端运行 ${command}；Orkest 不代管登录`} onClick={() => { setShown(!shown) }}>终端登录命令</button>
      {shown && <code data-login-command-text="">{command}</code>}
    </>
  )
}

function StatusLineOf({ status, e, off }: { status: StatusLine; e: RuntimeExecutorView | undefined; off: AdapterOff | undefined }) {
  const at = e?.observedAt === undefined || off !== undefined ? '' : ` · ${observedAtTextOf(e.observedAt)}`
  return (
    <Line label="状态">
      <Status status={status}>{at}{e?.version === undefined ? '' : ` · ${e.version}`}</Status>
      {off !== undefined && <small className="rt-why">ⓘ <span data-adapter-off-why="">{off.tab.reason}</span></small>}
      {off !== undefined && <button type="button" data-adapter-enable={off.tab.key} onClick={off.onEnable}>去启用 →</button>}
      {off === undefined && status.kind !== 'online' && status.why !== undefined && <small className="rt-why" data-runtime-offline-why="">{status.why}</small>}
    </Line>
  )
}

/** 执行器插件停用 / 不可用、Core 里也没有它的读数时：卡片只剩状态行（原因 + 去启用）。 */
export function OffAdapterPage({ off }: { off: AdapterOff }) {
  return (
    <div className="rt-card" data-adapter-page={off.tab.key} data-adapter-kind="off">
      <p className="rt-line rt-card-head"><strong>{off.tab.label}</strong></p>
      <StatusLineOf status={offStatusOf(off.tab)} e={undefined} off={off} />
    </div>
  )
}

export function AdapterPage({ e, api, coordinator, checking, accounts, comboExecutors, off, onRecheck, onOpen, onOpenPluginSettings, hostname, loginNotice, onOpenLoginTerminal, onStartLogin, profileDir, prepareLoginTerminal }: {
  e: RuntimeExecutorView; api: CoreApi; coordinator: CoordinatorApi | undefined; checking: boolean; off?: AdapterOff
  accounts?: ReactNode; comboExecutors?: readonly RuntimeExecutorView[]; onRecheck: () => void
  onOpen: (roomId: string, dispatchId: string) => void; onOpenPluginSettings: () => void
  /** F046：「在终端登录」确认层的主机名、焦点标记带回的降级 / 中断提示与打开入口（缺省时「打开终端」不可点）。 */
  hostname?: string; loginNotice?: DegradeNotice | 'interrupted'; onOpenLoginTerminal?: LoginOpener; onStartLogin?: LoginStarter
  /** F047：Core 的 profile 数据根（agy 登录命令推导私有 HOME）。 */
  profileDir?: string
  prepareLoginTerminal?: (() => Promise<string>) | undefined
}) {
  const status = off === undefined ? statusOf(e) : offStatusOf(off.tab)
  const login = loginCommandOf(e.executorId)
  return (
    <div className="rt-card" data-adapter-page={e.executorId} data-adapter-kind={off === undefined ? 'cli' : 'off'}>
      <p className="rt-line rt-card-head">
        <strong>{e.displayName}</strong>
        {off === undefined && accounts === undefined && (
          <span className="rt-card-act">
            <button type="button" data-runtime-recheck={e.executorId} disabled={checking} onClick={onRecheck}>{checking ? '检查中…' : '重新检查'}</button>
          </span>
        )}
      </p>
      <StatusLineOf status={status} e={e} off={off} />
      {e.versionWarning !== undefined && <p data-version-warning="" className="rt-note warn">⚠ {e.versionWarning}</p>}
      {accounts ?? <>
        {(usesTerminalLogin(e.executorId) || prepareLoginTerminal !== undefined) && off === undefined
          ? <LoginTerminalLine e={e} hostname={hostname ?? '本机'} {...(loginNotice === undefined ? {} : { notice: loginNotice })} {...(profileDir === undefined ? {} : { profileDir })} {...(prepareLoginTerminal === undefined ? {} : { prepareTerminal: prepareLoginTerminal })} onOpen={onOpenLoginTerminal} onStart={onStartLogin} />
          : <Line label="登录态"><span>{authTextOf(e)}</span>{login === undefined ? null : <LoginCommand command={login} />}</Line>}
        {e.subscriptionTier !== undefined && <Line label="订阅等级" data-subscription-tier=""><span>{e.subscriptionTier}</span></Line>}
        <Line label="额度"><AccountQuota executor={e} /></Line>
      </>}
      <details className="rt-detail" data-runtime-ratings="">
        <summary>推荐档次</summary>
        <p className="rt-note">供协调推荐使用。未评级的组合仍可派工。展开模型后可按深度修改。</p>
        {(comboExecutors ?? [e]).map(account => <section key={account.executorId}>
          <Heading>{account.displayName}</Heading>
          <ComboTable rows={offRowsOf(comboRowsOfExecutor(account), off)} coordinator={coordinator} detail grouped name={account.executorId} />
        </section>)}
      </details>
      <details className="rt-detail" data-runtime-diagnostics="">
        <summary>诊断详情</summary>
        <Line label="接入方式"><span>{e.protocolFamily}</span></Line>
        {observedNotesOf(e).map(n => <p key={n.label} data-observed-note="" className="rt-note warn">⚠ {n.label}：本次派工撞到额度上限，{resetAtTextOf(n.resetsAt)} 恢复</p>)}
        <Heading note="11 行 = 执行器能力位全集；全站置灰文案的唯一来源">能力位</Heading>
        <CapabilityTable executorId={e.executorId} table={e.capabilityTable} onRecheck={onRecheck} checking={checking} />
        <Heading note="只读">生效配置</Heading>
        <Line label="CLI 路径" data-config-item="cli-path"><span>{e.cliPath ?? '—'}</span><button type="button" data-config-jump={e.executorId} onClick={onOpenPluginSettings}>去配置 →</button></Line>
        {(e.effectiveConfig ?? []).map(c => <Line key={c.label} label={c.label} data-config-item={c.label}><span>{c.value}</span></Line>)}
        <p className="rt-note">ⓘ 在这里只看不改：执行器的配置在 设置 › 执行器，也可在插件面板里它的详情页改</p>
        <Carried e={e} />
        <Heading>运行中</Heading>
        <Inflight e={e} onOpen={onOpen} />
        <Members e={e} api={api} />
        <Tools e={e} />
      </details>
    </div>
  )
}
