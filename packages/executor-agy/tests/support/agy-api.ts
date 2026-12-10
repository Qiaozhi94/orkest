/**
 * F047 验收轨定义的 `@qiaozhi/orkest-executor-agy` 最小公开接口（实现轨照此实现；各测试文件头注释列出各自用到的部分）。
 * 只依赖已有包的现有公开类型；`AcpAgentProfile.afterOpen` 与 `isForbiddenToolCall` / `unapprovedResult` 的 `locations` 入参按
 * 实现轨 T018 已定的形状（协调方 2026-11-23 转告）。被测模块在用例内 `await import()`，本文件只有类型。
 *
 * | 模块 | 导出 | 签名 / 含义 |
 * |---|---|---|
 * | `index.ts` | `name` | `'@qiaozhi/orkest-executor-agy'`（插件行名 = 包名） |
 * | | `inject` | `readonly string[]`，含 `orkestRunner`、`orkestExecutors` |
 * | | `Config` | Schemastery：`binary`（CLI 路径覆盖，volatile） |
 * | | `apply(ctx, config?)` | 插件入口：`createAgyAdapter` → `ctx.orkestExecutors.register` |
 * | | `createAgyAdapter(o)` | `(AgyProfileOptions & { timeouts? }) => AgyAdapterHandle`；同 `createOpencodeAdapter` |
 * | `profile.ts` | `agyProfile(o)` | `(AgyProfileOptions) => AgyProfile`（`AcpAgentProfile` + `afterOpen`） |
 * | `private-dir.ts` | `AGY_HOME_SUBDIR` | `join('orkest', 'agy-home')` |
 * | | `agyPrivateHomeOf(profileDir)` | `<profileDir>/orkest/agy-home` |
 * | | `agyGeminiDirOf(profileDir)` | `<profileDir>/orkest/agy-home/.gemini`（拉起的 `--gemini-dir`） |
 * | | `preparePrivateDir({ profileDir, userHome })` | 确保（不存在即建、0700）+ 核验；`PrivateDirVerdict` |
 * | | `verifyPrivateContent(geminiDir)` | 内容核验（design §7 (g)）：不通过返回原因（写明哪一项），通过返回 undefined |
 * | `forbidden.ts` | `SUBAGENT_TOOLS` / `BACKGROUND_TOOLS` / `OTHER_TOOL_ALLOWLIST` | 子代理五个、定时 / 后台三个、`kind: other` 放行名单（T019 登记） |
 * | | `isForbiddenToolCall(call)` | 禁用工具判定：命中返回原因 |
 * | | `unapprovedResult(call)` | 严格档运行期闸判据：该问而未问即返回原因 |
 * | | `isTempPath(path)` | 规整 + 父目录 realpath 后是否在 `realpath(os.tmpdir())` 或 `realpath('/tmp')` 之下 |
 * | `capabilities.ts` | `AGY_EXECUTOR_ID` / `AGY_DISPLAY_NAME` / `AGY_OWNER_PACKAGE` | `'agy'` / `'agy'` / 包名 |
 * | | `DECLARED` / `STATIC_REASONS` | 能力位声明与原因（`CapabilityBits` / `Partial<Record<CapabilityId, string>>`） |
 * | | `UNPROMPTED_TOOL_CLASSES` / `TIER_EXCEPTIONS` / `PERSISTENT_APPROVAL_UNAVAILABLE` | F018 IR-002 声明与置灰文案 |
 * | `probe.ts` | （经 `profile.probe()` / `runtimeInfo()` 测；不另定导出） | 只读探测：版本、四态、能力形状、逐模型深度、订阅等级、痕迹清理 |
 */
import type { AdapterProbe, AdapterRuntimeInfo, CapabilityBits, CapabilityId, ApprovalTier } from '@qiaozhi/orkest-contracts'
import type { AcpAgentProfile, AcpLaunchInput, AcpLaunchPlan, AcpTimeouts, ExecutorAdapter, ExecutorSession, AdapterOpenInput } from '@qiaozhi/orkest-executor-acp'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

/** 工具调用首帧里档案关心的字段（T018：`locations` 照 ACP `tool_call` 原字段，对象数组取 `.path`）。 */
export interface AgyToolCall {
  readonly title?: string
  readonly kind?: string
  readonly locations?: readonly { readonly path: string; readonly line?: number }[]
}

/** `afterOpen` 的连接最小面（T018）。 */
export interface AfterOpenConn {
  setSessionConfigOption(p: { sessionId: string; configId: string; value: string }): Promise<{ configOptions?: unknown }>
}

export interface AgyProfileOptions {
  readonly runner: LocalRunner
  /** dsh profile 数据根（`ProfileContext.dir`）；缺省 = 拿不到 → 私有目录不可用、拒绝拉起（不退回任何别的目录）。 */
  readonly profileDir: string | undefined
  /** agy 路径覆盖（缺省按 runner 的探测：`cliPaths.agy` → PATH）。 */
  readonly binary?: string
  /** 用户家目录（测试注入；缺省 `os.homedir()`）：只用于「私有目录不得是用户 `~/.gemini` 或其子目录」的核验，不传给成员进程。 */
  readonly userHome?: string
  readonly now?: () => number
  /** 只读探测每一步的等待上限（ms；产品缺省 PROBE_STEP_MS）。F047-CODE-015 用例用小值让卡住的探测快速超时。 */
  readonly probeStepMs?: number
}

export type AgyProfile = AcpAgentProfile & {
  /** T018 钩子：建会话 / 续接之后、按轮覆盖之前；agy 在这里 `set_config_option mode = default`，返回其 `configOptions`。 */
  afterOpen(conn: AfterOpenConn, sessionId: string): Promise<unknown>
}

export interface AgyAdapterHandle {
  readonly adapter: ExecutorAdapter & { open(input: AdapterOpenInput): Promise<ExecutorSession> }
  readonly profile: AgyProfile
  disposeProcesses(): Promise<void>
}

export type PrivateDirVerdict = { readonly ok: true; readonly home: string; readonly geminiDir: string } | { readonly ok: false; readonly reason: string }

export interface IndexModule {
  readonly name: string
  readonly inject: readonly string[]
  readonly Config: { readonly dict: Record<string, { readonly meta?: { readonly volatile?: boolean } }> }
  apply(ctx: unknown, config?: unknown): void
  createAgyAdapter(options: AgyProfileOptions & { readonly timeouts?: Partial<AcpTimeouts> }): AgyAdapterHandle
}

export interface ProfileModule { agyProfile(options: AgyProfileOptions): AgyProfile }

export interface PrivateDirModule {
  readonly AGY_HOME_SUBDIR: string
  agyPrivateHomeOf(profileDir: string): string
  agyGeminiDirOf(profileDir: string): string
  preparePrivateDir(input: { readonly profileDir: string | undefined; readonly userHome: string }): Promise<PrivateDirVerdict>
  verifyPrivateContent(geminiDir: string): Promise<string | undefined>
}

export interface ForbiddenModule {
  readonly SUBAGENT_TOOLS: readonly string[]
  readonly BACKGROUND_TOOLS: readonly string[]
  readonly OTHER_TOOL_ALLOWLIST: readonly string[]
  isForbiddenToolCall(call: AgyToolCall): string | undefined
  unapprovedResult(call: AgyToolCall): string | undefined
  isTempPath(path: string): boolean
}

export interface CapabilitiesModule {
  readonly AGY_EXECUTOR_ID: string
  readonly AGY_DISPLAY_NAME: string
  readonly AGY_OWNER_PACKAGE: string
  readonly DECLARED: CapabilityBits
  readonly STATIC_REASONS: Partial<Record<CapabilityId, string>>
  readonly UNPROMPTED_TOOL_CLASSES: readonly string[]
  readonly TIER_EXCEPTIONS: Readonly<Partial<Record<ApprovalTier, string>>>
  readonly PERSISTENT_APPROVAL_UNAVAILABLE: string
}

export type { AdapterProbe, AdapterRuntimeInfo, AcpLaunchInput, AcpLaunchPlan }
