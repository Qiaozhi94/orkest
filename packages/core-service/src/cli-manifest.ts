/**
 * F055（DR-001 / §3 / §5；F055-CODE-008）：CLI 管理清单初始化、受管限制索引与损坏恢复。
 *
 * 规则：
 * - 只有可证明尚未启用 F055 管理的旧 profile（无 manifest 且无任何 lifecycle/accounts/operations 行）才执行一次性导入；
 * - manifest 同步记录受管家族、受管账号、受限家族状态与待重登账号索引及校验和；
 * - 任一受管家族或待重登账号行缺失、损坏或校验和失配时冻结全部准入；
 * - 恢复入口绝不从索引抹除缺失的受管限制，对缺失家族按原受限态（默认 disabled）fail-closed 重建，对缺失待重登账号重建 `requires_reauth: true`。
 */

import { createHash } from 'node:crypto'

import { cliAccountRecordIdOf } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord, CliLifecycleRecord, CliManifestRecord, CoreStore } from '@qiaozhi/orkest-core-storage'

export const MANIFEST_ID = 'default'
export const MANIFEST_VERSION = 1

export interface InitialAccountSeed {
  readonly familyId: string
  readonly accountId: string
  readonly executorId: string
  readonly profileName: string
  readonly deployment?: 'cloud' | 'local'
  readonly bindingDir?: string
  readonly bindingStamp?: string
}

export interface ManifestBootstrapDeps {
  readonly store: CoreStore
  readonly now: () => string
  readonly initialFamilies?: readonly string[]
  readonly initialAccounts?: readonly InitialAccountSeed[]
}

export type ManifestStatusResult =
  | { readonly status: 'ready'; readonly manifest: CliManifestRecord }
  | { readonly status: 'corrupted'; readonly error: string }

interface ChecksumExtras {
  readonly managedAccounts?: readonly string[]
  readonly restrictedFamilies?: NonNullable<CliManifestRecord['restricted_families']>
  readonly reauthAccounts?: NonNullable<CliManifestRecord['reauth_accounts']>
}

/** 按受管家族、账号与限制索引计算确定性校验和（兼容旧清单无扩展字段时的校验和）。 */
export function manifestChecksumOf(managedFamilies: readonly string[], version: number, extras?: ChecksumExtras): string {
  const fams = [...new Set(managedFamilies)].sort()
  const base = `f055-manifest:v${version}:${fams.join(',')}`
  const accs = [...new Set(extras?.managedAccounts ?? [])].sort()
  const rfams = [...(extras?.restrictedFamilies ?? [])].sort((a, b) => a.family_id.localeCompare(b.family_id)).map(r => `${r.family_id}:${r.state}@${r.generation}`)
  const raccs = [...(extras?.reauthAccounts ?? [])].sort((a, b) => a.record_id.localeCompare(b.record_id)).map(r => `${r.record_id}:${r.executor_id}@${r.generation}`)
  const payload = accs.length === 0 && rfams.length === 0 && raccs.length === 0
    ? base
    : `${base}|acc=${accs.join(',')}|rf=${rfams.join(',')}|ra=${raccs.join(',')}`
  return createHash('sha256').update(payload).digest('hex').slice(0, 24)
}

function buildManifestFromStore(store: CoreStore, now: () => string, extraFamilies: readonly string[] = [], unlockingId?: string): CliManifestRecord {
  const cur = store.get('cli_manifest', MANIFEST_ID)
  const lifecycles = store.list('cli_lifecycle')
  const accounts = store.list('cli_accounts')
  const managedFamilies = [...new Set([...lifecycles.map(l => l.family_id), ...extraFamilies])].sort()
  const managedAccounts = [...new Set(accounts.map(a => a.record_id))].sort()
  const restrictedFamilies = lifecycles
    .filter(l => l.state !== 'attached')
    .map(l => ({ family_id: l.family_id, state: l.state, generation: l.generation }))
    .sort((a, b) => a.family_id.localeCompare(b.family_id))
  const reauthAccounts = accounts
    .filter(a => a.requires_reauth && a.record_id !== unlockingId)
    .map(a => ({ record_id: a.record_id, family_id: a.family_id, account_id: a.account_id, executor_id: a.executor_id, generation: a.reauth_generation ?? 1 }))
    .sort((a, b) => a.record_id.localeCompare(b.record_id))
  return {
    manifest_id: MANIFEST_ID,
    initialized: true,
    managed_families: managedFamilies,
    managed_accounts: managedAccounts,
    restricted_families: restrictedFamilies,
    reauth_accounts: reauthAccounts,
    ...(cur?.migrated_at === undefined ? {} : { migrated_at: cur.migrated_at }),
    version: MANIFEST_VERSION,
    checksum: manifestChecksumOf(managedFamilies, MANIFEST_VERSION, { managedAccounts, restrictedFamilies, reauthAccounts }),
    updated_at: now(),
  }
}

/** 启动前加载并校验清单；返回 `corrupted` 时调用方必须冻结全部准入。 */
export async function bootstrapCliManifest(deps: ManifestBootstrapDeps): Promise<ManifestStatusResult> {
  const existing = deps.store.get('cli_manifest', MANIFEST_ID)
  const lifecycles = deps.store.list('cli_lifecycle')
  const accounts = deps.store.list('cli_accounts')
  const ops = deps.store.list('cli_operations')

  if (existing !== undefined) {
    return verifyManifestIntegrity(existing, lifecycles, accounts)
  }

  // F055-CODE-008：已存在受管记录但初始化清单标记缺失，无法证明未发生损坏或限制丢失，一律冻结准入
  if (lifecycles.length > 0 || accounts.length > 0 || ops.length > 0) {
    return { status: 'corrupted', error: '受管 CLI 初始化清单标记缺失，无法验证受管状态完整性，已冻结派工准入，请先执行诊断恢复' }
  }

  // 可证明从未启用 F055 的旧 profile：先完整写家族与账号快照，最后写 manifest 标记
  const families = [...new Set([...(deps.initialFamilies ?? []), ...(deps.initialAccounts ?? []).map(a => a.familyId)])].sort()
  const at = deps.now()
  for (const familyId of families) {
    const row: CliLifecycleRecord = { family_id: familyId, state: 'attached', generation: 1, revision: 1, updated_at: at }
    await deps.store.put('cli_lifecycle', row)
  }
  for (const seed of deps.initialAccounts ?? []) {
    const rec: CliAccountRecord = {
      record_id: cliAccountRecordIdOf(seed.familyId, seed.accountId),
      family_id: seed.familyId,
      account_id: seed.accountId,
      executor_id: seed.executorId,
      profile_name: seed.profileName,
      ...(seed.deployment === undefined ? {} : { deployment: seed.deployment }),
      ...(seed.bindingDir === undefined ? {} : { binding_dir: seed.bindingDir }),
      ...(seed.bindingStamp === undefined ? {} : { binding_stamp: seed.bindingStamp }),
      requires_reauth: false,
      updated_at: at,
    }
    await deps.store.put('cli_accounts', rec)
  }

  const manifest: CliManifestRecord = { ...buildManifestFromStore(deps.store, () => at), migrated_at: at }
  await deps.store.put('cli_manifest', manifest)
  return { status: 'ready', manifest }
}

/** 校验 manifest 完整性（受管家族、受管账号、受限家族与待重登账号任一缺失/篡改即判 corrupted）。 */
export function verifyManifestIntegrity(
  manifest: CliManifestRecord,
  lifecycles: readonly CliLifecycleRecord[],
  accounts: readonly CliAccountRecord[] = [],
): ManifestStatusResult {
  if (!manifest.initialized) {
    return { status: 'corrupted', error: 'CLI 管理清单尚未完成初始化，已冻结准入，请执行恢复' }
  }
  const expected = manifestChecksumOf(manifest.managed_families, manifest.version, {
    ...(manifest.managed_accounts === undefined ? {} : { managedAccounts: manifest.managed_accounts }),
    ...(manifest.restricted_families === undefined ? {} : { restrictedFamilies: manifest.restricted_families }),
    ...(manifest.reauth_accounts === undefined ? {} : { reauthAccounts: manifest.reauth_accounts }),
  })
  if (manifest.checksum !== expected) {
    return { status: 'corrupted', error: 'CLI 管理清单校验和不匹配，记录可能已损坏，已冻结准入' }
  }
  const byFamily = new Map(lifecycles.map(l => [l.family_id, l]))
  const missingFamilies = manifest.managed_families.filter(f => !byFamily.has(f))
  if (missingFamilies.length > 0) {
    return { status: 'corrupted', error: `受管家族记录缺失（${missingFamilies.join('、')}），已冻结准入，请执行诊断恢复` }
  }
  const byAccount = new Map(accounts.map(a => [a.record_id, a]))
  const missingAccounts = (manifest.managed_accounts ?? []).filter(id => !byAccount.has(id))
  if (missingAccounts.length > 0) {
    return { status: 'corrupted', error: `受管账号记录缺失（${missingAccounts.join('、')}），已冻结准入，请执行诊断恢复` }
  }
  for (const r of manifest.restricted_families ?? []) {
    const row = byFamily.get(r.family_id)
    if (row === undefined || row.state === 'attached') {
      return { status: 'corrupted', error: `受限家族 ${r.family_id} 状态与清单不一致，已冻结准入` }
    }
  }
  for (const r of manifest.reauth_accounts ?? []) {
    const row = byAccount.get(r.record_id)
    if (row === undefined || !row.requires_reauth) {
      return { status: 'corrupted', error: `待重新授权账号 ${r.record_id} 缺失或标记丢失，已冻结准入` }
    }
  }
  return { status: 'ready', manifest }
}

// 各家族共享同一份清单。读取快照也要排队，避免用解锁提交前的旧账号行覆盖新索引。
const manifestWrites = new WeakMap<CoreStore, Promise<void>>()

function withManifestWrite<T>(store: CoreStore, write: () => Promise<T>): Promise<T> {
  const result = (manifestWrites.get(store) ?? Promise.resolve()).then(write)
  manifestWrites.set(store, result.then(() => undefined, () => undefined))
  return result
}

export function syncCliManifest(store: CoreStore, now: () => string, extraFamilies: readonly string[] = []): Promise<CliManifestRecord> {
  return withManifestWrite(store, async () => {
    const next = buildManifestFromStore(store, now, extraFamilies)
    await store.put('cli_manifest', next)
    return next
  })
}

/** F055-CODE-020：先准备清单，最后写账号开放准入。中途退出仍由原账号行拒派。 */
export function commitAccountReauth(store: CoreStore, now: () => string, account: CliAccountRecord, evidence: string): Promise<CliAccountRecord> {
  return withManifestWrite(store, async () => {
    await store.put('cli_manifest', buildManifestFromStore(store, now, [], account.record_id))
    try {
      const current = store.get('cli_accounts', account.record_id)
      if (current === undefined || current.executor_id !== account.executor_id
        || current.reauth_generation !== account.reauth_generation || current.reauth_required_at !== account.reauth_required_at
        || current.binding_dir !== account.binding_dir || current.binding_stamp !== account.binding_stamp) {
        throw new Error('重新授权提交期间账号绑定已变更')
      }
      const next = { ...current, requires_reauth: false, reauth_evidence_ref: evidence, updated_at: now() }
      await store.put('cli_accounts', next)
      return next
    } catch (error) {
      // 账号写入失败时恢复限制索引。即使存储仍不可写，原账号行也继续要求重登。
      await store.put('cli_manifest', buildManifestFromStore(store, now))
      throw error
    }
  })
}

/** 保持兼容导出：登记受管家族并同步清单。 */
export async function registerManagedFamily(store: CoreStore, familyId: string, now: () => string): Promise<CliManifestRecord> {
  return syncCliManifest(store, now, [familyId])
}

/** F055-CODE-008：fail-closed 恢复清单，绝不抹除缺失的受管家族或待重登账号限制。 */
export function recoverCliManifest(store: CoreStore, now: () => string): Promise<ManifestStatusResult> {
  return withManifestWrite(store, () => restoreManifestRecords(store, now))
}

async function restoreManifestRecords(store: CoreStore, now: () => string): Promise<ManifestStatusResult> {
  const existing = store.get('cli_manifest', MANIFEST_ID)
  const at = now()
  const restrictedByFamily = new Map((existing?.restricted_families ?? []).map(r => [r.family_id, r]))

  // 1. 任何清单中存在但行文件丢失的受管家族：按原受限态（未知则 fail-closed 置 disabled）重建，绝不从索引抹除
  for (const familyId of existing?.managed_families ?? []) {
    const row = store.get('cli_lifecycle', familyId)
    const prevRestricted = restrictedByFamily.get(familyId)
    if (row === undefined) {
      await store.put('cli_lifecycle', {
        family_id: familyId,
        state: prevRestricted?.state ?? 'disabled',
        generation: prevRestricted?.generation ?? 1,
        revision: 1,
        updated_at: at,
      })
    } else if (prevRestricted !== undefined && row.state === 'attached') {
      await store.put('cli_lifecycle', { ...row, state: prevRestricted.state, revision: row.revision + 1, updated_at: at })
    }
  }

  // 2. 任何清单中登记的待重登账号丢失或标记被抹除：按 requires_reauth: true 重建
  const reauthByRecord = new Map((existing?.reauth_accounts ?? []).map(r => [r.record_id, r]))
  for (const r of existing?.reauth_accounts ?? []) {
    const row = store.get('cli_accounts', r.record_id)
    if (row === undefined) {
      await store.put('cli_accounts', {
        record_id: r.record_id,
        family_id: r.family_id,
        account_id: r.account_id,
        executor_id: r.executor_id,
        profile_name: r.account_id,
        requires_reauth: true,
        reauth_generation: r.generation,
        updated_at: at,
      })
    } else if (!row.requires_reauth) {
      await store.put('cli_accounts', { ...row, requires_reauth: true, reauth_generation: r.generation, updated_at: at })
    }
  }

  // 3. 其他丢失的受管账号同样按 requires_reauth: true fail-closed 补齐，避免缺失变默认放行
  for (const recordId of existing?.managed_accounts ?? []) {
    if (store.get('cli_accounts', recordId) !== undefined || reauthByRecord.has(recordId)) continue
    const sep = recordId.indexOf('__')
    const familyId = sep > 0 ? recordId.slice(0, sep) : recordId
    const accountId = sep > 0 ? recordId.slice(sep + 2) : 'default'
    await store.put('cli_accounts', {
      record_id: recordId,
      family_id: familyId,
      account_id: accountId,
      executor_id: accountId === 'default' ? familyId : `${familyId}-${accountId}`,
      profile_name: accountId,
      requires_reauth: true,
      updated_at: at,
    })
  }

  const recovered = buildManifestFromStore(store, () => at, existing?.managed_families ?? [])
  await store.put('cli_manifest', recovered)
  return { status: 'ready', manifest: recovered }
}
