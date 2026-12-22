/**
 * F055-CODE-005：单账号注销登记、原进程绑定退出观测、按原 ID 恢复与外部设置变更对账。
 * 复用 Codex（`orkest-executor-codex.accounts`）与 agy（`orkest-executor-agy.accounts`）已有的设置写入与进程回收入口。
 */

import { cliAccountRecordIdOf, cliFamilyOfExecutor } from '@qiaozhi/orkest-contracts'
import type { ExecutorId, ExecutorService, RuntimeLiveFacts, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord, CoreStore } from '@qiaozhi/orkest-core-storage'

import { accountIdOfExecutor } from './cli-admission.ts'
import type { SettingsBridgePort } from './cli-attach-flow.ts'
import { MANIFEST_ID, syncCliManifest, verifyManifestIntegrity } from './cli-manifest.ts'

const TERMINAL_EXEC_STATES = new Set(['completed', 'failed', 'stopped'])

export interface AccountExitTracker {
  /** F055-CODE-005：同步记录当前 runtimes.live() 上报的所有活跃/空闲会话 ID，防止外部注销瞬间 live 丢失原身份。 */
  observeLiveSessions(): void
  /** 按原进程会话绑定与在途执行状态核实目标账号是否真正退出。 */
  isAccountExited(account: CliAccountRecord, capturedPreSessions?: readonly string[]): Promise<boolean>
}

export interface AccountHostPort {
  unregisterAccount(account: CliAccountRecord): Promise<{ readonly ok: boolean; readonly exited: boolean; readonly reason?: string }>
  reregisterAccount(account: CliAccountRecord): Promise<{ readonly ok: boolean; readonly reason?: string }>
  /** F055-CODE-005：按原进程会话绑定与在途执行状态核实目标账号是否真正退出。 */
  isAccountExited?(account: CliAccountRecord): Promise<boolean>
  observeLiveSessions?(): void
}

function allLiveSessionsOf(runtimes: Pick<RuntimeService, 'live'> | undefined): readonly { readonly executorId: string; readonly sessionId: string }[] {
  const raw = runtimes?.live?.() as ReadonlyMap<ExecutorId, RuntimeLiveFacts> | { readonly members?: readonly { readonly executorId: string; readonly sessionId?: string }[] } | undefined
  if (raw === undefined) return []
  const result: { readonly executorId: string; readonly sessionId: string }[] = []
  if (raw instanceof Map) {
    for (const [executorId, facts] of raw.entries()) {
      for (const p of (facts as RuntimeLiveFacts | undefined)?.memberProcesses ?? []) {
        if (p.state !== 'recycled' && typeof p.sessionId === 'string' && p.sessionId.length > 0) {
          result.push({ executorId, sessionId: p.sessionId })
        }
      }
    }
    return result
  }
  if ('members' in raw && Array.isArray(raw.members)) {
    for (const m of raw.members) {
      result.push({ executorId: m.executorId, sessionId: m.sessionId ?? `member:${m.executorId}` })
    }
  }
  return result
}

function liveSessionIdsOf(runtimes: Pick<RuntimeService, 'live'> | undefined, executorId: string): readonly string[] {
  return allLiveSessionsOf(runtimes)
    .filter(item => item.executorId === executorId)
    .map(item => item.sessionId)
}

function executionSessionIdsOf(store: CoreStore | undefined, executorId: string): readonly string[] {
  if (store === undefined) return []
  const ids = new Set<string>()
  for (const exec of store.list('executions')) {
    if (exec.executor_id !== executorId) continue
    if (typeof exec.executor_session_id === 'string' && exec.executor_session_id.length > 0) {
      ids.add(exec.executor_session_id)
    }
  }
  return [...ids]
}

function hasInflightExecution(store: CoreStore | undefined, executorId: string): boolean {
  if (store === undefined) return false
  const dispatches = new Map(store.list('dispatches').map(d => [d.dispatch_id, d]))
  for (const exec of store.list('executions')) {
    if (exec.executor_id !== executorId) continue
    if (TERMINAL_EXEC_STATES.has(exec.observed_state)) continue
    const dsp = dispatches.get(exec.dispatch_id)
    if (dsp !== undefined && (dsp.state === 'pending_start' || dsp.state === 'submitted')) return true
  }
  return false
}

export function createAccountExitTracker(deps: {
  readonly executors: ExecutorService
  readonly runtimes?: Pick<RuntimeService, 'local' | 'live' | 'subscribe'>
  readonly store?: CoreStore
}): AccountExitTracker {
  /** 按 record_id 记住注销前捕获的原会话进程绑定，避免因插件先注销登记导致 live() 消失而误判退出。 */
  const pendingSessions = new Map<string, readonly string[]>()
  /** 按 executor_id 持续记录外部注销前曾观测到过的原会话 ID（含空闲复用进程）。 */
  const observedSessionsByExec = new Map<string, Set<string>>()

  const rememberSessions = (executorId: string, sessionIds: readonly string[]): void => {
    if (sessionIds.length === 0) return
    let set = observedSessionsByExec.get(executorId)
    if (set === undefined) {
      set = new Set<string>()
      observedSessionsByExec.set(executorId, set)
    }
    for (const sid of sessionIds) set.add(sid)
  }

  const observeLiveSessions = (): void => {
    for (const item of allLiveSessionsOf(deps.runtimes)) {
      rememberSessions(item.executorId, [item.sessionId])
    }
  }

  const isAccountExited = async (account: CliAccountRecord, capturedPreSessions?: readonly string[]): Promise<boolean> => {
    observeLiveSessions()
    if (capturedPreSessions !== undefined && capturedPreSessions.length > 0) {
      rememberSessions(account.executor_id, capturedPreSessions)
    }
    if (hasInflightExecution(deps.store, account.executor_id)) {
      if (capturedPreSessions !== undefined && capturedPreSessions.length > 0) {
        pendingSessions.set(account.record_id, capturedPreSessions)
      }
      return false
    }
    const curLive = liveSessionIdsOf(deps.runtimes, account.executor_id)
    if (curLive.length > 0) {
      const merged = [...new Set([...(pendingSessions.get(account.record_id) ?? []), ...(capturedPreSessions ?? []), ...curLive])]
      pendingSessions.set(account.record_id, merged)
      rememberSessions(account.executor_id, curLive)
      return false
    }
    const execSessions = typeof deps.executors.sessionAlive === 'function' ? executionSessionIdsOf(deps.store, account.executor_id) : []
    const tracked = [
      ...new Set([
        ...(pendingSessions.get(account.record_id) ?? []),
        ...(capturedPreSessions ?? []),
        ...(observedSessionsByExec.get(account.executor_id) ?? []),
        ...execSessions,
      ]),
    ]
    if (tracked.length === 0) {
      pendingSessions.delete(account.record_id)
      return true
    }
    // F055-CODE-005：存在注销前存活的原会话进程，绝不能仅凭 live() 找不到已注销 ID 就判退出，必须核实 sessionAlive
    if (typeof deps.executors.sessionAlive !== 'function') {
      pendingSessions.set(account.record_id, tracked)
      return false
    }
    const stillAlive: string[] = []
    for (const sid of tracked) {
      const alive = await deps.executors.sessionAlive(sid).catch(() => true)
      if (alive) stillAlive.push(sid)
    }
    if (stillAlive.length > 0) {
      pendingSessions.set(account.record_id, stillAlive)
      observedSessionsByExec.set(account.executor_id, new Set(stillAlive))
      return false
    }
    pendingSessions.delete(account.record_id)
    observedSessionsByExec.delete(account.executor_id)
    return true
  }

  return { observeLiveSessions, isAccountExited }
}

export function createAccountHostBridge(deps: {
  readonly settings: SettingsBridgePort
  readonly executors: ExecutorService
  readonly runtimes?: Pick<RuntimeService, 'local' | 'live' | 'subscribe'>
  readonly store?: CoreStore
  readonly exitTracker?: AccountExitTracker
}): AccountHostPort {
  const tracker = deps.exitTracker ?? createAccountExitTracker({
    executors: deps.executors,
    ...(deps.runtimes === undefined ? {} : { runtimes: deps.runtimes }),
    ...(deps.store === undefined ? {} : { store: deps.store }),
  })
  const checkExited = (account: CliAccountRecord, capturedPreSessions?: readonly string[]): Promise<boolean> =>
    tracker.isAccountExited(account, capturedPreSessions)

  return {
    observeLiveSessions: tracker.observeLiveSessions,
    async unregisterAccount(account) {
      if (account.account_id === 'default') {
        return { ok: false, exited: false, reason: '默认账号由宿主管理，请使用整套 CLI 移除或停用功能' }
      }
      // 先在触发插件注销之前捕获当前原存活进程绑定
      const preSessions = liveSessionIdsOf(deps.runtimes, account.executor_id)
      if (account.family_id === 'codex') {
        const cur = await deps.settings.readRevision('orkest-executor-codex')
        const list = Array.isArray(cur.values['accounts']) ? (cur.values['accounts'] as unknown[]).filter((x): x is string => typeof x === 'string') : []
        const next = list.filter(id => id !== account.account_id)
        const written = await deps.settings.writeField('orkest-executor-codex', 'accounts', next, cur.revision)
        if (!written.ok) return { ok: false, exited: false, reason: written.reason }
        return { ok: true, exited: await checkExited(account, preSessions) }
      }
      if (account.family_id === 'agy') {
        const cur = await deps.settings.readRevision('orkest-executor-agy')
        const raw = Array.isArray(cur.values['accounts']) ? (cur.values['accounts'] as unknown[]) : []
        const next = raw.filter(item => !(typeof item === 'object' && item !== null && (item as { id?: unknown }).id === account.account_id))
        const written = await deps.settings.writeField('orkest-executor-agy', 'accounts', next, cur.revision)
        if (!written.ok) return { ok: false, exited: false, reason: written.reason }
        return { ok: true, exited: await checkExited(account, preSessions) }
      }
      return { ok: true, exited: await checkExited(account, preSessions) }
    },

    async isAccountExited(account) {
      return checkExited(account)
    },

    async reregisterAccount(account) {
      if (account.account_id === 'default') return { ok: true }
      if (account.family_id === 'codex') {
        const cur = await deps.settings.readRevision('orkest-executor-codex')
        const list = Array.isArray(cur.values['accounts']) ? (cur.values['accounts'] as unknown[]).filter((x): x is string => typeof x === 'string') : []
        if (!list.includes(account.account_id)) {
          const written = await deps.settings.writeField('orkest-executor-codex', 'accounts', [...list, account.account_id], cur.revision)
          if (!written.ok) return { ok: false, reason: written.reason }
        }
        return { ok: true }
      }
      if (account.family_id === 'agy') {
        const cur = await deps.settings.readRevision('orkest-executor-agy')
        const raw = Array.isArray(cur.values['accounts']) ? (cur.values['accounts'] as unknown[]) : []
        const exists = raw.some(item => typeof item === 'object' && item !== null && (item as { id?: unknown }).id === account.account_id)
        if (!exists) {
          const next = [...raw, { id: account.account_id, label: account.profile_name }]
          const written = await deps.settings.writeField('orkest-executor-agy', 'accounts', next, cur.revision)
          if (!written.ok) return { ok: false, reason: written.reason }
        }
        return { ok: true }
      }
      return { ok: true }
    },
  }
}

/** F055-CODE-005 / 008：外部通过设置页增删账号时，与 `cli_accounts` 自动对账（清单损坏期间严禁写入）。 */
export async function reconcileExternalAccounts(deps: {
  readonly store: CoreStore
  readonly executors: ExecutorService
  readonly runtimes?: Pick<RuntimeService, 'live'>
  readonly isAccountExited?: (account: CliAccountRecord) => Promise<boolean>
  readonly resolveBindingDir?: (familyId: string, accountId: string, executorId: string) => string | undefined
  readonly onAccountExited?: (familyId: string, accountId: string) => Promise<void>
  readonly isCorrupted?: () => boolean
  readonly isStopped?: () => boolean
  readonly now: () => string
}): Promise<void> {
  if (deps.isStopped?.() === true || deps.isCorrupted?.() === true) return
  const manifest = deps.store.get('cli_manifest', MANIFEST_ID)
  if (manifest === undefined) return
  if (verifyManifestIntegrity(manifest, deps.store.list('cli_lifecycle'), deps.store.list('cli_accounts')).status === 'corrupted') {
    return
  }
  const listings = await deps.executors.list({ refreshIds: [] }).catch(() => undefined)
  if (listings === undefined) return
  if (deps.isStopped?.() === true || deps.isCorrupted?.() === true) return
  const liveIds = new Set(listings.map(l => l.descriptor.id))
  const at = deps.now()
  let changed = false

  for (const l of listings) {
    if (deps.isStopped?.() === true) return
    const familyId = cliFamilyOfExecutor(l.descriptor.id)
    const family = deps.store.get('cli_lifecycle', familyId)
    if (family === undefined) continue
    const accountId = accountIdOfExecutor(familyId, l.descriptor.id)
    const recId = cliAccountRecordIdOf(familyId, accountId)
    const existing = deps.store.get('cli_accounts', recId)
    const bindingDir = deps.resolveBindingDir?.(familyId, accountId, l.descriptor.id)
    if (existing === undefined) {
      await deps.store.put('cli_accounts', {
        record_id: recId,
        family_id: familyId,
        account_id: accountId,
        executor_id: l.descriptor.id,
        profile_name: l.descriptor.displayName ?? l.descriptor.id,
        deployment: familyId === 'dsh-native' ? 'local' : 'cloud',
        ...(bindingDir === undefined ? {} : { binding_dir: bindingDir }),
        requires_reauth: false,
        updated_at: at,
      })
      if (deps.isStopped?.() === true) return
      changed = true
    } else if (existing.retired === true && existing.exiting !== true) {
      await deps.store.put('cli_accounts', {
        ...existing,
        ...(existing.binding_dir === undefined && bindingDir !== undefined ? { binding_dir: bindingDir } : {}),
        retired: false,
        exiting: false,
        updated_at: at,
      })
      if (deps.isStopped?.() === true) return
      changed = true
    } else if (existing.binding_dir === undefined && bindingDir !== undefined) {
      await deps.store.put('cli_accounts', { ...existing, binding_dir: bindingDir, updated_at: at })
      if (deps.isStopped?.() === true) return
      changed = true
    }
  }

  if (deps.isStopped?.() === true) return
  for (const acc of deps.store.list('cli_accounts')) {
    if (deps.isStopped?.() === true) return
    if (acc.account_id === 'default' || acc.family_id === 'dsh-native') continue
    if (!liveIds.has(acc.executor_id) && acc.retired !== true) {
      const exited = deps.isAccountExited !== undefined
        ? await deps.isAccountExited(acc).catch(() => false)
        : (liveSessionIdsOf(deps.runtimes, acc.executor_id).length === 0 && !hasInflightExecution(deps.store, acc.executor_id))
      if (deps.isStopped?.() === true) return
      await deps.store.put('cli_accounts', { ...acc, retired: true, exiting: !exited, updated_at: at })
      if (deps.isStopped?.() === true) return
      changed = true
    } else if (acc.exiting === true && deps.isAccountExited !== undefined) {
      const exited = await deps.isAccountExited(acc).catch(() => false)
      if (deps.isStopped?.() === true) return
      if (exited) {
        if (deps.onAccountExited !== undefined) {
          await deps.onAccountExited(acc.family_id, acc.account_id)
          if (deps.isStopped?.() === true) return
        } else {
          await deps.store.put('cli_accounts', { ...acc, exiting: false, updated_at: at })
          if (deps.isStopped?.() === true) return
          changed = true
        }
      }
    }
  }

  if (deps.isStopped?.() === true) return
  if (changed) await syncCliManifest(deps.store, deps.now)
}
