/**
 * `@qiaozhi/orkest-executor-agy` —— agy（Google Antigravity CLI）执行器插件（F047，ACP 族）。
 *
 * 插件行：`name` / `inject` / `Config` / `apply(ctx, config?)`。`apply()` 只做一件事：用 agy 档案与 `orkestRunner.spawn` 造 ACP 适配器，
 * 经 `ctx.orkestExecutors.register` 注册；卸载时注销并回收本插件拉起的全部进程。协议在 `executor-acp`（无 `apply` 的库），本包只含档案。
 * 进程一律经 runner（底层 `ctx.subprocess`，#1）。
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { agyAccountIdProblem, agyExecutorIdOf, configValue, withLive } from '@qiaozhi/orkest-contracts'
import { AcpAdapter, disposeWithinBudget, profileDataDirOf, trackedSpawn } from '@qiaozhi/orkest-executor-acp'
import type { ExecutorAdapter } from '@qiaozhi/orkest-executor-acp'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { AgyProfile } from './profile.ts'
import type { AgyProfileOptions } from './profile.ts'
import { agyGeminiDirOf } from './private-dir.ts'

export const name = '@qiaozhi/orkest-executor-agy'

/** 需要的宿主服务：runner 与执行器注册表。 */
export const inject = ['orkestRunner', 'orkestExecutors'] as const

/** 额外账号（F050 FR-001）：`id` 决定执行器 id 与私有目录、保存后不改；`label` 是用户起的显示名。 */
export interface AgyAccountConfig {
  readonly id: string
  readonly label: string
}

/** 插件配置（不含任何凭据；改动对下一次探测 / 拉起生效）。`label` / `accounts` 是 volatile：改了不重载插件、在线差量生效（F050 DQ-003）。 */
export interface Config {
  /** agy 路径覆盖（缺省 `AGY_BIN` → PATH）。所有账号共用。 */
  binary?: Volatile<string | undefined> | string
  /** 缺省账号的显示名（缺省「agy」）。 */
  label?: Volatile<string | undefined> | string
  /** 额外账号（每个一个执行器 `agy-<id>`、一个私有目录 `orkest/agy-accounts/<id>`）。 */
  accounts?: Volatile<readonly AgyAccountConfig[] | undefined> | readonly AgyAccountConfig[]
}

export const Config = z.object({
  binary: z.string().description('agy CLI 的路径；留空 = 自动查找（AGY_BIN → PATH）。下一次探测 / 拉起生效').volatile(),
  label: z.string().description('缺省账号的显示名；留空 = agy。在运行时页 agy 里改').volatile(),
  accounts: z.array(z.object({
    id: z.string().description('账号 id：小写字母、数字与连字符，1–24 个字符，不能是 default；保存后不可改'),
    label: z.string().description('显示名'),
  })).description('额外的 agy 账号（每个账号单独登录一次）；在运行时页 agy 里增删').volatile(),
}) as unknown as z<Config>

export { DISPOSE_BUDGET_MS } from '@qiaozhi/orkest-executor-acp'

/** 注册表的最小结构面（owner 是插件 `executor-shared`，按结构声明、不 value-import）。 */
interface ExecutorRegistryLike {
  register(adapter: ExecutorAdapter): () => void
}

/** 造好的适配器 + 回收入口（插件行与冒烟共用同一条装配路径）。 */
export interface AgyAdapterHandle {
  readonly adapter: AcpAdapter
  readonly profile: AgyProfile
  /** F050：关拉起闸（之后经本句柄的成员拉起与只读探测一律被拒，不再起进程）。 */
  close(): void
  /** 回收本适配器拉起、尚未退出的全部进程（开始即关闸）。 */
  disposeProcesses(): Promise<void>
}

/** 装配：档案 + runner.spawn → ACP 适配器；spawn 经包装记账、带关闭闸，卸载 / 删除账号时回收。成员与只读探测共用这一个闸。 */
export function createAgyAdapter(options: AgyProfileOptions & { readonly timeouts?: ConstructorParameters<typeof AcpAdapter>[0]['timeouts'] }): AgyAdapterHandle {
  const removedMessage = options.accountId === undefined ? 'agy 执行器已卸载，不再拉起进程' : `agy 账号 ${options.accountId} 已移除，不再拉起进程`
  const { spawn, close, disposeProcesses } = trackedSpawn(spec => options.runner.spawn(spec), { removedMessage })
  const profile = new AgyProfile(options, { spawn })
  const adapter = new AcpAdapter({ profile, spawn, ...(options.timeouts === undefined ? {} : { timeouts: options.timeouts }) })
  return { adapter, profile, close, disposeProcesses }
}

/** profile 数据根（`ProfileContext.dir`）；拿不到返回 undefined（私有目录不可用，不退回任何别的目录）。 */
export function profileDirOf(ctx: Context): string | undefined {
  return profileDataDirOf(ctx)
}

/**
 * 账号配置校验（F050 FR-001）：id 按 contracts 规则、列表内唯一；不合规的项不登记，原因进日志与缺省账号的生效配置。
 * 同一 Google 身份看不出（不读凭据），不按显示名去重。
 * @param raw - 配置里的 `accounts`（可能缺省或形状不对）。
 */
export function validAccountsOf(raw: unknown): { readonly accounts: readonly AgyAccountConfig[]; readonly problems: readonly string[] } {
  const accounts: AgyAccountConfig[] = []
  const problems: string[] = []
  for (const item of Array.isArray(raw) ? raw : []) {
    const id = typeof (item as { id?: unknown })?.id === 'string' ? (item as { id: string }).id : undefined
    const label = typeof (item as { label?: unknown })?.label === 'string' ? (item as { label: string }).label : ''
    if (id === undefined) { problems.push('agy 账号配置缺少 id（字符串），该项不登记'); continue }
    const problem = agyAccountIdProblem(id)
    if (problem !== undefined) { problems.push(`agy 账号 ${JSON.stringify(id)} 不登记：${problem}`); continue }
    if (accounts.some(a => a.id === id)) { problems.push(`agy 账号 id「${id}」重复（id 须唯一），后一项不登记`); continue }
    accounts.push({ id, label })
  }
  return { accounts, problems }
}

interface AccountEntry {
  readonly accountId: string | undefined
  readonly handle: AgyAdapterHandle
  unregister: () => void
  label: string | undefined
}

/**
 * 插件入口。缺省账号（执行器 `agy`）始终注册；`accounts` 里每个合规账号各注册一个执行器（F050 design §2）。
 * `label` / `accounts` 变化时（`loader/volatile-update`）在线差量处理：新增即造句柄并注册；改名只换描述符显示名并重新登记（推送变化）；
 * 删除按「关闸 → 注销 → 结束进程」，不释放成员会话（#19），不删私有目录。
 * @param ctx - 宿主上下文（`inject` 保证 `orkestRunner` 与 `orkestExecutors` 已就绪）。
 * @param config - `binary` / `label` / `accounts`。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const host = ctx as unknown as { orkestRunner: LocalRunner; orkestExecutors: ExecutorRegistryLike }
  const logger = (ctx as unknown as { logger?: (name: string) => { warn(...args: unknown[]): void } }).logger?.('orkest-executor-agy')
  const profileDir = profileDirOf(ctx)
  const binary = (): string | undefined => configValue<string>(config.binary)
  const entries = new Map<string, AccountEntry>()
  let problems: readonly string[] = []
  const effectiveConfigOf = (accountId: string | undefined) => (): readonly { label: string; value: string }[] => [
    { label: 'CLI 路径', value: binary() ?? '自动查找（AGY_BIN → PATH）' },
    { label: '私有目录', value: profileDir === undefined ? '不可用（读不到 profile 数据根）' : agyGeminiDirOf(profileDir, accountId) },
    ...(accountId === undefined ? problems.map(p => ({ label: '账号配置问题', value: p })) : [{ label: '账号 id', value: accountId }]),
  ]
  const open = (accountId: string | undefined, label: string | undefined): void => {
    // F013：取值时现读（不展开这个对象，展开会把 getter 定格）。
    const options = withLive({ runner: host.orkestRunner, profileDir, ...(accountId === undefined ? {} : { accountId }), ...(label === undefined ? {} : { label }) }, { binary })
    const handle = createAgyAdapter(options)
    const adapter = Object.assign(handle.adapter, { effectiveConfig: effectiveConfigOf(accountId) })
    const entry: AccountEntry = { accountId, handle, label, unregister: host.orkestExecutors.register(adapter) }
    entries.set(handle.profile.descriptor.id, entry)
  }
  const rename = (entry: AccountEntry, label: string | undefined): void => {
    if ((entry.label ?? '') === (label ?? '')) return
    entry.label = label
    entry.handle.profile.setLabel(label)
    // 同一适配器重新登记 = 描述符更新：注册表推送变化（Core 重建清单、组合名换新），旧的注销函数随之失效。
    entry.unregister = host.orkestExecutors.register(entry.handle.adapter)
  }
  const remove = async (key: string, entry: AccountEntry): Promise<void> => {
    entry.handle.close() // ① 关闸：在途的拉起 / 探测到 spawn 即被拒
    entry.unregister() // ② 注销（只删本次注册项）
    entries.delete(key)
    await disposeWithinBudget(entry.handle.disposeProcesses) // ③ 结束该账号的成员与探测进程；会话写所有权不释放（#19）
  }
  const sync = async (): Promise<void> => {
    const checked = validAccountsOf(configValue<readonly AgyAccountConfig[]>(config.accounts))
    for (const p of checked.problems) if (!problems.includes(p)) logger?.warn(p)
    problems = checked.problems
    const defaultEntry = entries.get(agyExecutorIdOf())
    if (defaultEntry !== undefined) rename(defaultEntry, labelOf(configValue<string>(config.label)))
    const removals: Promise<void>[] = []
    for (const [key, entry] of entries) if (entry.accountId !== undefined && !checked.accounts.some(a => a.id === entry.accountId)) removals.push(remove(key, entry))
    for (const account of checked.accounts) {
      const existing = entries.get(agyExecutorIdOf(account.id))
      if (existing === undefined) open(account.id, labelOf(account.label))
      else rename(existing, labelOf(account.label))
    }
    await Promise.all(removals)
  }
  open(undefined, labelOf(configValue<string>(config.label)))
  void sync()
  ctx.on('loader/volatile-update' as never, (() => sync()) as never)
  ctx.effect(() => async () => {
    const all = [...entries.entries()]
    for (const [, entry] of all) { entry.handle.close(); entry.unregister() }
    entries.clear()
    await Promise.all(all.map(([, entry]) => disposeWithinBudget(entry.handle.disposeProcesses)))
  }, 'orkest-executor-agy.unregister')
}

const labelOf = (raw: string | undefined): string | undefined => raw === undefined || raw.trim() === '' ? undefined : raw.trim()

export { AGY_DESCRIPTOR, AGY_DISPLAY_NAME, AGY_EXECUTOR_ID, AGY_OWNER_PACKAGE, DECLARED, MID_TURN_UNSUPPORTED, PERSISTENT_APPROVAL_UNAVAILABLE, STATIC_REASONS, TIER_EXCEPTIONS, TMP_AND_SEARCH_UNPROMPTED, UNPROMPTED_TOOL_CLASSES } from './capabilities.ts'
export { BACKGROUND_TOOLS, OTHER_TOOL_ALLOWLIST, SUBAGENT_TOOLS, isForbiddenToolCall, isTempPath, toolNameOf, unapprovedResult } from './forbidden.ts'
export { AGY_HOME_SUBDIR, FORBIDDEN_DIRS, MCP_CONFIG_FILE, RULES_FILE, agyGeminiDirOf, agyPrivateHomeOf, preparePrivateDir, verifyPrivateContent } from './private-dir.ts'
export { AGY_ACP_AGENT_NAME, AUTH_REQUIRED_CODE, ONBOARDING_COPY, PROBE_STEP_MS, SIGNED_OUT_COPY, agentInfoMismatch, readProbe, removeSessionTraces } from './probe.ts'
export { ACP_ARGS, AGY_BIN_ENV, AgyProfile, DETECTION_TTL_MS, MEMBER_MODE, RATE_LIMITS_UNAVAILABLE, agyDisplayNameOf, agyProfile, promptFailureOf } from './profile.ts'
export type { AgyProfileOptions } from './profile.ts'
export type { AgyCatalog, ProbeReading } from './probe.ts'
export type { PrivateDirVerdict } from './private-dir.ts'
export { AGY_RATE_LIMITS_NOTE, USAGE_TIMEOUT_MS, parseAgyUsage, readAgyUsage } from './usage.ts'
export type { AgyUsageReading } from './usage.ts'
