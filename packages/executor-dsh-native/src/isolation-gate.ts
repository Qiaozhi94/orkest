/**
 * 拉起前隔离核验（F041 FR-006 / design §2.3「核验」与「`DSH_HOME` / home 级输入清点」、§4「严格档 hook 的两道防护」、#50）。
 *
 * 每次拉起私有 profile 进程（成员与只读探测）之前，按序：
 * 1. `<DSH_HOME>/settings.yaml` 仍在 = 旧版全局设置尚未被导入 → 不拉起（只读判定；导入第一步就是把它改名，开发前实测 A1）；
 * 2. dsh 版本必须在入库快照 `expected-rows.json` 里，且快照有本档（F052：严格档不支持，快照不收，也不拉起）；
 * 3. （F041 的严格档 hook 文件核对随严格档一起删除，F052 FR-011）；
 * 4. 记下全部补丁文件（`--patch`、私有 profile 补丁层、home 级补丁层）的 sha256；
 * 5. 用**与拉起完全相同的 argv** 加 `--dump-config` 跑一次（不 boot、不触发 settings 导入，A1），输出**只在内存里解析**、不落日志；
 *    任一行 id 出现不止一次即不过（dsh 装载同 id 取后一行，home 级补丁层 insert 同 id 行就能换包或停用而 id 集合看不出，
 *    F041-CODE-001）；启用行按 **(id, 包名)** 与快照**完全相等**（多一行、少一行、同 id 换了包都不行，写出差集 / 行 id）；
 * 6. 安全相关行的生效配置必须等于期望值（Orkest 本次生成的值或快照）：`approval`、`sandbox-policy`、其余沙箱行、`permission`、
 *    `tool-fs`（F052）、两个数据根行、`acp`、`llm-pi-ai` 的路由——home 级补丁层能改已有行的配置，行 id 看不出（开发前实测）；
 * 7. dump 前后文件 sha256 不变；通过后给出 `recheck`：拉起后再算一次，变了即不建会话（消除核验与拉起之间的时间差）。
 * 8. `settings.yaml` 的时间差（开发中补充，2026-11-10）：`beforeSpawn` 在 dump 之后、spawn 之前再判一次它不在；`recheck` 另看
 *    `settings.yaml.imported` 的变更时间——晚于本次核验开始 = 刚有进程做了导入（可能就是这个成员），报 `protocol`。导入是改名，
 *    改名保留原 mtime，所以取 ctime / mtime 的晚者，不能只看 mtime。
 * 任一不过即 fail closed，原因只写行 id / 配置路径 / 文件名，不写任何配置值。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'

import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

import { configOf, differingPaths, duplicateIdsOf, enabledRowsOf, parseDump } from './dump-config.ts'
import type { MemberLaunchCheck, MemberLaunchGate, MemberLaunchVerdict } from './launch-gate.ts'
import { approvalConfigOf, guardedFilesOf, sandboxPolicyConfigOf, sha256Of } from './member-patches.ts'
import type { RunLike } from './member-profile.ts'

/** 一个 dsh 版本的快照。 */
export interface VersionSnapshot {
  /** 启用行：行 id → 包名（F041-CODE-001：按 (id, name) 比较）。 */
  readonly standard: Readonly<Record<string, string>>
  readonly auto: Readonly<Record<string, string>>
  /** 安全相关行里不由 Orkest 生成的配置（键排序、`!!js` 记为 `{"!!js": 源码}`）。 */
  readonly config: Readonly<Record<string, unknown>>
}

export type RowsSnapshot = Readonly<Record<string, VersionSnapshot>>

/** 入库快照（随包分发）。 */
export function loadRowsSnapshot(): RowsSnapshot {
  const raw = JSON.parse(readFileSync(new URL('../expected-rows.json', import.meta.url), 'utf8')) as Record<string, unknown>
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !key.startsWith('$'))) as RowsSnapshot
}

/** dump 的时限。 */
export const DUMP_TIMEOUT_MS = 30_000

/** 旧版全局设置未导入时的原因（运行时面原样展示）。 */
export const SETTINGS_PENDING_REASON = '旧版 <DSH_HOME>/settings.yaml 尚未被导入：请先启动一次日用 Orkest（dsh 会把旧版 settings.yaml 导入第一个启动的 profile），否则私有成员 profile 会把它吃掉'

/** 拉起前最后一刻：旧版 settings.yaml 仍不在。 */
export function settingsPendingOf(home: string): string | undefined {
  return existsSync(join(home, 'settings.yaml')) ? `isolation：${SETTINGS_PENDING_REASON}` : undefined
}

/**
 * 拉起后：`settings.yaml.imported` 在 `since` 之后才出现或被改动（导入 = 改名，改名不动 mtime、只动 ctime，取两者晚者）。
 * @param home - `DSH_HOME`。
 * @param since - 本次核验开始的时刻（ms）。
 */
export function settingsImportedSince(home: string, since: number): string | undefined {
  const file = join(home, 'settings.yaml.imported')
  let changedAt: number
  try {
    const st = statSync(file)
    changedAt = Math.max(st.ctimeMs, st.mtimeMs)
  } catch {
    return undefined
  }
  return changedAt >= since ? `isolation：<DSH_HOME>/settings.yaml.imported 在本次核验开始之后才出现或被改动：旧版 settings.yaml 的一次性导入刚刚发生，可能被成员 profile 吃掉（请检查私有成员 profile 的补丁层，并在日用 profile 里重新设置），结束成员进程` : undefined
}

function hashes(files: readonly string[]): Map<string, string> {
  return new Map(files.map(file => [file, existsSync(file) ? sha256Of(readFileSync(file)) : 'absent']))
}

function changed(before: ReadonlyMap<string, string>): string[] {
  const after = hashes([...before.keys()])
  return [...before].filter(([file, hash]) => after.get(file) !== hash).map(([file]) => basename(file))
}

/** 本次拉起各安全相关行的期望配置。 */
export function expectedConfigOf(check: MemberLaunchCheck, tier: ApprovalTier, snapshot: VersionSnapshot): [string, unknown][] {
  const { paths, routes } = check
  return [
    ['approval', approvalConfigOf(tier)],
    ['sandbox-policy', sandboxPolicyConfigOf()],
    ...Object.entries(snapshot.config),
    ['storage-json', { root: paths.storagesRoot }],
    ['session-persistence-jsonl', { root: paths.sessionsRoot }],
    ['acp', { provider: routes.acp.provider, model: routes.acp.model }],
    ['llm-pi-ai', { providers: routes.providers }],
  ]
}

const fail = (reason: string): MemberLaunchVerdict => ({ ok: false, reason: `isolation：${reason}` })

/**
 * 真实的拉起前核验。
 * @param run - 有界运行（runner.run，底层 `ctx.subprocess`）。
 * @param snapshot - 期望行集合快照（缺省入库的 `expected-rows.json`）。
 */
export function createIsolationGate(run: RunLike, snapshot: RowsSnapshot = loadRowsSnapshot()): MemberLaunchGate {
  return {
    async verify(check: MemberLaunchCheck): Promise<MemberLaunchVerdict> {
      const started = Date.now()
      const { paths } = check
      const tier: ApprovalTier = check.tier ?? 'standard'
      if (existsSync(join(paths.home, 'settings.yaml'))) return fail(SETTINGS_PENDING_REASON)
      const expected = snapshot[check.version]
      if (expected === undefined) return fail(`dsh ${check.version} 不在期望行集合快照里（expected-rows.json 只有 ${Object.keys(snapshot).join('、')}）：未经核验的版本不拉起成员`)
      const rowsOfTier = tier === 'strict' ? undefined : expected[tier]
      if (rowsOfTier === undefined) return fail(`dsh ${check.version} 的期望行集合快照没有 ${tier} 档：该档不拉起成员`)
      const before = hashes(guardedFilesOf(check.argv, paths))
      const result = await run({ argv: [...check.argv, '--dump-config'], cwd: paths.dir, env: check.env, timeoutMs: DUMP_TIMEOUT_MS })
      if (result.timedOut || result.code !== 0 || result.truncated) return fail(`--dump-config 失败（${result.timedOut ? '超时' : result.truncated ? '输出被截断' : `退出码 ${String(result.code)}`}）`)
      let rows
      try {
        rows = parseDump(result.lines.join('\n'))
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error))
      }
      const duplicated = duplicateIdsOf(rows)
      if (duplicated.length > 0) return fail(`--dump-config 里行 id 重复：${duplicated.join('、')}（dsh 装载同 id 取后一行；可能来自 <DSH_HOME>/cordis.patch.yml 的 insert）`)
      const want = new Map(Object.entries(rowsOfTier))
      const have = enabledRowsOf(rows)
      const extra = [...have.keys()].filter(id => !want.has(id))
      const missing = [...want.keys()].filter(id => !have.has(id))
      if (extra.length > 0 || missing.length > 0) return fail(`启用行集合与快照（dsh ${check.version} · ${tier} 档）不等：${extra.length > 0 ? `多了 ${extra.join('、')}` : ''}${extra.length > 0 && missing.length > 0 ? '；' : ''}${missing.length > 0 ? `少了 ${missing.join('、')}` : ''}`)
      const renamed = [...want].filter(([id, name]) => have.get(id) !== name).map(([id]) => id)
      if (renamed.length > 0) return fail(`启用行的包名与快照（dsh ${check.version} · ${tier} 档）不等：${renamed.join('、')}`)
      const drift = expectedConfigOf(check, tier, expected).flatMap(([id, config]) => differingPaths(configOf(rows, id).config, config).map(path => `${id}.${path}`))
      if (drift.length > 0) return fail(`安全相关行的生效配置与期望不等（可能来自 <DSH_HOME>/cordis.patch.yml）：${drift.join('、')}`)
      const moved = changed(before)
      if (moved.length > 0) return fail(`核验期间补丁文件被改动：${moved.join('、')}`)
      return {
        ok: true,
        timings: { dumpConfigMs: Date.now() - started },
        beforeSpawn: () => settingsPendingOf(paths.home),
        recheck: () => {
          const after = changed(before)
          if (after.length > 0) return `isolation：拉起前后补丁文件被改动（${after.join('、')}）：不建会话`
          return settingsImportedSince(paths.home, started)
        },
      }
    },
  }
}
