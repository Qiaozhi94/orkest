/**
 * F055（F055-CODE-010）：接入/改路径操作的两阶段提交与启动恢复。
 * 拆分自 `cli-attach-flow.ts` 以保持各模块职责清晰且远低于单文件行数上限。
 */

import { cliAccountRecordIdOf } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord, CliLifecycleRecord, CliOperationRecord, CoreStore } from '@qiaozhi/orkest-core-storage'

import type { NamespaceWriteSpec, SettingsBridgePort } from './cli-attach-flow.ts'
import { readFieldPath } from './cli-host-bridge.ts'
import { syncCliManifest } from './cli-manifest.ts'

/**
 * 幂等执行 `committing` 阶段：
 * 1. 先落盘受管账号状态（加回必须先把全部旧账号置 requires_reauth，再开放家族 attached）；
 * 2. 再写 `cli_lifecycle`；
 * 3. 再同步 `cli_manifest`（绝不让清单指向缺失行）；
 * 4. 最后将 `cli_operations` 标为 `completed` 并冻结原回执快照 `result_family_snapshot`。
 */
export async function commitAttachOperation(
  store: CoreStore,
  op: CliOperationRecord,
  now: () => string,
  readAuthBaselineRev?: (account: CliAccountRecord) => number | undefined,
): Promise<{ readonly family: CliLifecycleRecord; readonly op: CliOperationRecord }> {
  const cur = store.get('cli_lifecycle', op.family_id)
  if (op.kind === 'attach') {
    const existingAccounts = store.list('cli_accounts').filter(a => a.family_id === op.family_id)
    if (op.is_reattach === true && existingAccounts.length > 0) {
      for (const acc of existingAccounts) {
        if (acc.requires_reauth && acc.reauth_generation === op.generation) continue
        const at = now()
        const baselineRev = readAuthBaselineRev?.(acc)
        const nextAcc: CliAccountRecord = {
          ...acc,
          requires_reauth: true,
          reauth_generation: op.generation,
          reauth_required_at: at,
          ...(baselineRev === undefined ? {} : { reauth_baseline_auth_rev: baselineRev }),
          updated_at: at,
        }
        await store.put('cli_accounts', nextAcc)
      }
    } else if (existingAccounts.length === 0 && op.planned_account !== undefined) {
      const p = op.planned_account
      await store.put('cli_accounts', {
        record_id: cliAccountRecordIdOf(op.family_id, p.account_id),
        family_id: op.family_id,
        account_id: p.account_id,
        executor_id: p.executor_id,
        profile_name: p.profile_name,
        ...(p.deployment === undefined ? {} : { deployment: p.deployment }),
        requires_reauth: op.is_reattach === true,
        ...(op.is_reattach === true ? { reauth_generation: op.generation } : {}),
        updated_at: now(),
      })
    }
  }

  // F055-CODE-015：edit_path 必须保留家族原生命周期状态（如 disabled），只有显式启用或 attach 才置为 attached
  const nextState = op.kind === 'edit_path' ? (cur?.state ?? op.previous_family_state ?? 'attached') : 'attached'
  const nextRevision = cur !== undefined && cur.state === nextState && cur.generation === op.generation && cur.revision > op.expected_revision
    ? cur.revision
    : (cur?.revision ?? op.expected_revision) + 1
  const nextFamily: CliLifecycleRecord = {
    family_id: op.family_id,
    state: nextState,
    generation: op.generation,
    revision: nextRevision,
    updated_at: now(),
  }
  await store.put('cli_lifecycle', nextFamily)
  await syncCliManifest(store, now)

  const doneOp: CliOperationRecord = {
    ...op,
    stage: 'completed',
    result_family_snapshot: nextFamily,
    result_summary: `${op.family_id}@g${op.generation}r${nextFamily.revision}`,
    updated_at: now(),
  }
  await store.put('cli_operations', doneOp)
  return { family: nextFamily, op: doneOp }
}

function parseOptionalJson(raw: string | undefined): unknown {
  if (raw === undefined) return undefined
  try { return JSON.parse(raw) } catch { return undefined }
}

function sameJsonValue(actual: unknown, expectedJson: string | undefined): boolean {
  if (expectedJson === undefined) return actual === undefined
  return JSON.stringify(actual) === expectedJson
}

async function recoverWritingSettingsOp(
  store: CoreStore,
  op: CliOperationRecord,
  now: () => string,
  settings?: SettingsBridgePort,
): Promise<void> {
  const plans = op.namespace_plans ?? []
  if (plans.length === 0) {
    await store.put('cli_operations', {
      ...op,
      stage: 'failed',
      error: '启动恢复：操作在写入设置阶段中断（无设置写入项）',
      updated_at: now(),
    })
    return
  }
  if (settings === undefined) {
    await store.put('cli_operations', {
      ...op,
      stage: 'manual_required',
      error: '启动恢复：操作在写入宿主设置阶段中断且当前无法访问设置服务，已暂停该家族准入，请核对宿主配置后恢复',
      updated_at: now(),
    })
    return
  }

  let allSafeRecovered = true
  for (let i = plans.length - 1; i >= 0; i--) {
    const plan = plans[i]!
    if (plan.field === undefined) {
      allSafeRecovered = false
      break
    }
    const cur = await settings.readRevision(plan.namespace).catch(() => undefined)
    if (cur === undefined) {
      allSafeRecovered = false
      break
    }
    const actual = readFieldPath(cur.values, plan.field)
    const isAtPrevious = sameJsonValue(actual, plan.previous_value_json)
    if (isAtPrevious) {
      continue
    }
    const isAtPlanned = sameJsonValue(actual, plan.planned_value_json)
    const expectedWrittenRev = plan.written_revision ?? (plan.baseline_revision === undefined ? undefined : plan.baseline_revision + 1)
    if (!isAtPlanned || (expectedWrittenRev !== undefined && cur.revision !== expectedWrittenRev)) {
      allSafeRecovered = false
      break
    }
    const prevValue = parseOptionalJson(plan.previous_value_json)
    const rollback = await settings.writeField(plan.namespace, plan.field, prevValue, cur.revision).catch(() => ({ ok: false as const, code: 'unavailable', reason: '补偿写入异常' }))
    if (!rollback.ok) {
      allSafeRecovered = false
      break
    }
    const after = await settings.readRevision(plan.namespace).catch(() => undefined)
    if (after === undefined || !sameJsonValue(readFieldPath(after.values, plan.field), plan.previous_value_json)) {
      allSafeRecovered = false
      break
    }
  }

  if (allSafeRecovered) {
    await store.put('cli_operations', {
      ...op,
      stage: 'failed',
      error: '启动恢复：写入宿主设置阶段中断，已按修订回读并安全补偿恢复原配置',
      updated_at: now(),
    })
    return
  }

  await store.put('cli_operations', {
    ...op,
    stage: 'manual_required',
    error: '启动恢复：宿主设置可能已发生部分写入且无法自动安全补偿，已保持拒派，请人工核实宿主配置后处理',
    updated_at: now(),
  })
}

/** F055-CODE-010 R3：条件 CAS 回滚已确认写入的命名空间并逐项回读验证已还原原值；任一项无法证实还原均返回 false。 */
export async function compensateWrites(
  settings: SettingsBridgePort,
  applied: readonly { readonly spec: NamespaceWriteSpec; readonly prevValue: unknown; readonly writtenRev: number }[],
): Promise<boolean> {
  let allRestored = true
  for (let i = applied.length - 1; i >= 0; i--) {
    const item = applied[i]!
    const current = await settings.readRevision(item.spec.namespace).catch(() => undefined)
    if (current === undefined) { allRestored = false; continue }
    const expectedPrevJson = item.prevValue === undefined ? undefined : JSON.stringify(item.prevValue)
    const expectedPlannedJson = item.spec.value === undefined ? undefined : JSON.stringify(item.spec.value)
    const curVal = readFieldPath(current.values, item.spec.field)
    if (sameJsonValue(curVal, expectedPrevJson)) continue
    // F055-CODE-010 R5：必须同时验证当前修订等于本次写入修订且当前值等于本次计划值，严禁覆盖第三方客户端写入的新设置
    if (current.revision !== item.writtenRev || !sameJsonValue(curVal, expectedPlannedJson)) {
      allRestored = false
      continue
    }
    const res = await settings.writeField(item.spec.namespace, item.spec.field, item.prevValue, item.writtenRev).catch(() => ({ ok: false as const, code: 'unavailable', reason: '补偿异常' }))
    if (!res.ok) { allRestored = false; continue }
    const after = await settings.readRevision(item.spec.namespace).catch(() => undefined)
    const afterVal = after === undefined ? undefined : readFieldPath(after.values, item.spec.field)
    if (after === undefined || !sameJsonValue(afterVal, expectedPrevJson)) {
      allRestored = false
    }
  }
  return allRestored
}

/** F055-CODE-010 R4：区分明确拒写与写入结果未知；对当前失败项回读核查，必要时按修订安全补偿，证据不足返回 false。 */
export async function verifyOrCompensateFailedWrite(
  settings: SettingsBridgePort,
  spec: NamespaceWriteSpec,
  prevValue: unknown,
  expectedRev: number,
  failCode: string,
): Promise<boolean> {
  if (failCode === 'config_locked' || failCode === 'unavailable') return true
  const prevJson = prevValue === undefined ? undefined : JSON.stringify(prevValue)
  const plannedJson = spec.value === undefined ? undefined : JSON.stringify(spec.value)
  const cur = await settings.readRevision(spec.namespace).catch(() => undefined)
  if (cur === undefined) {
    return failCode !== 'write_outcome_unknown'
  }
  const actual = readFieldPath(cur.values, spec.field)
  if (sameJsonValue(actual, prevJson)) return true
  if (failCode === 'revision_conflict') return true
  if (sameJsonValue(actual, plannedJson) && cur.revision === expectedRev + 1) {
    return compensateWrites(settings, [{ spec, prevValue, writtenRev: cur.revision }])
  }
  return false
}

/** F055-CODE-017：在线定向恢复单个待人工补偿操作（须在目标家族串行队列内调用，入队后重读阶段绝不碰活跃编辑）。 */
export async function recoverSingleManualAttachOp(
  store: CoreStore,
  opId: string,
  now: () => string,
  settings?: SettingsBridgePort,
): Promise<void> {
  const latest = store.get('cli_operations', opId)
  if (latest === undefined) return
  if (latest.kind !== 'attach' && latest.kind !== 'edit_path') return
  if (latest.stage !== 'manual_required') return
  await recoverWritingSettingsOp(store, latest, now, settings)
}

/** F055-CODE-010：仅用于启动恢复（bootstrap）时处理上次进程中断的 writing_settings/committing/manual_required 事务。 */
export async function recoverPendingAttachOps(
  store: CoreStore,
  now: () => string,
  settings?: SettingsBridgePort,
  readAuthBaselineRev?: (account: CliAccountRecord) => number | undefined,
): Promise<void> {
  const pending = store.list('cli_operations')
    .filter(op => (op.kind === 'attach' || op.kind === 'edit_path') && (op.stage === 'writing_settings' || op.stage === 'committing' || op.stage === 'manual_required'))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))

  for (const op of pending) {
    if (op.stage === 'writing_settings' || op.stage === 'manual_required') {
      await recoverWritingSettingsOp(store, op, now, settings)
      continue
    }
    await commitAttachOperation(store, op, now, readAuthBaselineRev)
  }
}
