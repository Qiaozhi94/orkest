/**
 * `createCodexAdapter`：codex 适配器的装配（T016–T019）。
 *
 * 分工（design §2 的职责表）：
 * - 进程：`runner.spawn` / `runner.run`（→ `ctx.subprocess`），本文件**不 spawn**；
 * - 协议：`session.ts` / `mapping.ts` / `frames.ts`；
 * - 机器知识（CLI 路径、版本、登录、额度）：`detect.ts` / `account.ts`。
 *
 * `probe()` 只做只读探测（一次 `--version`），**不拉起 app-server**；需要账户 / 额度 / 模型目录时
 * 由 `runtimeInfo()` 起一个有界的一次性查询进程。这样「能力位探测」不会为了读数而新建线程或写盘。
 */

import { detectionToRuntimeInfo, failureClassOf, type CliDetection, type CliSpec } from '@qiaozhi/orkest-cli-detection'
import { DEFAULT_APPROVAL_TIER, type AdapterProbe, type AdapterRuntimeInfo } from '@qiaozhi/orkest-contracts'

import { checkPrivateAuthorization, readAccountSnapshot, requirePrivateAuth, type AccountSnapshot } from './account.ts'
import { codexDescriptor, codexProbe } from './capabilities.ts'
import { detectCodex } from './detect.ts'
import { serviceError } from './errors.ts'
import { APPROVALS_REVIEWER, approvalPolicyFor } from './frames.ts'
import { codexAccountUnavailable, preparePrivateLaunch, privateRunner, readCodexHost } from './private-account.ts'
import { CodexPrivateLogin } from './private-login.ts'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'

import { CodexSession } from './session.ts'
import {
  CODEX_BIN_ENV,
  CODEX_EXECUTOR_ID,
  CODEX_OWNER_PACKAGE,
  CODEX_VERIFIED_RANGE,
  DEFAULT_SANDBOX,
  DETECTION_TTL_MS,
  type AdapterSealedOpenInput,
  type CodexAdapter,
  type CodexAdapterOptions,
} from './types.ts'

/**
 * CLI 安装目录（封闭形态的权限白名单要放行它，DQ-013 ①）：npm 装的 codex 的 `bin/codex` 是指向
 * `…/@openai/codex/bin/codex.js` 的符号链接，取真实路径往上两级；解析不了就按给定路径往上两级。
 */
function installDirOf(cliPath: string): string {
  let real = cliPath
  try {
    real = realpathSync(cliPath)
  } catch {
    /* 路径不存在（测试替身）或无权解析：按给定路径推 */
  }
  return dirname(dirname(real))
}

/** 合并两处环境注入（适配器配置在前，调用方显式传入在后并覆盖）。 */
function mergeEnv(
  base: Readonly<Record<string, string>> | undefined,
  extra: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  if (base === undefined) return extra
  if (extra === undefined) return base
  return { ...base, ...extra }
}

/**
 * 造一个 codex 适配器。
 * @param options - runner（必需）、CLI 路径 / 版本范围 / 沙箱策略 / 环境 / 时钟。审批策略按每次请求的审批档下发（F018），
 *   不由适配器级选项决定。
 */
export function createCodexAdapter(options: CodexAdapterOptions): CodexAdapter {
  const privateAccount = options.privateAccount
  const runner = privateAccount === undefined ? options.runner : privateRunner(options.runner, privateAccount)
  const now = options.now ?? (() => Date.now())
  const executorId = options.executorId ?? CODEX_EXECUTOR_ID
  /** `approvals_active` 按缺省档评估（一个位表达不了逐任务的档位）：探测证据只取同一下发策略的会话。 */
  const defaultTierPolicy = approvalPolicyFor(DEFAULT_APPROVAL_TIER)
  const sandbox = options.sandbox ?? DEFAULT_SANDBOX
  // F013 T010：版本范围与路径在每次探测时现读（设置里改了，下一次探测生效）。
  const specOf = (): CliSpec => ({
    executorId,
    binEnv: CODEX_BIN_ENV,
    binNames: ['codex'],
    versionArgs: ['--version'],
    verifiedRange: options.verifiedRange ?? CODEX_VERIFIED_RANGE,
  })
  const live = new Set<CodexSession>()
  let cached: { detection: CliDetection; at: number; key: string } | undefined
  /** 本进程内 CLI 实报的审批策略（缺省档会话的 `thread/start|resume` 应答）——`approvals_active` 的硬证据。 */
  let observed: { observedApprovalPolicy?: string; observedSandbox?: string } | undefined

  // runner 的 cliPaths 优先于执行器自己的路径（F013）：一并进键，改了它下一次拉起即重测。
  const keyOf = (spec: CliSpec, cliPath: string | undefined): string => `${runner.cliPathOverride?.(spec.executorId) ?? ''}|${cliPath ?? ''}|${spec.verifiedRange ?? ''}`
  const detect = async (): Promise<CliDetection> => {
    const spec = specOf()
    const cliPath = options.cliPath
    const detection = await detectCodex(runner, spec, cliPath)
    cached = { detection, at: now(), key: keyOf(spec, cliPath) }
    return detection
  }
  const detectionFor = async (): Promise<CliDetection> => {
    // 缓存以当前路径与版本范围为键：设置改了就不等 TTL（F013 T010）。
    if (cached !== undefined && now() - cached.at < DETECTION_TTL_MS && cached.key === keyOf(specOf(), options.cliPath)) return cached.detection
    return detect()
  }
  const offlineInfo = (detection: CliDetection, runtimeId: string): AdapterRuntimeInfo => ({
    executorId,
    runtimeId,
    state: 'offline',
    reason: detection.reason ?? `${executorId} 离线（未给原因）`,
    observedAt: detection.observedAt,
  })
  const privatePlan = async (detection: CliDetection & { path: string }, cwd: string, env?: Readonly<Record<string, string>>) => (
    privateAccount === undefined ? undefined : preparePrivateLaunch({ account: privateAccount, runner, cliPath: detection.path, version: detection.version, cwd, env })
  )
  const launchPathOf = (detection: CliDetection): string => {
    if (detection.state !== 'offline' && detection.path !== undefined) return detection.path
    const reason = detection.reason ?? (detection.state === 'offline' ? `${executorId} 离线（未给原因）` : `${executorId} 探测到在线但没有可执行路径：无法拉起 app-server`)
    if (privateAccount !== undefined) throw codexAccountUnavailable(executorId, reason)
    throw serviceError(detection.state === 'offline' ? (failureClassOf(detection) ?? 'missing_binary') : 'protocol', reason)
  }
  let authRevision = 0
  const accountChanged = (): void => { authRevision++; options.onAccountChanged?.() }
  const login = privateAccount === undefined ? undefined : new CodexPrivateLogin({
    executorId, runner, current: () => privateAccount.isCurrent?.() !== false,
    changed: accountChanged,
    checkHost: () => privateAccount.readHost?.() ?? readCodexHost(runner, process.cwd(), privateAccount.profileDir),
    prepare: async () => {
      const detection = await detect()
      return preparePrivateLaunch({ account: privateAccount, runner, cliPath: launchPathOf(detection), version: detection.version, cwd: process.cwd(), env: options.env })
    },
  })
  const checkedPlan = async (workspace: string, env?: Readonly<Record<string, string>>) => {
    const detection = await detect()
    const launch = await privatePlan({ ...detection, path: launchPathOf(detection) }, workspace, env)
    if (launch === undefined) throw codexAccountUnavailable(executorId, '缺少 Codex 私有账号拉起配置')
    return launch
  }
  const runtimeOf = (detection: CliDetection, snapshot: AccountSnapshot): AdapterRuntimeInfo => ({
    ...detectionToRuntimeInfo(detection, runner.runtimeId, {
      auth: snapshot.auth,
      rateLimits: snapshot.rateLimits,
      rateLimitsNote: snapshot.rateLimitsNote,
      ...(snapshot.rateLimitsObservedAt === undefined ? {} : { rateLimitsObservedAt: snapshot.rateLimitsObservedAt }),
      ...(snapshot.availableModels === undefined ? {} : { availableModels: snapshot.availableModels }),
      ...(snapshot.modelEfforts === undefined ? {} : { modelEfforts: snapshot.modelEfforts }),
      catalog: snapshot.catalog,
      ...(snapshot.defaultModel === undefined ? {} : { defaultModel: snapshot.defaultModel }),
    }),
    ...(snapshot.codexAccount === undefined ? {} : { codexAccount: snapshot.codexAccount }),
  })

  return {
    descriptor: codexDescriptor(executorId, CODEX_OWNER_PACKAGE),
    ...(login === undefined ? {} : {
      codexLogin: login.handle.bind(login),
      codexAuthRevision: () => authRevision,
      requiresRecordedWorkspace: true,
      checkCodexAccount: async (workspace: string) => { await checkPrivateAuthorization(runner, await checkedPlan(workspace, options.env), executorId) },
    }),

    async probe(): Promise<AdapterProbe> {
      const detection = await detect()
      if (privateAccount !== undefined && (privateAccount.profileDir === undefined || privateAccount.isCurrent?.() === false)) {
        return { executorId, state: 'offline', offlineReason: 'Codex 额外账号或私有目录不可用', capabilities: {}, reasons: {}, observedAt: now() }
      }
      return codexProbe(detection, { approvalPolicy: defaultTierPolicy, sandbox, ...observed })
    },

    async runtimeInfo(probe: AdapterProbe, publish): Promise<AdapterRuntimeInfo> {
      const runtimeId = runner.runtimeId
      if (probe.state === 'offline') {
        return {
          executorId,
          runtimeId,
          state: 'offline',
          reason: probe.offlineReason ?? `${executorId} 离线（未给原因）`,
          observedAt: probe.observedAt,
        }
      }
      const detection = await detectionFor()
      if (detection.state === 'offline' || detection.path === undefined) return offlineInfo(detection, runtimeId)
      const cwd = process.cwd()
      let launch
      try { launch = await privatePlan({ ...detection, path: detection.path }, cwd, options.env) } catch (error) {
        const reason = error instanceof Error ? error.message : '私有 Codex 目录不可用'
        const observedAt = now()
        return { executorId, runtimeId, state: 'offline', reason, observedAt, codexAccount: { state: 'unavailable', reason, observedAt } }
      }
      const snapshot = await readAccountSnapshot({
        runner,
        cliPath: detection.path,
        // 只读查询不需要工作区语义；用宿主 cwd（app-server 只在 `thread/start` 才用 cwd）。
        cwd,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(launch === undefined ? {} : { privateRead: { launch, executorId, publish: basis => publish?.(runtimeOf(detection, basis)) } }),
      })
      return runtimeOf(detection, snapshot)
    },

    async open(input) {
      const acceptedAt = now()
      const detection = await detect()
      const path = launchPathOf(detection)
      const env = mergeEnv(options.env, input.env)
      const launch = await privatePlan({ ...detection, path }, input.workspace, env)
      const launchAuthRevision = authRevision
      const session = new CodexSession({
        runner,
        executorId,
        cliPath: path,
        workspace: input.workspace,
        ...(env === undefined ? {} : { env }),
        ...(launch === undefined ? {} : {
          privateLaunch: launch,
          onAccountChanged: accountChanged,
          checkAccount: async (connection): Promise<'ready' | 'restart'> => {
            const current = await checkedPlan(input.workspace, mergeEnv(options.env, input.env))
            if (current.signature !== launch.signature || launchAuthRevision !== authRevision) {
              await checkPrivateAuthorization(runner, current, executorId)
              return 'restart'
            }
            await requirePrivateAuth(connection, executorId)
            return 'ready'
          },
        }),
        model: input.model ?? options.model,
        effort: input.effort ?? options.effort,
        sandbox,
        acceptedAt,
        now,
        ...(options.stopEscalationMs === undefined ? {} : { stopEscalationMs: options.stopEscalationMs }),
        onThreadStarted: evidence => {
          options.logApproval?.(`[codex.approval] ${JSON.stringify({
            executorId,
            method: input.resumeSessionId === undefined ? 'thread/start' : 'thread/resume',
            approvalTier: input.approvalTier ?? DEFAULT_APPROVAL_TIER,
            requestedApprovalPolicy: evidence.requestedApprovalPolicy,
            requestedReviewer: APPROVALS_REVIEWER,
            requestedSandbox: sandbox,
            reportedApprovalPolicy: ['untrusted', 'on-request', 'on-failure', 'never'].includes(evidence.approvalPolicy ?? '') ? evidence.approvalPolicy : null,
            reportedSandbox: ['readOnly', 'workspaceWrite', 'dangerFullAccess', 'externalSandbox', 'read-only', 'workspace-write', 'danger-full-access'].includes(evidence.sandbox ?? '') ? evidence.sandbox : null,
          })}`)
          // 严格档会话实报 untrusted 是本次下发的回显，不是本机证据：拿来评估会把标准档成员误报成「本机启用审批」。
          if (evidence.requestedApprovalPolicy !== defaultTierPolicy) return
          observed = {
            ...(evidence.approvalPolicy === undefined ? {} : { observedApprovalPolicy: evidence.approvalPolicy }),
            ...(evidence.sandbox === undefined ? {} : { observedSandbox: evidence.sandbox }),
          }
        },
        onClosed: () => { live.delete(session) },
      })
      live.add(session)
      await session.begin(input)
      return session
    },

    async openSealed(input: AdapterSealedOpenInput) {
      const acceptedAt = now()
      const detection = await detect()
      const path = launchPathOf(detection)
      const launch = await privatePlan({ ...detection, path }, input.workspace, options.env)
      const session = new CodexSession({
        runner,
        executorId,
        cliPath: path,
        workspace: input.workspace,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(launch === undefined ? {} : { privateLaunch: launch }),
        model: input.model ?? options.model,
        effort: input.effort ?? options.effort,
        acceptedAt,
        now,
        ...(options.stopEscalationMs === undefined ? {} : { stopEscalationMs: options.stopEscalationMs }),
        sealed: true,
        onClosed: () => { live.delete(session) },
      })
      live.add(session)
      await session.beginSealed(input, installDirOf(path))
      return session
    },

    async disposeAll(): Promise<void> {
      await login?.close()
      await Promise.all([...live].map(session => session.dispose()))
      if (privateAccount !== undefined) await runner.disposeAll()
      live.clear()
    },
  }
}
