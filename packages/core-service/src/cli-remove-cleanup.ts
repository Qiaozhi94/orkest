/**
 * F055（FR-004 / F055-CODE-009）：家族移除的逐账号凭据清除、最终只读复检与落盘 removed。
 * 拆分自 `cli-remove-flow.ts` 以保持各模块职责单一且低于单文件行数上限。
 */

import type { CredentialCleanupEntryView, CredentialVerifyResult } from '@qiaozhi/orkest-contracts'
import type { CliLifecycleRecord, CliOperationRecord } from '@qiaozhi/orkest-core-storage'

import { syncCliManifest } from './cli-manifest.ts'
import type { RemoveActionResult, RemoveFlowDeps } from './cli-remove-flow.ts'

export async function executeCleanupInQueue(
  deps: RemoveFlowDeps,
  family: CliLifecycleRecord,
  op: CliOperationRecord,
): Promise<RemoveActionResult> {
  const at = deps.now()
  let curFamily: CliLifecycleRecord = family.state === 'cleaning_credentials'
    ? family
    : { ...family, state: 'cleaning_credentials', revision: family.revision + 1, updated_at: at }
  if (family.state !== 'cleaning_credentials') {
    await deps.store.put('cli_lifecycle', curFamily)
    await syncCliManifest(deps.store, deps.now)
  }

  let curOp: CliOperationRecord = { ...op, stage: 'cleaning', updated_at: at }
  await deps.store.put('cli_operations', curOp)

  const bindings = curOp.target_bindings ?? []
  const byAccount = new Map(deps.store.list('cli_accounts').filter(a => a.family_id === family.family_id).map(a => [a.account_id, a]))
  type CleanupEntry = NonNullable<CliOperationRecord['cleanup_results']>[number]
  const results = new Map<string, CleanupEntry>((curOp.cleanup_results ?? []).map(r => [r.account_id, r]))
  /** F055-CODE-009 R5：单调保留已退出历史，任何复查/最终复检覆盖结果均绝不抹除 ever_verified_signed_out。 */
  const setResult = (entry: CleanupEntry): void => {
    const prev = results.get(entry.account_id)
    const everVerified = prev?.ever_verified_signed_out === true
      || prev?.outcome === 'verified_signed_out'
      || entry.ever_verified_signed_out === true
      || entry.outcome === 'verified_signed_out'
    results.set(entry.account_id, everVerified ? { ...entry, ever_verified_signed_out: true } : entry)
  }

  // F055-CODE-009 R3/R4：任何在本操作下曾经达到过 verified_signed_out 的目标账号永久限制为只读复查：
  // - 复查返回 signed_in / target_changed → 立即判 target_changed 并中止，绝不再撤销；
  // - 复查返回 unknown / 超时等未决结果 → 保留 ever_verified_signed_out: true 并跳过副作用撤销，暂停本轮等待后续只读复查。
  const readonlyOnlyAccounts = new Set<string>()
  let abortedByTargetChanged = false
  let hasUnverifiedReadonly = false
  for (const target of bindings) {
    const prev = results.get(target.account_id)
    if (prev?.outcome !== 'verified_signed_out' && prev?.ever_verified_signed_out !== true) continue
    readonlyOnlyAccounts.add(target.account_id)
    const acc = byAccount.get(target.account_id)
    const liveStamp = acc === undefined ? undefined : (deps.cleaner?.readBindingStamp === undefined ? acc.binding_stamp : (await deps.cleaner.readBindingStamp(acc)) ?? acc.binding_stamp)
    if (acc === undefined || (target.binding_stamp !== undefined && liveStamp !== target.binding_stamp)) {
      setResult({
        account_id: target.account_id, executor_id: target.executor_id, profile_name: target.profile_name,
        outcome: 'target_changed', reason: '续办前只读复查发现已完成账号绑定已变化，原确认已失效，请重新预览确认',
        ...(liveStamp === undefined ? {} : { binding_stamp: liveStamp }), ever_verified_signed_out: true, checked_at: deps.now(),
      })
      abortedByTargetChanged = true
      continue
    }
    if (deps.cleaner?.verifySignedOutOnly !== undefined) {
      const recheck = await deps.cleaner.verifySignedOutOnly(acc, { familyId: family.family_id, opId: curOp.op_id, generation: curOp.generation, ...(target.binding_stamp === undefined ? {} : { expectedStamp: target.binding_stamp }) })
      if (recheck.outcome === 'verified_signed_out') {
        setResult({
          account_id: target.account_id, executor_id: target.executor_id, profile_name: target.profile_name,
          outcome: 'verified_signed_out', reason: recheck.reason,
          ...(recheck.bindingStamp === undefined ? {} : { binding_stamp: recheck.bindingStamp }), ever_verified_signed_out: true, checked_at: recheck.checkedAt,
        })
      } else {
        const isReloginOrChange = recheck.outcome === 'signed_in' || recheck.outcome === 'target_changed'
        setResult({
          account_id: target.account_id, executor_id: target.executor_id, profile_name: target.profile_name,
          outcome: isReloginOrChange ? 'target_changed' : recheck.outcome,
          reason: recheck.outcome === 'signed_in'
            ? '续办前只读复查发现已退出账号重新登录，原确认已失效，已停止撤销，请重新预览并确认'
            : recheck.reason,
          ...(recheck.manualSteps === undefined ? {} : { manual_steps: recheck.manualSteps }),
          ever_verified_signed_out: true,
          checked_at: recheck.checkedAt,
        })
        if (isReloginOrChange) abortedByTargetChanged = true
        else hasUnverifiedReadonly = true
      }
    }
  }
  if (abortedByTargetChanged || hasUnverifiedReadonly) {
    curOp = { ...curOp, cleanup_results: [...results.values()], updated_at: deps.now() }
    await deps.store.put('cli_operations', curOp)
  }

  for (const target of bindings) {
    if (abortedByTargetChanged || hasUnverifiedReadonly) break
    if (readonlyOnlyAccounts.has(target.account_id)) continue
    const acc = byAccount.get(target.account_id)
    if (acc === undefined) {
      setResult({ account_id: target.account_id, executor_id: target.executor_id, profile_name: target.profile_name, outcome: 'target_changed', reason: '目标账号记录已变化，需要重新预览确认', checked_at: deps.now() })
      abortedByTargetChanged = true
      continue
    }
    const liveStamp = deps.cleaner?.readBindingStamp === undefined ? acc.binding_stamp : (await deps.cleaner.readBindingStamp(acc)) ?? acc.binding_stamp
    if (target.binding_stamp !== undefined && liveStamp !== target.binding_stamp) {
      setResult({
        account_id: target.account_id, executor_id: target.executor_id, profile_name: target.profile_name,
        outcome: 'target_changed', reason: '目标账号登录绑定已发生变化，已停止清除，请重新核对', ...(liveStamp === undefined ? {} : { binding_stamp: liveStamp }), checked_at: deps.now(),
      })
      curOp = { ...curOp, cleanup_results: [...results.values()], updated_at: deps.now() }
      await deps.store.put('cli_operations', curOp)
      abortedByTargetChanged = true
      continue
    }
    const verified: CredentialVerifyResult = deps.cleaner === undefined
      ? { outcome: 'manual_required', reason: '当前未配置该执行器的自动凭据撤销器，请按指引人工登出后点击复查', checkedAt: deps.now() }
      : await deps.cleaner.revokeAndVerify(acc, { familyId: family.family_id, opId: curOp.op_id, generation: curOp.generation, ...(target.binding_stamp === undefined ? {} : { expectedStamp: target.binding_stamp }) })
    setResult({
      account_id: target.account_id,
      executor_id: target.executor_id,
      profile_name: target.profile_name,
      outcome: verified.outcome,
      reason: verified.reason,
      ...(verified.manualSteps === undefined ? {} : { manual_steps: verified.manualSteps }),
      ...(verified.bindingStamp === undefined ? {} : { binding_stamp: verified.bindingStamp }),
      checked_at: verified.checkedAt,
    })
    curOp = { ...curOp, cleanup_results: [...results.values()], updated_at: deps.now() }
    await deps.store.put('cli_operations', curOp)
    if (verified.outcome === 'target_changed') abortedByTargetChanged = true
  }

  // F055-CODE-009：标 removed 之前对全部目标账号做一次最终只读复检
  if (bindings.every(b => results.get(b.account_id)?.outcome === 'verified_signed_out')) {
    const latestByAccount = new Map(deps.store.list('cli_accounts').filter(a => a.family_id === family.family_id).map(a => [a.account_id, a]))
    for (const target of bindings) {
      const acc = latestByAccount.get(target.account_id)
      const liveStamp = acc === undefined ? undefined : (deps.cleaner?.readBindingStamp === undefined ? acc.binding_stamp : (await deps.cleaner.readBindingStamp(acc)) ?? acc.binding_stamp)
      if (acc === undefined || (target.binding_stamp !== undefined && liveStamp !== target.binding_stamp)) {
        setResult({
          account_id: target.account_id, executor_id: target.executor_id, profile_name: target.profile_name,
          outcome: 'target_changed', reason: '最终复检发现目标账号绑定已变化，已暂停标记移除，请重新预览确认', ...(liveStamp === undefined ? {} : { binding_stamp: liveStamp }), checked_at: deps.now(),
        })
        continue
      }
      if (deps.cleaner?.verifySignedOutOnly !== undefined) {
        const recheck = await deps.cleaner.verifySignedOutOnly(acc, { familyId: family.family_id, opId: curOp.op_id, generation: curOp.generation, ...(target.binding_stamp === undefined ? {} : { expectedStamp: target.binding_stamp }) })
        if (recheck.outcome !== 'verified_signed_out') {
          // F055-CODE-009：已验证登出的账号在最终复检中重新变为 signed_in，视为目标范围变化并使旧确认失效；无论何种结果均保留已退出历史
          const outcome = recheck.outcome === 'signed_in' ? 'target_changed' : recheck.outcome
          const reason = recheck.outcome === 'signed_in'
            ? '最终复检发现账号在清理期间重新登录，原确认已失效，请重新预览并确认'
            : recheck.reason
          setResult({
            account_id: target.account_id, executor_id: target.executor_id, profile_name: target.profile_name,
            outcome, reason, ...(recheck.manualSteps === undefined ? {} : { manual_steps: recheck.manualSteps }), checked_at: recheck.checkedAt,
          })
        }
      }
    }
    curOp = { ...curOp, cleanup_results: [...results.values()], updated_at: deps.now() }
    await deps.store.put('cli_operations', curOp)
  }

  const allEntries = [...results.values()]
  const allVerified = bindings.every(b => results.get(b.account_id)?.outcome === 'verified_signed_out')
  const cleanupViews: readonly CredentialCleanupEntryView[] = allEntries.map(e => ({
    accountId: e.account_id, executorId: e.executor_id, profileName: e.profile_name,
    outcome: e.outcome, reason: e.reason, ...(e.manual_steps === undefined ? {} : { manualSteps: e.manual_steps }), checkedAt: e.checked_at,
  }))

  if (!allVerified) {
    const hasManual = allEntries.some(e => e.outcome === 'manual_required')
    const hasChanged = allEntries.some(e => e.outcome === 'target_changed')
    curOp = { ...curOp, stage: hasManual ? 'manual_required' : 'failed', error: hasChanged ? '目标绑定已变化，需要重新预览确认' : '尚有账号未获得肯定退出证据', updated_at: deps.now() }
    await deps.store.put('cli_operations', curOp)
    return { ok: false, code: hasChanged ? 'target_changed' : (hasManual ? 'manual_required' : 'cleanup_incomplete'), reason: curOp.error, family: curFamily, op: curOp, cleanupResults: cleanupViews }
  }

  curFamily = { family_id: family.family_id, state: 'removed', generation: family.generation, revision: curFamily.revision + 1, updated_at: deps.now() }
  await deps.store.put('cli_lifecycle', curFamily)
  await syncCliManifest(deps.store, deps.now)
  curOp = { ...curOp, stage: 'completed', result_summary: 'all_verified_signed_out', updated_at: deps.now() }
  await deps.store.put('cli_operations', curOp)
  return { ok: true, family: curFamily, op: curOp, cleanupResults: cleanupViews }
}
