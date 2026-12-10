/**
 * zcode 适配器（F008 design §2）：载体 + runner.spawn → 执行器服务可注册的适配器。
 *
 * `open()` 返回即「已受理」：拉起成员进程就返回，私有库核验、建会话与首轮在会话里后台推进（R-001 回灌第 2 条）。
 * 成员进程只经 `spawnMember`（隔离项与私有库最后合并，静默失效第 16 条）；每个成员进程一个全新的私有库文件。
 * 进程一律经 runner（底层 `ctx.subprocess`），本文件没有 spawn。
 */

import { withLive } from '@qiaozhi/orkest-contracts'
import { CLI_DEFAULT_MODEL, ExecutorServiceError, comboRefOf, executorFailure } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, ExecutorDescriptor } from '@qiaozhi/orkest-contracts'
import { detectionFailure } from '@qiaozhi/orkest-cli-detection'
import type { CliDetection } from '@qiaozhi/orkest-cli-detection'
import { HOST_TOOLS_ENV, hostToolsStubLaunch } from '@qiaozhi/orkest-host-tools-stub'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { DECLARED, PERSISTENT_APPROVAL_UNAVAILABLE, UNPROMPTED_TOOL_CLASSES, ZCODE_DISPLAY_NAME, ZCODE_EXECUTOR_ID, ZCODE_OWNER_PACKAGE, tierExceptionsOf } from './capabilities.ts'
import type { CarrierFs } from './carrier.ts'
import { ensurePrivateDbRoot, newInstanceTag, privateDbPathFor, removePrivateDb } from './isolation.ts'
import { effortRefusal } from './failures.ts'
import { MIN_VERIFIED_VERSION, ZcodeProbe } from './probe.ts'
import { readApprovals } from './settings.ts'
import { ZcodeSession } from './session.ts'
import type { ZcodeHostToolMount } from './session-options.ts'
import { spawnMember } from './transport.ts'
import type { ZcodeSpawn } from './transport.ts'
import { DEFAULT_TIMEOUTS } from './types.ts'
import type { AdapterOpenInput, ExecutorAdapter, ZcodeTimeouts } from './types.ts'

/** 宿主工具桩在 `mcpServers` 里的名字（模型看到 `mcp__orkest__<工具>`）。 */
export const HOST_TOOLS_SERVER_NAME = 'orkest'

export interface ZcodeAdapterOptions {
  readonly runner: LocalRunner
  /** 进程入口（缺省 `runner.spawn`；插件包装它以便卸载时回收）。 */
  readonly spawn: ZcodeSpawn
  /** 私有会话库目录（`sessionDbRoot`）；没有即拒绝拉起成员（不退回系统临时目录，D3）。 */
  readonly sessionDbRoot?: string
  readonly binary?: string
  readonly verifiedRange?: string
  readonly timeouts?: Partial<ZcodeTimeouts>
  readonly fs?: CarrierFs
  readonly pathEnv?: string
  readonly home?: string
}

export class ZcodeAdapter implements ExecutorAdapter {
  readonly descriptor: ExecutorDescriptor
  readonly requiresRecordedWorkspace = false
  readonly probeState: ZcodeProbe
  readonly #o: ZcodeAdapterOptions
  readonly #tag = newInstanceTag()
  /** 本实例活着的成员进程的私有库（启动清理跳过它们）。 */
  readonly live = new Set<string>()
  #seq = 0

  constructor(options: ZcodeAdapterOptions) {
    this.#o = options
    const hooks = readApprovals(options.home === undefined ? {} : { home: options.home }).hooks
    this.descriptor = {
      id: ZCODE_EXECUTOR_ID,
      ownerPackage: ZCODE_OWNER_PACKAGE,
      protocolFamily: 'zcode_app_server',
      capabilities: DECLARED,
      unprompted_tool_classes: UNPROMPTED_TOOL_CLASSES,
      tier_exceptions: tierExceptionsOf(hooks),
    }
    // F013 T010：路径与版本范围取值时现读（设置里改了，下一次探测生效）；不展开，展开会把 getter 定格。
    this.probeState = new ZcodeProbe(withLive({
      runner: options.runner,
      spawn: options.spawn,
      ...(options.fs === undefined ? {} : { fs: options.fs }),
      ...(options.pathEnv === undefined ? {} : { pathEnv: options.pathEnv }),
      ...(options.home === undefined ? {} : { home: options.home }),
    }, { binary: () => this.#o.binary, verifiedRange: () => this.#o.verifiedRange }))
  }

  probe(): Promise<AdapterProbe> {
    return this.probeState.probe()
  }

  runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    return this.probeState.runtimeInfo(probe, this.#o.runner.runtimeId)
  }

  async open(input: AdapterOpenInput): Promise<ZcodeSession> {
    const started = Date.now()
    const detection = await this.probeState.detectionForLaunch()
    const failure = launchFailure(detection)
    if (failure !== undefined) throw failure
    const comboRefFor = (effort: string): string => comboRefOf({ executorId: ZCODE_EXECUTOR_ID, model: input.model ?? CLI_DEFAULT_MODEL, effort, ...(input.configId === undefined ? {} : { configId: input.configId }) })
    const efforts = (): ReturnType<typeof effortsOf> => effortsOf(this.probeState.models)
    // 深度不在当前默认模型的档位里：拉起之前同步拒绝，交付按 start_rejected 结算（不落成 start_interrupted，#13 同类；D1 ④）。
    if (input.effort !== undefined) {
      const refusal = effortRefusal(efforts(), input.effort, comboRefFor(input.effort))
      if (refusal !== undefined) {
        console.warn(`[orkest-executor-zcode] 拒绝拉起成员：${refusal.message}`)
        throw refusal
      }
    }
    const root = this.#o.sessionDbRoot
    if (root === undefined) throw new ExecutorServiceError({ code: 'protocol', message: 'zcode 私有会话库目录未配置（sessionDbRoot 且无 profile 数据根）：拒绝拉起成员，不退回用户默认库' })
    await ensurePrivateDbRoot(root)
    this.#seq += 1
    const privateDbPath = privateDbPathFor(root, this.#o.runner.runtimeId, this.#tag, this.#seq)
    const detectMs = Date.now() - started
    const holder: { session?: ZcodeSession } = {}
    let client: ReturnType<typeof spawnMember>
    try {
      client = spawnMember({
        spawn: this.#o.spawn,
        shim: detection.path as string,
        cwd: input.workspace,
        privateDbPath,
        ...(input.env === undefined ? {} : { callerEnv: input.env }),
        observer: {
          notification: (method, params) => { holder.session?.notify(method, params) },
          diagnostic: (kind, detail) => { holder.session?.diagnostic(kind, detail) },
        },
      })
    } catch (error) {
      throw asFailure(error)
    }
    this.live.add(privateDbPath)
    const hostTools = mountOf(input)
    const session = new ZcodeSession({
      executorId: this.descriptor.id,
      displayName: ZCODE_DISPLAY_NAME,
      client,
      workspace: input.workspace,
      prompt: input.prompt,
      persistentApprovalUnavailable: PERSISTENT_APPROVAL_UNAVAILABLE,
      timeouts: { ...DEFAULT_TIMEOUTS, ...this.#o.timeouts }, // F013 T010：每次开会话现读（单轮空闲超时可在设置里改）
      timings: { detectMs },
      efforts,
      comboRefFor,
      ...(input.resumeSessionId === undefined ? {} : { resumeSessionId: input.resumeSessionId }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(hostTools === undefined ? {} : { hostTools }),
      onClosed: ({ disposed }) => {
        this.live.delete(privateDbPath)
        // 正常释放删库；异常退出保留以便排查，下次插件启动清理 7 天前的残留（FR-012）。
        if (disposed) void removePrivateDb(privateDbPath)
      },
    })
    holder.session = session
    void session.start()
    return session
  }
}

/** 探测所得的当前默认模型深度（读不到就不核对）。 */
function effortsOf(models: ZcodeProbe['models']): { levels: readonly string[]; modelLabel?: string } | undefined {
  if (models === undefined || models.efforts.length === 0) return undefined
  const modelLabel = models.currentLabel ?? models.currentModel
  return { levels: models.efforts, ...(modelLabel === undefined ? {} : { modelLabel }) }
}

/** 宿主工具挂载：没有工具或没有回调即不挂。 */
function mountOf(input: AdapterOpenInput): ZcodeHostToolMount | undefined {
  const specs = input.hostTools
  if (specs === undefined || specs.length === 0 || input.onHostToolCall === undefined) return undefined
  const launch = hostToolsStubLaunch(specs)
  return {
    names: specs.map(spec => spec.name),
    server: { name: HOST_TOOLS_SERVER_NAME, command: launch.command, args: launch.args, env: [{ name: HOST_TOOLS_ENV, value: launch.env[HOST_TOOLS_ENV] ?? '[]' }] },
    onCall: input.onHostToolCall,
  }
}

/** 拉起前的失败判定：离线按探测分类；版本低于下限 → incompatible_version；只是高于已验证范围 → 只告警、照常拉起。 */
export function launchFailure(detection: CliDetection): ExecutorServiceError | undefined {
  if (detection.state === 'offline') {
    const failure = detectionFailure(detection)
    return new ExecutorServiceError({ code: failure?.class ?? 'protocol', message: failure?.message ?? detection.reason ?? 'zcode 离线' })
  }
  if (detection.path === undefined) return new ExecutorServiceError({ code: 'missing_binary', message: '探测结论为在线却没有 zcode-app-cli 路径，拒绝启动' })
  if (detection.version !== undefined && compareVersion(detection.version, MIN_VERIFIED_VERSION) < 0) {
    return new ExecutorServiceError({ code: 'incompatible_version', message: `zcode-app-cli ${detection.version} 低于已验证下限 ${MIN_VERIFIED_VERSION}：拒绝启动（已验证 3.11.2-22 / 运行时 0.16.5）` })
  }
  return undefined
}

function compareVersion(left: string, right: string): number {
  const parse = (v: string): number[] => (/(\d+)\.(\d+)\.(\d+)/u.exec(v) ?? []).slice(1).map(Number)
  const a = parse(left)
  const b = parse(right)
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0) ? -1 : 1
  return 0
}

function asFailure(error: unknown): ExecutorServiceError {
  if (error instanceof ExecutorServiceError) return error
  const failure = executorFailure(error)
  return new ExecutorServiceError({ code: failure.class, message: failure.message, ...(failure.detail === undefined ? {} : { details: failure.detail }) })
}
