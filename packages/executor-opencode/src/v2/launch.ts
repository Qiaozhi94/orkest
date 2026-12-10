/**
 * OpenCode 2.x 的拉起计划（F040 FR-002 / design §4「2.x 拉起计划」「注入名单」「会话 agent 闸」）。
 *
 * 2.x 的 `acp` 自带私有子服务、凭据经 stdio（无凭据 / 外来口令均 401），所以不设口令；插件与项目配置靠配置来源开关排除：
 * `OPENCODE_CONFIG_DIR=<私有目录>`、`OPENCODE_CONFIG=<用户配置文件>`、`OPENCODE_CONFIG_PROJECT_DISABLE=1` 与
 * `OPENCODE_DISABLE_PROJECT_CONFIG=1`（前者优先，只设后者会被它顶掉）、`OPENCODE_DISABLE_AUTOUPDATE=1`，审批注入经
 * `OPENCODE_CONFIG_CONTENT`。这些键一律**最后合并**，调用方 env 顶不掉。不设任何 `XDG_*`（成员 bash 里的 gh 等照常）。
 * 规则来源构造上是三处：用户配置文件、链接进来的 markdown agent、注入；注入按 agent 名压过前两处（round2 / round3 实测），
 * 名单漏掉的 agent 由会话 agent 闸在首轮前拦下（fail closed）。
 */

import type { AcpApprovalGate, AcpApprovalVerdict, AcpLaunchInput, AcpLaunchPlan } from '@qiaozhi/orkest-executor-acp'

import { forbiddenToolReasonV2 } from '../isolation.ts'

import { access } from 'node:fs/promises'

import { CONFIG_CONTENT_ENV, INJECTED_PERMISSION } from '../permission-config.ts'
import { isolationUnavailable, locateUserConfig, readUserConfigFacts } from './config-sources.ts'
import { buildContentV2 } from './content.ts'
import { verifyInjectedContent } from './effective-rules.ts'
import type { DeclaredAgent } from './config-sources.ts'
import { preparePrivateConfigDir } from './private-dir.ts'
import type { PrivateConfigDir } from './private-dir.ts'

/** 2.x 载体参数（`--pure / --hostname` 已删，带上即只打印帮助退出）。 */
export const ACP_ARGS_V2 = ['acp'] as const
/** 2.x 子命令走私有进程内服务、不连用户后台服务（`models` / `auth list` / `session delete`）。 */
export const STANDALONE_FLAG = '--standalone'
/**
 * 2.x 内置 agent（2.0.32 实测：只写 permission 不改其 mode；不存在的名字会凭空多一个 mode，
 * `evidence/f040-t005-builtin-agents-20261019.json`）。
 */
export const V2_BUILTIN_AGENTS = ['build', 'plan', 'general', 'explore', 'compaction', 'summary', 'title'] as const

/** 2.x 由 Orkest 控制、最后合并的环境键。 */
export const V2_CONTROLLED_ENV = ['OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_PROJECT_DISABLE', 'OPENCODE_DISABLE_PROJECT_CONFIG', 'OPENCODE_DISABLE_AUTOUPDATE', CONFIG_CONTENT_ENV] as const

/** 一次 2.x 隔离的产物。 */
export interface V2Isolation {
  /** 隔离环境（最后合并用）。 */
  readonly env: Readonly<Record<string, string>>
  /** 已注入审批规则的 agent 名。 */
  readonly injected: readonly string[]
  readonly privateDir: PrivateConfigDir
}

/**
 * 预检并构造 2.x 隔离：任一项建立不了即抛 `ExecutorServiceError`（执行器不可用，原因点名缺项）。
 * @param input.root - 私有配置根目录。
 * @param input.hostEnv - 宿主进程环境（定位用户配置；调用方 env 不参与，顶不掉配置来源）。
 * @param input.home - 用户家目录。
 * @param input.callerContent - 调用方 / 宿主的 `OPENCODE_CONFIG_CONTENT`（与注入合并；同样判插件）。
 * @param input.verify - 生效规则核验（缺省 `verifyInjectedContent`；测试注入失败的核验以守护「不过即不可用」，F040-CODE-028）。
 */
export async function prepareV2Isolation(input: { readonly root: string | undefined; readonly hostEnv: Readonly<Record<string, string | undefined>>; readonly home: string; readonly callerContent?: string; readonly systemConfigDir?: string; readonly verify?: typeof verifyInjectedContent }): Promise<V2Isolation> {
  // F040-CODE-001：系统配置目录的文档排在 content（注入）之后，能压过审批注入——存在即不可用。
  const systemDir = input.systemConfigDir ?? SYSTEM_CONFIG_DIR
  if (await access(systemDir).then(() => true, () => false)) throw isolationUnavailable(`系统配置目录 ${systemDir} 存在：OpenCode 2.x 把它排在审批注入之后加载，无法保证审批生效`)
  const location = await locateUserConfig(input.hostEnv, input.home)
  const facts = await readUserConfigFacts(location, input.callerContent)
  const privateDir = await preparePrivateConfigDir({ root: input.root, userDir: location.dir, home: input.home })
  const agents = injectionAgents(facts.agents, privateDir.markdownAgents)
  // F040-CODE-001：注入与调用方 content 同在一份文档——注入的键排最后；再按 2.1.1 语义推出每个注入 agent 的生效规则核验，不过即不可用。
  const document = buildContentV2(input.callerContent, buildInjectionV2(agents))
  const failure = (input.verify ?? verifyInjectedContent)(document, agents.map(a => a.name))
  if (failure !== undefined) throw isolationUnavailable(`审批注入在合并后不生效：${failure}`)
  const content = JSON.stringify(document)
  return {
    env: {
      OPENCODE_CONFIG_DIR: privateDir.dir,
      ...(location.file === undefined ? {} : { OPENCODE_CONFIG: location.file }),
      OPENCODE_CONFIG_PROJECT_DISABLE: '1',
      OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      [CONFIG_CONTENT_ENV]: content,
    },
    injected: agents.map(a => a.name),
    privateDir,
  }
}

/** 注入名单：内置 ∪ 用户配置 `agent` 键 ∪ markdown agent；同名以写了 mode 的为准。 */
export function injectionAgents(declared: readonly DeclaredAgent[], markdown: readonly DeclaredAgent[]): DeclaredAgent[] {
  const byName = new Map<string, DeclaredAgent>()
  const builtins: DeclaredAgent[] = V2_BUILTIN_AGENTS.map(name => ({ name }))
  for (const agent of [...builtins, ...declared, ...markdown]) {
    const prior = byName.get(agent.name)
    byName.set(agent.name, agent.mode === undefined && prior?.mode !== undefined ? prior : agent)
  }
  return [...byName.values()]
}

/**
 * 关闭 Code Mode（F040 FR-002 / T023）：2.x 的 `execute` 把 OpenCode 内置工具（worktree / 会话操作）与沙箱 `fetch` 交给模型，
 * 不经审批、权限规则拦不住（T013 实测）；进程级与每个 agent 都写，压过用户配置与 markdown agent 的 `tools`。
 */
export const V2_CODE_MODE_OFF: Readonly<Record<string, boolean>> = Object.freeze({ execute: false })

/**
 * 2.x 的权限注入：1.x 那组再加 `execute: deny`（F040-CODE-001）——同一份文档里 `permission` 规则排在 `tools` 规则之后，
 * 调用方的 `permission: {"*": "allow"}` 会让 Code Mode 重新可见；在 permission 末尾再写一次 deny 把它压回去。
 */
export const V2_INJECTED_PERMISSION: Readonly<Record<string, 'ask' | 'deny'>> = Object.freeze({ ...INJECTED_PERMISSION, execute: 'deny' })

/** 系统级配置目录（2.1.1 把它的文档排在 content 之后）。 */
export const SYSTEM_CONFIG_DIR = '/etc/opencode'

/**
 * 2.x 注入：全局 + 每个 agent（用户写了 mode 才带 mode；内置不带，2.x 实测不改其 mode）+ 关闭 Code Mode。
 * 不带 `experimental.continue_loop_on_deny`（F040-CODE-025：2.x 已删、2.1.1 忽略；拒绝即结束本轮由 FR-009 结算）。
 */
export function buildInjectionV2(agents: readonly DeclaredAgent[]): Record<string, unknown> {
  return {
    permission: { ...V2_INJECTED_PERMISSION },
    tools: { ...V2_CODE_MODE_OFF },
    // agent 级不写 tools.execute（F040-CODE-001）：2.1.1 的 agent 规则是一个 Map，先放 tools 后放 permission、同名键留在 tools 的原位，
    // tools.execute 会把 execute 钉在最前、被其后的 "*" 压过；只在 permission 末尾写 execute: deny。
    agent: Object.fromEntries(agents.map(agent => [agent.name, { ...(agent.mode === undefined ? {} : { mode: agent.mode }), permission: { ...V2_INJECTED_PERMISSION } }])),
  }
}

/**
 * 合并进程环境：调用方各层在前，2.x 隔离项**最后**合并；用户没有配置文件时去掉调用方带的 `OPENCODE_CONFIG`。
 * @param isolation - {@link prepareV2Isolation} 的 env。
 * @param layers - 依优先级从低到高的调用方环境。
 */
export function withV2Isolation(isolation: Readonly<Record<string, string>>, ...layers: ReadonlyArray<Readonly<Record<string, string>> | undefined>): Record<string, string> {
  const merged = Object.assign({}, ...layers) as Record<string, string>
  for (const key of V2_CONTROLLED_ENV) delete merged[key]
  return { ...merged, ...isolation }
}

/**
 * 会话 agent 闸（design §4）：`session/new` / `load` 回执里全部 mode 选项 ⊆ 已注入集合，且会话 agent 在集合内，才放行首轮。
 * 规则表不逐次核验（Q-001 裁决）；名单推断有误时在这里 fail closed。
 */
export function sessionAgentGate(injected: readonly string[]): AcpApprovalGate {
  const known = new Set(injected)
  return (agent, context): AcpApprovalVerdict => {
    if (agent === undefined) return { ok: false, reason: '会话回执里没有 mode 配置项，无法确定会话所用 agent' }
    const missing = [...new Set([agent, ...(context?.modes ?? [])])].filter(name => !known.has(name))
    if (missing.length === 0) return { ok: true }
    return { ok: false, reason: `会话 agent ${missing.map(name => `「${name}」`).join('、')}未注入审批规则（OpenCode 2.x）` }
  }
}

/**
 * 2.x 拉起计划（从档案拆出，F040-CODE-002 起档案到了行数上限）：隔离环境最后合并、会话 agent 闸、提问工具只记录 / execute 即 protocol、
 * 拒绝即结束本轮的注明、文本交接通道、续接 1.x 会话的结构化拒绝。
 */
export function planV2(binary: string, input: AcpLaunchInput, isolation: V2Isolation, guards: Pick<AcpLaunchPlan, 'checkAgentInfo' | 'explainEarlyExit'>, timings: Record<string, number>): AcpLaunchPlan {
  const callerEnv = input.callerEnv
  return {
    argv: [binary, ...ACP_ARGS_V2],
    env: withV2Isolation(isolation.env, callerEnv),
    redact: [],
    approvalGate: Promise.resolve(sessionAgentGate(isolation.injected)),
    // 2.x 的提问工具在 ACP 下自行以 failed 返回、该轮正常结束（DQ-002）：只记录，不判 protocol（FR-007）；execute 即 protocol（T023）。
    isForbiddenToolCall: forbiddenToolReasonV2,
    ...guards,
    launchMajor: 2,
    // F040 FR-009：2.x 拒绝一次审批即以 cancelled 结束本轮（continue_loop_on_deny 已删）——按正常结束结算并注明。
    denyEndsTurnNote: '审批被拒，本轮结束（OpenCode 2.x 拒绝后不继续）',
    // FR-011：MCP 只能经 Code Mode 到达而 Code Mode 关闭——不挂桩，handoff 走回答末尾的交接块。
    hostToolChannel: 'text_block',
    // F040 FR-008：续接由 1.x 创建（或 F040 之前没记版本——那时 2.x 从未拉起成功，只可能是 1.x）的会话失败 → 结构化拒绝、写明原因。
    ...(input.resuming === true && (input.recordedLaunchMajor === undefined || input.recordedLaunchMajor === 1)
      ? { explainResumeFailure: (reason: string) => `会话由 OpenCode 1.x 创建，2.x 无法续接（${reason}）；请在 Room 里换新会话重新派工` }
      : {}),
    timings,
  }
}
