/**
 * 私有成员 profile（F041 design §2.3）：名称、路径、创建与数据根补丁。
 *
 * - 名称按所属 profile 派生 `orkest-member-<所属 profile>`（F041-DOC-012：同一 `DSH_HOME` 下多个 Orkest profile 各有各的私有
 *   profile 与私有数据根，不互相覆盖）；
 * - 创建：`dsh --profile <member> --from-default-profile acp --dump-config`（开发前实测 A1：`--dump-config` 不 boot、不触发
 *   `<DSH_HOME>/settings.yaml` 的一次性导入）；F052 起在同级临时 home 里建好再原子改名到位（{@link ensureMemberProfile}）；
 * - **数据根必须挪进私有 profile**（T001 结论 1）：拉起成员时最后一个 `--patch` 是本模块生成的数据根补丁，
 *   `storage-json` / `session-persistence-jsonl` 的 `root` → `<member>/data/{storages,sessions}`。
 *
 * 私有 profile 自己的补丁层（关闭名单、provider 路由同步）与拉起前隔离核验在 T015（`launch-gate.ts` 的接入点）。
 * 本模块只经调用方给的 `run`（runner，底层 `ctx.subprocess`）起进程，没有 spawn。
 */

import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

import { writeAtomicIfChanged } from './atomic-file.ts'

/** 私有 profile 名前缀。 */
export const MEMBER_PROFILE_PREFIX = 'orkest-member-'
/** 数据根补丁的文件名（私有 profile 目录下，本插件每次拉起前重写）。 */
export const DATA_ROOTS_PATCH = 'orkest-data-roots.patch.yml'
/** 只读探测会话的工作目录（私有 profile 目录下的专用目录，DQ-003）。 */
export const PROBE_DIR = 'probe'

/** 一个私有成员 profile 的全部路径。 */
export interface MemberProfilePaths {
  /** 所属（日用）profile 名。 */
  readonly owner: string
  /** `DSH_HOME`（成员进程与所属 profile 共用，凭据层随之共享，DQ-001）。 */
  readonly home: string
  readonly name: string
  readonly dir: string
  readonly dataRoot: string
  readonly storagesRoot: string
  readonly sessionsRoot: string
  readonly rootsPatch: string
  readonly probeCwd: string
  /** 私有 profile 自己的补丁层（`cordis.patch.yml`，本插件生成）。 */
  readonly profilePatch: string
  /** 档位补丁（每档一份，本插件每次拉起前重写）。 */
  tierPatch(tier: ApprovalTier): string
}

/**
 * 私有 profile 名；所属 profile 名不合法（dsh 的规则：非空、不含路径分隔符、不是 `.` / `..` / `node_modules`）或本身就是私有 profile 即抛。
 * @param owner - 所属 profile 名（`profileContext.name`）。
 */
export function memberProfileNameOf(owner: string): string {
  if (owner === '' || owner.includes('/') || owner.includes('\\') || owner === '.' || owner === '..' || owner === 'node_modules') throw new Error(`所属 profile 名不合法：${JSON.stringify(owner)}`)
  if (owner.startsWith(MEMBER_PROFILE_PREFIX)) throw new Error(`所属 profile ${owner} 本身是 Orkest 私有成员 profile：不在私有 profile 里再派生`)
  return `${MEMBER_PROFILE_PREFIX}${owner}`
}

/**
 * @param home - `DSH_HOME`。
 * @param owner - 所属 profile 名。
 */
export function memberPathsOf(home: string, owner: string): MemberProfilePaths {
  const name = memberProfileNameOf(owner)
  const dir = join(home, 'profiles', name)
  const dataRoot = join(dir, 'data')
  return {
    owner, home, name, dir, dataRoot,
    storagesRoot: join(dataRoot, 'storages'),
    sessionsRoot: join(dataRoot, 'sessions'),
    rootsPatch: join(dir, DATA_ROOTS_PATCH),
    probeCwd: join(dir, PROBE_DIR),
    profilePatch: join(dir, 'cordis.patch.yml'),
    tierPatch: tier => join(dir, `orkest-tier-${tier}.patch.yml`),
  }
}

/** 数据根补丁正文（与日用入口 `tools/dogfood/orkest.sh` 同法；路径以 JSON 字符串写，YAML 兼容）。 */
export function dataRootsPatchOf(paths: MemberProfilePaths): string {
  return [
    '# 由 @qiaozhi/orkest-executor-dsh-native 在每次拉起前生成，手改会被覆盖（F041 design §2.3：私有数据根，最后一个 --patch）。',
    '- id: storage-json',
    '  config:',
    `    root: ${JSON.stringify(paths.storagesRoot)}`,
    '- id: session-persistence-jsonl',
    '  config:',
    `    root: ${JSON.stringify(paths.sessionsRoot)}`,
    '',
  ].join('\n')
}

/** 拉起一个私有 profile 进程的 argv（数据根补丁恒在最后；`extraPatches` 是档位等补丁，T011）。 */
export function memberArgvOf(entry: { readonly node: string; readonly bin: string }, paths: MemberProfilePaths, extraPatches: readonly string[] = []): string[] {
  return [entry.node, entry.bin, '--profile', paths.name, ...extraPatches.flatMap(p => ['--patch', p]), '--patch', paths.rootsPatch]
}

/** 读所属 profile 生效配置的 argv（provider 路由同步；只 dump、不 boot）。 */
export function ownerDumpArgvOf(entry: { readonly node: string; readonly bin: string }, owner: string): string[] {
  return [entry.node, entry.bin, '--profile', owner, '--dump-config']
}

/** 成员进程的 `DSH_HOME`：与所属 profile 同一个（凭据层共享，DQ-001；不注入、不复制凭据，#9）。 */
export function memberEnvOf(paths: MemberProfilePaths): Record<string, string> {
  return { DSH_HOME: paths.home }
}

/** 有界运行（runner.run 的子集）。 */
export type RunLike = (spec: { readonly argv: readonly string[]; readonly cwd: string; readonly env?: Readonly<Record<string, string>>; readonly timeoutMs?: number }) => Promise<{ readonly code: number | null; readonly lines: readonly string[]; readonly stderr: string; readonly timedOut: boolean; readonly truncated: boolean }>

/** 创建的时限。 */
export const CREATE_TIMEOUT_MS = 60_000

/** 创建私有 profile 用的临时 home 的前缀（`<DSH_HOME>/profiles/.<私有 profile 名>.orkest-staging-XXXXXX`，与目标同一文件系统）。 */
export const STAGING_INFIX = '.orkest-staging-'

/** 私有 profile 目录存在但缺 `package.json`（不拉起：0.2.2 的 `--from-default-profile` 是整目录替换，会删掉私有会话）。 */
export function missingPackageJsonReason(paths: MemberProfilePaths): string {
  return `私有 profile 目录 ${paths.dir} 存在但缺 package.json：不在它上面重建（dsh 0.2.2 的 --from-default-profile 会整目录替换、删掉其中的私有成员会话 data/sessions），请检查后移走该目录或补回 package.json`
}

/**
 * 私有 profile 不存在就创建，然后写数据根补丁（0600；内容相同不重写、不同则原子替换）与探测目录（F052 FR-009，design §3）：
 * - 目录存在且有 `package.json` → 复用；目录存在但缺 `package.json` → 报错、不拉起（{@link missingPackageJsonReason}）；
 * - 目录不存在 → 在**同级临时 home**（`<DSH_HOME>/profiles/.<名>.orkest-staging-XXXXXX`）里跑
 *   `dsh --profile <名> --from-default-profile acp --dump-config`（`DSH_HOME` 指向临时 home，dsh 在那里建出同名 profile，
 *   `package.json` 的名字与最终目录一致），再 `rename` 到位；`rename` 失败而目标已带 `package.json`（并发的另一方先建好）→ 复用对方的；
 *   临时 home 无论成败都删。不在真实 `DSH_HOME` 上跑 `--from-default-profile`：0.2.2 起它对已存在的目标是整目录替换，两个进程同时
 *   探测时后到者会把先到者建好、已开始写会话的私有 profile 整个换掉。
 * 进程只经调用方给的 `run`（底层 `ctx.subprocess`，#1）。
 * @returns 是否本次新建（并发时只有一方为 true）。
 * @throws Error - 创建失败（原因带 dsh 的 stderr 尾部）或目录存在但缺 `package.json`。
 */
export async function ensureMemberProfile(paths: MemberProfilePaths, entry: { readonly node: string; readonly bin: string }, run: RunLike): Promise<boolean> {
  const created = await createProfileOnce(paths, entry, run)
  // 每次探测 / 拉起都会走到这里：内容相同不重写，不同则原子替换（并发拉起的 dsh 正读它，F041-CODE-003）。
  await writeAtomicIfChanged(paths.rootsPatch, dataRootsPatchOf(paths))
  await mkdir(paths.probeCwd, { recursive: true, mode: 0o700 })
  return created
}

/** 临时 home 残留的清扫阈值：远大于创建时限（{@link CREATE_TIMEOUT_MS}），并发的另一方正在用的临时 home 不会被删。 */
export const STAGING_STALE_MS = 60 * 60_000

/** 私有 profile 的临时 home 名：`.orkest-member-<所属 profile>.orkest-staging-XXXXXX`（任意所属 profile）。 */
const STAGING_NAME = new RegExp(`^\\.orkest-member-.+${STAGING_INFIX.replaceAll('.', '\\.')}[^/]+$`, 'u')

/**
 * F052-CODE-005：清扫被强杀（SIGKILL / 断电）留下的临时 home——`finally` 只覆盖正常路径。只删 `<DSH_HOME>/profiles/` 下名字符合
 * {@link STAGING_NAME}、本身是目录（不跟随符号链接）且修改时间早于 `now - maxAgeMs` 的条目；尽力而为，任何读写失败都不影响创建。
 * @returns 删掉的条目名。
 */
export async function sweepStaleStaging(profiles: string, now: number = Date.now(), maxAgeMs: number = STAGING_STALE_MS): Promise<string[]> {
  const names = await readdir(profiles).catch(() => [] as string[])
  const removed: string[] = []
  for (const name of names) {
    if (!STAGING_NAME.test(name)) continue
    const target = join(profiles, name)
    try {
      const st = await lstat(target)
      if (!st.isDirectory() || now - st.mtimeMs <= maxAgeMs) continue
      await rm(target, { recursive: true, force: true })
      removed.push(name)
    } catch { /* 尽力而为 */ }
  }
  return removed
}

async function createProfileOnce(paths: MemberProfilePaths, entry: { readonly node: string; readonly bin: string }, run: RunLike): Promise<boolean> {
  const profiles = dirname(paths.dir)
  await sweepStaleStaging(profiles)
  const manifest = join(paths.dir, 'package.json')
  if (existsSync(manifest)) return false
  if (existsSync(paths.dir)) throw new Error(missingPackageJsonReason(paths))
  await mkdir(profiles, { recursive: true })
  const staging = await mkdtemp(join(profiles, `.${paths.name}${STAGING_INFIX}`))
  try {
    const result = await run({ argv: [entry.node, entry.bin, '--profile', paths.name, '--from-default-profile', 'acp', '--dump-config'], cwd: staging, env: { DSH_HOME: staging }, timeoutMs: CREATE_TIMEOUT_MS })
    const fresh = join(staging, 'profiles', paths.name)
    if (result.timedOut || result.code !== 0 || !existsSync(join(fresh, 'package.json'))) {
      const tail = result.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300)
      throw new Error(`创建私有 profile ${paths.name} 失败（${result.timedOut ? '超时' : `退出码 ${String(result.code)}`}${tail === '' ? '' : `：${tail}`}）`)
    }
    try {
      await rename(fresh, paths.dir)
      return true
    } catch (error) {
      // 并发的另一方先改名到位：复用它（不替换）。目标在但缺 package.json 不复用（同上）。
      if (existsSync(manifest)) return false
      if (existsSync(paths.dir)) throw new Error(missingPackageJsonReason(paths))
      throw error
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/**
 * 删掉一个只读探测会话在私有数据根下的痕迹（DQ-003：dsh ACP 没有删除方法；私有数据根归 Orkest 所有）：
 * `<sessions>/<cwd 编码>/<id>/` 与投影缓存 `<storages>/session_projcache/sessions/<id>.json`。只在私有数据根内动手。
 * @returns 删掉的条目数。
 */
export async function removeProbeSession(paths: MemberProfilePaths, sessionId: string): Promise<number> {
  if (sessionId === '' || sessionId.includes('/') || sessionId.includes('\\') || sessionId === '.' || sessionId === '..') return 0
  let removed = 0
  const buckets = existsSync(paths.sessionsRoot) ? await readdir(paths.sessionsRoot).catch(() => []) : []
  for (const bucket of buckets) {
    const target = join(paths.sessionsRoot, bucket, sessionId)
    if (!existsSync(target)) continue
    await rm(target, { recursive: true, force: true })
    removed += 1
  }
  const cache = join(paths.storagesRoot, 'session_projcache', 'sessions', `${sessionId}.json`)
  if (existsSync(cache)) { await rm(cache, { force: true }); removed += 1 }
  return removed
}
