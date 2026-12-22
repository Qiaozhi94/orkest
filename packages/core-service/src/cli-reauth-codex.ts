/**
 * F055-CODE-006 R5 / F055-CODE-020：Codex 受管设备登录的尝试账本与防重放解锁协调器。
 * - 每次 `begin` 绑定发起时的账号、实时绑定戳与家族代次；
 * - 同一 `attemptId` 在当前代次串行核验，仅在解锁成功落盘后才标记 `consumed = true`；
 * - 短暂探针失败时保留同代次受限重试能力（既支持重查 `status`，也支持同代次 `verifyAccountReauth` 重试）；
 * - 已成功消费或已跨代 / 换绑的回执立即作废，绝不可跨代重放。
 */

import type { CodexLoginReply, CodexLoginRequest, ExecutorService } from '@qiaozhi/orkest-contracts'

import { accountIdOfExecutor } from './cli-admission.ts'
import type { CliLifecycleService } from './cli-lifecycle-service.ts'

interface ManagedCodexLoginAttempt {
  readonly attemptId: string
  readonly owner: string
  readonly accountId: string
  readonly executorId: string
  readonly generation: number
  readonly bindingStamp?: string
  completed: boolean
  consumed: boolean
  inFlight?: Promise<void>
}

const codexLoginAttemptsByService = new WeakMap<CliLifecycleService, Map<string, ManagedCodexLoginAttempt>>()

function attemptsOf(cliLifecycle: CliLifecycleService): Map<string, ManagedCodexLoginAttempt> {
  let map = codexLoginAttemptsByService.get(cliLifecycle)
  if (map === undefined) {
    map = new Map()
    codexLoginAttemptsByService.set(cliLifecycle, map)
  }
  return map
}

async function verifyAttemptSerially(
  cliLifecycle: CliLifecycleService,
  tracked: ManagedCodexLoginAttempt,
): Promise<void> {
  if (tracked.consumed) return
  if (tracked.inFlight !== undefined) {
    await tracked.inFlight
    return
  }
  const run = (async () => {
    if (tracked.consumed) return
    const res = await cliLifecycle.verifyAndUnlockAccountReauth({
      familyId: 'codex',
      accountId: tracked.accountId,
      generation: tracked.generation,
      ...(tracked.bindingStamp === undefined ? {} : { expectedBindingStamp: tracked.bindingStamp }),
      freshAuthProof: `codex-attempt:${tracked.attemptId}:g${tracked.generation}`,
    }).catch(() => ({ ok: false as const, code: 'auth_probe_unavailable' }))
    if (res.ok) {
      tracked.consumed = true
    } else if (res.code === 'stale_auth_evidence' || res.code === 'binding_mismatch') {
      // 已跨代或绑定已漂移，永久作废该尝试，绝不留作跨代重放
      tracked.consumed = true
    }
    // 短暂失败（auth_not_verified / auth_probe_unavailable 等）保留 consumed=false，供同代次重试
  })()
  tracked.inFlight = run
  try {
    await run
  } finally {
    if (tracked.inFlight === run) tracked.inFlight = undefined
  }
}

/** F055-CODE-020：为同代次短暂探针失败后通过独立核验重试的场景，查找未消费且严格匹配账号/代次/绑定戳的已成功回执。 */
export function findPendingCodexProof(
  cliLifecycle: CliLifecycleService,
  input: { readonly accountId: string; readonly generation: number; readonly bindingStamp?: string },
): { readonly proof: string; readonly markConsumed: () => void } | undefined {
  const attempts = codexLoginAttemptsByService.get(cliLifecycle)
  if (attempts === undefined) return undefined
  for (const a of attempts.values()) {
    if (!a.completed || a.consumed) continue
    if (a.accountId !== input.accountId || a.generation !== input.generation) continue
    if (a.bindingStamp !== undefined && input.bindingStamp !== undefined && a.bindingStamp !== input.bindingStamp) continue
    return {
      proof: `codex-attempt:${a.attemptId}:g${a.generation}`,
      markConsumed: () => { a.consumed = true },
    }
  }
  return undefined
}

export async function runCodexLoginWithReauth(
  cliLifecycle: CliLifecycleService,
  executors: ExecutorService,
  request: CodexLoginRequest,
  owner: string,
  signal?: AbortSignal,
): Promise<CodexLoginReply> {
  const accountId = accountIdOfExecutor('codex', request.executorId)
  const attempts = attemptsOf(cliLifecycle)
  let initiatedGen: number | undefined
  let initiatedStamp: string | undefined
  if (request.kind === 'begin') {
    const started = await cliLifecycle.beginAccountReauth({ familyId: 'codex', accountId }).catch(() => undefined)
    if (started !== undefined && started.ok) {
      initiatedGen = started.generation
      initiatedStamp = started.bindingStamp
    } else {
      const fam = cliLifecycle.snapshot().families.find(f => f.familyId === 'codex')
      const acc = fam?.accounts.find(a => a.accountId === accountId)
      initiatedGen = acc?.reauthGeneration ?? fam?.generation ?? 1
    }
  }

  const reply = await (executors.codexLogin?.(request, owner, signal) ?? Promise.resolve({ kind: 'failed' as const, reason: 'Codex 登录服务不可用' }))
  if (request.kind === 'cancel' && 'attemptId' in request) {
    const prev = attempts.get(request.attemptId)
    if (prev !== undefined) prev.consumed = true
    attempts.delete(request.attemptId)
    return reply
  }
  if (request.kind === 'begin' && reply.kind === 'challenge') {
    attempts.set(reply.attemptId, {
      attemptId: reply.attemptId,
      owner,
      accountId,
      executorId: request.executorId,
      generation: initiatedGen ?? 1,
      ...(initiatedStamp === undefined ? {} : { bindingStamp: initiatedStamp }),
      completed: false,
      consumed: false,
    })
    return reply
  }
  if (reply.kind === 'complete') {
    if (request.kind === 'begin' && initiatedGen !== undefined) {
      const instantId = `begin-${Date.now()}`
      const tracked: ManagedCodexLoginAttempt = {
        attemptId: instantId,
        owner,
        accountId,
        executorId: request.executorId,
        generation: initiatedGen,
        ...(initiatedStamp === undefined ? {} : { bindingStamp: initiatedStamp }),
        completed: true,
        consumed: false,
      }
      attempts.set(instantId, tracked)
      await verifyAttemptSerially(cliLifecycle, tracked)
      return reply
    }
    if (request.kind === 'status' && 'attemptId' in request) {
      const tracked = attempts.get(request.attemptId)
      if (tracked !== undefined && !tracked.consumed && tracked.owner === owner && tracked.executorId === request.executorId) {
        tracked.completed = true
        await verifyAttemptSerially(cliLifecycle, tracked)
      }
    }
  }
  return reply
}
