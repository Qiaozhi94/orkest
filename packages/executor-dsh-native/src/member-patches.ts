/**
 * 私有成员 profile 的补丁（F041 design §2.3「组合」、§4「审批」、DQ-002 / DQ-004；F052 FR-009 / FR-011）。
 *
 * - profile 补丁（`<member>/cordis.patch.yml`，本插件生成、不同才重写）：provider 路由（每次拉起前从所属 profile 同步，只含
 *   非机密字段）、`acp` 行的缺省 provider / model、关闭名单 {@link DISABLED_ROWS}（`agent-instructions` **保留启用**，DOC-016）；
 * - 档位补丁（拉起时 `--patch`，排在数据根补丁之前）：`approval.policy`（标准 `ask`、自动 `never`）与
 *   `sandbox-policy`（`workspace-write`，工作区 = 进程 cwd）**整段写死**——dsh 的补丁对 `config` 是整段替换（开发中实测），
 *   home 级补丁层（`<DSH_HOME>/cordis.patch.yml`）对这两行的改写因此被盖掉；
 * - F052：严格档不支持（`hooks-claude-code` 被上游挪进 experimental，Q-002）——不再插 hook 行、不再写 hook 文件，档位补丁与拉起文件
 *   收到 `strict` 即抛错（fail closed，Core 在入口与交付前段已先以 `tier_unsupported` 拒绝）。
 * 写文件一律先写临时文件再改名（并发拉起读不到半截文件）。
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'

import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

import { writeAtomic, writeAtomicIfChanged } from './atomic-file.ts'
import { JsExpr, yamlOf } from './dump-config.ts'
import type { MemberProfilePaths } from './member-profile.ts'

/**
 * 成员不该有的行（design §2.3 第 (3) 项；`tool-jobs`：后台作业可越过本轮运行，#14 同族）。
 * F052（dsh 0.2.2）：加 `tool-working-directory`（模型可调 `working_directory({cd})`、改的目录随会话持久——成员能 cd 出派工目录，命令证据
 * #34 不比较 cwd，同一条命令在别处跑也判「通过」）与 `agent-team` / `tool-agent-team`（成员团队：在 Dispatch 之外再派 agent，与子 agent
 * 同族）；删掉上游已不存在的 `tool-subagent-list-agents`（0.2.2 下补丁只告警「entry not found」）。`working-directory` 不关（`tool-bash`
 * 依赖它，关掉 bash 起不来）。新增关闭项须同步 `expected-rows.review.json` 的复核记录（与快照交集为空的门禁）。
 */
export const DISABLED_ROWS: readonly string[] = Object.freeze([
  'subagent', 'subagent-spawn-in-process', 'subagent-fork-in-process',
  'tool-subagent-control', 'tool-subagent', 'tool-subagent-fork',
  'workflow-ptc', 'tool-workflow',
  'goal', 'goal-round-driver', 'command-goal', 'tool-goal',
  'plan-mode', 'plugin-manager',
  'skill', 'skill-filesystem', 'tool-skill',
  'tool-jobs',
  'tool-working-directory',
  'agent-team', 'tool-agent-team',
])

/** 成员进程的沙箱档（三档相同；工作区外写入靠它拒，R2-6）。 */
export const SANDBOX_MODE = 'workspace-write'

/** dsh-acp-app 模板的 `acp` 缺省（所属 profile 没有可用的缺省模型时用）。 */
export const ACP_TEMPLATE_DEFAULT: { readonly provider: string; readonly model: string } = Object.freeze({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })

/** 同步给私有 profile 的路由（只含非机密字段）。 */
export interface MemberRoutes {
  readonly providers: Readonly<Record<string, unknown>>
  readonly acp: { readonly provider: string; readonly model: string }
}

/** 严格档不支持时拉起侧的拒绝（fail closed；Core 已先以 `tier_unsupported` 拒绝，走到这里是漏判）。 */
export function strictRefusal(): Error {
  return new Error('dsh 原生成员不支持严格档（严格档依赖的 hook 插件已被 dsh 挪进 experimental）：不拉起')
}

/** `approval` 行的期望配置（标准 `ask`、自动 `never`；严格档不支持）。 */
export function approvalConfigOf(tier: ApprovalTier): { readonly policy: 'ask' | 'never' } {
  if (tier === 'strict') throw strictRefusal()
  return { policy: tier === 'auto' ? 'never' : 'ask' }
}

/** `sandbox-policy` 行的期望配置（工作区 = 进程 cwd = 派工目录）。 */
export function sandboxPolicyConfigOf(): { readonly mode: string; readonly workspaceRoot: JsExpr } {
  return { mode: SANDBOX_MODE, workspaceRoot: new JsExpr('process.cwd()') }
}

/** 私有 profile 自己的补丁层正文。 */
export function memberProfilePatchOf(routes: MemberRoutes): string {
  return [
    '# 由 @qiaozhi/orkest-executor-dsh-native 生成，手改会被覆盖（F041 design §2.3：provider 路由每次拉起前从所属 profile 同步、',
    '# acp 缺省模型、关闭名单）。不含任何密钥：密钥经 DSH_HOME 级凭据层解析。',
    yamlOf([
      { id: 'llm-pi-ai', config: { providers: routes.providers } },
      { id: 'acp', config: { provider: routes.acp.provider, model: routes.acp.model } },
      ...DISABLED_ROWS.map(id => ({ id, disabled: true })),
    ]),
  ].join('\n')
}

/** 档位补丁正文（只有 `approval` 与 `sandbox-policy` 两行；严格档抛错）。 */
export function tierPatchOf(tier: ApprovalTier): string {
  const rows: unknown[] = [
    { id: 'approval', config: approvalConfigOf(tier) },
    { id: 'sandbox-policy', config: sandboxPolicyConfigOf() },
  ]
  return [`# 由 @qiaozhi/orkest-executor-dsh-native 在每次拉起前生成（${tier} 档），手改会被覆盖。`, yamlOf(rows)].join('\n')
}

/** 内容的 sha256（hex）。 */
export function sha256Of(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * 写拉起要用的档位补丁，返回要叠加的补丁路径（数据根补丁另由调用方放在最后）。严格档不写任何文件、直接抛错。
 * @param paths - 私有 profile 路径。
 * @param tier - 本次拉起的档位。
 */
export async function writeLaunchFiles(paths: MemberProfilePaths, tier: ApprovalTier): Promise<string[]> {
  if (tier === 'strict') throw strictRefusal()
  const patch = paths.tierPatch(tier)
  await writeAtomic(patch, tierPatchOf(tier))
  return [patch]
}

/**
 * 私有 profile 的补丁层：与现有内容不同才重写。
 * @returns 是否重写。
 */
export async function writeProfilePatch(paths: MemberProfilePaths, routes: MemberRoutes): Promise<boolean> {
  return writeAtomicIfChanged(paths.profilePatch, memberProfilePatchOf(routes))
}

/** 拉起前后要核对 sha256 的文件：全部 `--patch`、私有 profile 补丁层、home 级补丁层（有才算）。 */
export function guardedFilesOf(argv: readonly string[], paths: MemberProfilePaths): string[] {
  const patches = argv.flatMap((arg, i) => (arg === '--patch' && argv[i + 1] !== undefined ? [argv[i + 1] as string] : []))
  return [...new Set([...patches, paths.profilePatch, join(paths.home, 'cordis.patch.yml')])]
}
