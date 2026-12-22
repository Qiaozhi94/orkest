/**
 * F055（design §4「派工与在途控制入口」/ §5「停用、二次确认和清除」；F055-DOC-001 / 002 / 003）：
 * 统一准入服务实现——按家族串行队列裁决派工占位、直接续派占位与退役状态迁移。
 */

import { cliFamilyOfExecutor } from '@qiaozhi/orkest-contracts'
import type {
  ActiveAdmissionLease,
  AdmissionDecision,
  AdmissionLease,
  AdmissionSyncStatus,
  AdmissionTarget,
  DrainingBlockerView,
  OrkestAdmissionService,
} from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord, CliLifecycleRecord, CoreStore } from '@qiaozhi/orkest-core-storage'

const TERMINAL_EXEC_STATES = new Set(['completed', 'failed', 'stopped'])

export interface AdmissionServiceDeps {
  readonly store: CoreStore
  readonly now: () => string
  readonly isManifestCorrupted: () => boolean
  readonly onLeaseReleased?: (familyId: string) => void
}

export class CliAdmissionService implements OrkestAdmissionService {
  private readonly deps: AdmissionServiceDeps
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly leases = new Map<string, ActiveAdmissionLease>()
  private readonly leasesByOp = new Map<string, string>()
  private seq = 0

  constructor(deps: AdmissionServiceDeps) {
    this.deps = deps
  }

  /** 按家族串行化所有准入占位与退役状态迁移（消除取消/清除/交付竞态）。 */
  runInFamilyQueue<T>(familyId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(familyId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    this.queues.set(familyId, next.catch(() => undefined))
    return next
  }

  checkSync(executorId: string): AdmissionSyncStatus {
    if (this.deps.isManifestCorrupted()) {
      return { allowed: false, code: 'management_corrupted', reason: 'CLI 管理记录损坏或缺失，已冻结派工准入，请先执行诊断恢复' }
    }
    const familyId = cliFamilyOfExecutor(executorId)
    const pendingAttach = this.deps.store.list('cli_operations').find(
      op => op.family_id === familyId
        && (op.kind === 'attach' || op.kind === 'edit_path')
        && (op.stage === 'writing_settings' || op.stage === 'committing' || op.stage === 'manual_required'),
    )
    if (pendingAttach !== undefined) {
      return { allowed: false, code: 'management_not_ready', reason: `${familyId} 存在未完成的接入/配置变更操作（${pendingAttach.op_id}），完成前禁止派工` }
    }
    const manifest = this.deps.store.get('cli_manifest', 'default')
    const family = this.deps.store.get('cli_lifecycle', familyId)
    if (family === undefined) {
      if (manifest?.managed_families.includes(familyId) === true || manifest?.restricted_families?.some(r => r.family_id === familyId) === true) {
        return { allowed: false, code: 'management_corrupted', reason: `受管家族 ${familyId} 状态记录缺失，已拒绝派工` }
      }
      // F055-CODE-008：初始化之后新出现的未接入家族（含取消向导遗留插件或未知家族）一律待接入，拒绝直接派工
      if (manifest?.initialized === true) {
        return { allowed: false, code: 'family_removed', reason: `CLI 家族 ${familyId} 尚未完成运行时接入，请先通过「添加 CLI」接入后再派工` }
      }
      return { allowed: true }
    }
    const familyDeny = denyForFamilyState(family)
    if (familyDeny !== undefined) return familyDeny

    const account = findAccountByExecutor(this.deps.store, familyId, executorId)
    if (account === undefined && manifest?.reauth_accounts?.some(r => r.executor_id === executorId) === true) {
      return { allowed: false, code: 'account_reauth_required', reason: `账号 ${executorId} 待重新授权记录缺失，已拒绝派工` }
    }
    if (account !== undefined) {
      if (account.exiting === true) return { allowed: false, code: 'account_exiting', reason: `账号 ${account.profile_name}（${account.account_id}）正在退出进程，暂不可派工` }
      if (account.retired === true) return { allowed: false, code: 'account_unregistered', reason: `账号 ${account.profile_name}（${account.account_id}）已移除登记，恢复前不可派工` }
      if (account.requires_reauth) return { allowed: false, code: 'account_reauth_required', reason: `账号 ${account.profile_name}（${account.account_id}）需重新登录后才可恢复派工` }
    }
    return { allowed: true }
  }

  /** 已受理轮次的控制通道（停止/审批/提问）：停用与退役等待期间放行原在途绑定，清除与已移除后拒绝。 */
  checkControlSync(binding: { readonly executorId: string; readonly sessionId?: string; readonly executionId?: string }): AdmissionSyncStatus {
    if (this.deps.isManifestCorrupted()) {
      return { allowed: false, code: 'management_corrupted', reason: 'CLI 管理记录损坏，控制通道已暂停' }
    }
    const familyId = cliFamilyOfExecutor(binding.executorId)
    const family = this.deps.store.get('cli_lifecycle', familyId)
    if (family === undefined) return { allowed: true }
    if (family.state === 'cleaning_credentials') return { allowed: false, code: 'family_cleaning', reason: `${familyId} 正在清除凭据，不再受理执行控制` }
    if (family.state === 'removed') return { allowed: false, code: 'family_removed', reason: `${familyId} 已从运行时移除` }
    return { allowed: true }
  }

  async acquire(target: AdmissionTarget): Promise<AdmissionDecision> {
    const familyId = target.familyId ?? cliFamilyOfExecutor(target.executorId)
    const accountId = target.accountId ?? accountIdOfExecutor(familyId, target.executorId)
    if (target.kind === 'reconcile_readonly') {
      const leaseId = `ro_${++this.seq}`
      return { ok: true, lease: { leaseId, executorId: target.executorId, familyId, accountId, reused: true, release() {} } }
    }

    return this.runInFamilyQueue(familyId, async () => {
      // Core 交付预先取得占位时，executor-shared 凭同一 operationId 复用，不重复记账；
      // F055-CODE-007：复用前必须校验执行器、会话与历史代次，拒绝任何错绑
      if (target.operationId !== undefined) {
        const existingId = this.leasesByOp.get(target.operationId)
        const existing = existingId === undefined ? undefined : this.leases.get(existingId)
        if (existingId !== undefined && existing !== undefined) {
          if (existing.executorId !== target.executorId) {
            return { ok: false, code: 'binding_mismatch', reason: '复用占位的执行器身份与原交付占位不匹配' }
          }
          if (existing.sessionId !== undefined && target.sessionId !== undefined && existing.sessionId !== target.sessionId) {
            return { ok: false, code: 'binding_mismatch', reason: '复用占位的会话身份与原交付占位不匹配' }
          }
          const curFam = this.deps.store.get('cli_lifecycle', familyId)
          if (target.generation !== undefined && curFam !== undefined && target.generation !== curFam.generation) {
            return { ok: false, code: 'binding_mismatch', reason: '历史会话绑定与当前 CLI 生命周期代次不匹配，仅支持只读查看' }
          }
          return {
            ok: true,
            lease: { leaseId: existingId, executorId: target.executorId, familyId, accountId, operationId: target.operationId, ...(curFam === undefined ? {} : { generation: curFam.generation }), reused: true, release() {} },
          }
        }
      }

      const status = this.checkSync(target.executorId)
      if (!status.allowed) {
        return { ok: false, code: status.code ?? 'family_disabled', reason: status.reason ?? '当前不可派工' }
      }

      const family = this.deps.store.get('cli_lifecycle', familyId)
      if (target.generation !== undefined && family !== undefined && target.generation !== family.generation) {
        return { ok: false, code: 'binding_mismatch', reason: '历史会话绑定与当前 CLI 生命周期代次不匹配，仅支持只读查看' }
      }

      const leaseId = `adm_${++this.seq}`
      const active: ActiveAdmissionLease = {
        leaseId,
        executorId: target.executorId,
        familyId,
        accountId,
        ...(target.sessionId === undefined ? {} : { sessionId: target.sessionId }),
        ...(target.executionId === undefined ? {} : { executionId: target.executionId }),
        kind: target.kind,
        ...(target.operationId === undefined ? {} : { operationId: target.operationId }),
        acquiredAt: this.deps.now(),
      }
      this.leases.set(leaseId, active)
      if (target.operationId !== undefined) this.leasesByOp.set(target.operationId, leaseId)

      let released = false
      const lease: AdmissionLease = {
        leaseId,
        executorId: target.executorId,
        familyId,
        accountId,
        ...(target.operationId === undefined ? {} : { operationId: target.operationId }),
        ...(family === undefined ? {} : { generation: family.generation }),
        reused: false,
        release: () => {
          if (released) return
          released = true
          this.leases.delete(leaseId)
          if (target.operationId !== undefined && this.leasesByOp.get(target.operationId) === leaseId) {
            this.leasesByOp.delete(target.operationId)
          }
          this.deps.onLeaseReleased?.(familyId)
        },
      }
      return { ok: true, lease }
    })
  }

  activeLeasesOf(familyId: string): readonly ActiveAdmissionLease[] {
    return [...this.leases.values()].filter(l => l.familyId === familyId)
  }

  /**
   * 计算家族当前全部退役阻塞项（F055-DOC-001 / 003 / 019）：
   * 1. 非终态 ExecutionRef 且对应 Dispatch ∈ {pending_start, submitted}（自动排除已放弃/失败派工）；
   * 2. 活跃交付/直接续派占位（尚未写入 ExecutionRef 的挂起 start/continue 或直接 followup/steer）；
   * 3. 正在退出进程中的单账号（`account.exiting === true`）。
   */
  blockersOf(familyId: string): readonly DrainingBlockerView[] {
    const out: DrainingBlockerView[] = []
    const coveredExecs = new Set<string>()
    const dispatches = new Map(this.deps.store.list('dispatches').map(d => [d.dispatch_id, d]))

    for (const exec of this.deps.store.list('executions')) {
      if (cliFamilyOfExecutor(exec.executor_id) !== familyId) continue
      if (TERMINAL_EXEC_STATES.has(exec.observed_state)) continue
      const dsp = dispatches.get(exec.dispatch_id)
      // F055-DOC-003：已放弃/终态派工即使 ExecutionRef 仍是 unknown 也从等待清单移除
      if (dsp === undefined || (dsp.state !== 'pending_start' && dsp.state !== 'submitted')) continue
      coveredExecs.add(exec.execution_id)
      const accountId = accountIdOfExecutor(familyId, exec.executor_id)
      const kind = exec.observed_state === 'waiting_approval' ? 'waiting_approval'
        : exec.observed_state === 'waiting_input' ? 'waiting_input'
        : exec.observed_state === 'unknown' ? 'unknown'
        : 'execution'
      out.push({
        id: `exec:${exec.execution_id}`,
        kind,
        familyId,
        accountId,
        executorId: exec.executor_id,
        executionId: exec.execution_id,
        dispatchId: exec.dispatch_id,
        sessionId: exec.executor_session_id,
        roomId: dsp.room_id,
        title: dsp.instruction.slice(0, 60),
        stoppable: kind !== 'unknown',
        ...(kind === 'unknown' ? { waitReason: '结果未确定，正在等待对账确认终态' } : {}),
      })
    }

    for (const lease of this.activeLeasesOf(familyId)) {
      if (lease.executionId !== undefined && coveredExecs.has(lease.executionId)) continue
      const isDirect = lease.kind === 'direct_followup' || lease.kind === 'direct_steer' || lease.kind === 'takeover_resume'
      out.push({
        id: `lease:${lease.leaseId}`,
        kind: isDirect ? 'direct_turn' : 'handing_off',
        familyId,
        accountId: lease.accountId,
        executorId: lease.executorId,
        ...(lease.executionId === undefined ? {} : { executionId: lease.executionId }),
        ...(lease.sessionId === undefined ? {} : { sessionId: lease.sessionId }),
        stoppable: false,
        waitReason: isDirect ? '宿主直接续派/引导正在进行，等待本轮结算' : '交付结算前暂不可停止',
      })
    }

    for (const acc of this.deps.store.list('cli_accounts')) {
      if (acc.family_id !== familyId || acc.exiting !== true) continue
      out.push({
        id: `exiting:${acc.account_id}`,
        kind: 'account_exiting',
        familyId,
        accountId: acc.account_id,
        executorId: acc.executor_id,
        stoppable: false,
        waitReason: `等待账号 ${acc.profile_name}（${acc.account_id}）进程退出确认`,
      })
    }
    return out
  }
}

function denyForFamilyState(family: CliLifecycleRecord): AdmissionSyncStatus | undefined {
  if (family.state === 'disabled') return { allowed: false, code: 'family_disabled', reason: `${family.family_id} 已停用，启用前不可派工` }
  if (family.state === 'draining') return { allowed: false, code: 'family_draining', reason: `${family.family_id} 正在等待在途执行结算并退役，禁止新交付` }
  if (family.state === 'cleaning_credentials') return { allowed: false, code: 'family_cleaning', reason: `${family.family_id} 正在清除凭据，禁止派工` }
  if (family.state === 'removed') return { allowed: false, code: 'family_removed', reason: `${family.family_id} 已从运行时移除，重新添加并登录后才可派工` }
  return undefined
}

function findAccountByExecutor(store: CoreStore, familyId: string, executorId: string): CliAccountRecord | undefined {
  return store.list('cli_accounts').find(a => a.family_id === familyId && a.executor_id === executorId)
}

export function accountIdOfExecutor(familyId: string, executorId: string): string {
  if (executorId === familyId) return 'default'
  if (executorId.startsWith(`${familyId}-`)) return executorId.slice(familyId.length + 1)
  return executorId
}
