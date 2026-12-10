/**
 * OpenCode 深度目录的读取（F040 FR-003 / FR-006 / design §4「只读探测客户端」§5）。
 *
 * 一次读取 = 拉起一个只读探测进程（隔离同成员进程）→ 一个空会话里逐个切模型、读 `thought_level` 的可选值 → 删会话 → 结束进程。
 * - 单飞：同一时刻至多一次读取，后到的请求（含后台自动读取）合并上去、拿同一个结果；
 * - 会话 id 在 `session/new` 返回即记进 `probe_sessions`；读完、超时、异常三条路径都删，删掉即删记录；删不掉记告警、留给启动补删；
 * - 2.x 进程活着用 ACP `session/delete`，否则（及 1.x，ACP 无 delete）用 `opencode session delete <id>`（2.x `--standalone`、1.x `--pure`），
 *   同一隔离环境、同一 cwd，经 runner（底层 `ctx.subprocess`）；不用私有服务 HTTP 删除（1.x 拿不到端口，F007 P9）；
 * - 整轮上限 {@link EFFORT_PROBE_TOTAL_MS}：超时保存已读、先删会话再结束进程；单模型失败计数、继续下一个。
 * 探测进程类型上发不出对话（`AcpReadOnlyClient`），不消耗模型额度。
 */


import { parseVersion } from '@qiaozhi/orkest-cli-detection'
import type { ModelEffortsRefresh } from '@qiaozhi/orkest-contracts'
import { configOptionOf, createReadOnlyClient, createRedactor } from '@qiaozhi/orkest-executor-acp'
import type { AcpReadOnlyClient } from '@qiaozhi/orkest-executor-acp'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import type { OpencodeMajor } from '../version.ts'
import type { EffortStore } from './store.ts'
import { ensureProbeDir } from '../v2/private-dir.ts'

/** 整轮上限（NFR-001：100 个模型 30 秒内；实测 53 个 1.7 s、64 个 1.6 s）。 */
export const EFFORT_PROBE_TOTAL_MS = 30_000
/** 单个请求的时限。 */
export const EFFORT_PROBE_STEP_MS = 10_000
/** CLI 删除会话的时限。 */
export const PROBE_DELETE_TIMEOUT_MS = 30_000

/** 拉起一个探测进程所需的一切（档案按主版本给出，与成员同一套隔离）。 */
export interface ProbeLaunch {
  readonly major: OpencodeMajor
  readonly binary: string
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
}

export interface EffortCatalogDeps {
  readonly runner: Pick<LocalRunner, 'spawn' | 'run'>
  readonly store: EffortStore
  readonly log: (message: string) => void
  readonly totalMs?: number
  readonly stepMs?: number
}

/** CLI 删除会话的参数（2.x 不连用户后台服务；1.x 不加载插件）。 */
export function sessionDeleteArgs(major: OpencodeMajor, id: string): string[] {
  return ['session', 'delete', id, major === 2 ? '--standalone' : '--pure']
}

/**
 * F040-CODE-007：切模型后的回执——必须是 configOptions 数组、model 项的当前值就是请求的模型，否则抛错（该模型按失败计、不写，原缓存保留）；
 * 切换已确认时 thought_level 项缺省即「无深度」（OpenCode 对无深度模型不给该项）。
 */
function effortsAfterSwitch(options: unknown, model: string): readonly string[] {
  if (!Array.isArray(options)) throw new Error('回执没有 configOptions')
  const current = configOptionOf(options, 'model')?.currentValue
  if (current !== model) throw new Error(`没有切到该模型（回执当前模型 ${String(current)}）`)
  return configOptionOf(options, 'thought_level')?.values ?? []
}

/** F040-CODE-013：探测会话删除连续失败的上限（到了就清记录、写明手动删除），以及「会话已不存在」的输出特征。 */
export const PROBE_DELETE_MAX_ATTEMPTS = 5
const SESSION_GONE = /session not found|not found: ses_|does not exist|NotFoundError/iu

const DEADLINE = Symbol('整轮到点')

/** 到点即以 {@link DEADLINE} 拒绝（不再等单步上限）。 */
function beforeDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  // 不 unref：等到点的这一刻可能只剩它在跑（Node 22 会把空事件循环里挂着的 Promise 判为取消）；竞争结束即在 finally 清掉。
  const due = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(DEADLINE) }, Math.max(0, deadline - Date.now())) })
  return Promise.race([promise, due]).finally(() => { clearTimeout(timer) })
}

/** F040-CODE-016：拉起环境里的秘密（1.x 成员口令）——运行日志与结论原因按值脱敏。 */
const secretsOf = (env: Readonly<Record<string, string>>): string[] => [env['OPENCODE_SERVER_PASSWORD']].filter((v): v is string => v !== undefined && v !== '')

export class EffortCatalog {
  readonly #d: EffortCatalogDeps
  #inflight: Promise<ModelEffortsRefresh> | undefined
  #inflightModels: ReadonlySet<string> = new Set()
  /** 当前这次读取 / 补删的脱敏（读取单飞，同一时刻只有一份）。 */
  #redact: (text: string) => string = text => text

  constructor(deps: EffortCatalogDeps) {
    this.#d = deps
  }

  /** 读取中（界面显示读取中）。 */
  get reading(): boolean {
    return this.#inflight !== undefined
  }

  /**
   * 读一批模型的档位；进行中的读取存在时不另起，返回它的结果（单飞，IR-001）。
   * @param launch - 拉起参数（读取开始时才求值）。
   * @param models - 要读的模型。
   */
  read(launch: () => Promise<ProbeLaunch>, models: readonly string[]): Promise<ModelEffortsRefresh> {
    // F040-CODE-017：只合并覆盖本次请求的进行中读取；不覆盖的先等它结束再单独读（不把别的模型的结论当成本次的）。
    const inflight = this.#inflight
    if (inflight !== undefined && models.every(model => this.#inflightModels.has(model))) return inflight
    const start = (): Promise<ModelEffortsRefresh> => {
      this.#inflightModels = new Set(models)
      const run = this.#read(launch, models).finally(() => { if (this.#inflight === run) this.#inflight = undefined })
      this.#inflight = run
      return run
    }
    return inflight === undefined ? start() : inflight.catch(() => undefined).then(() => this.read(launch, models))
  }

  /** 启动补删：上次没删掉的探测会话（宿主崩溃、删除失败）。 */
  async cleanup(launch: ProbeLaunch): Promise<void> {
    this.#redact = createRedactor(secretsOf(launch.env))
    for (const [id, record] of this.#d.store.probeSessions()) {
      // F040-CODE-013：别的主版本建的探测会话不按当前版本的命令删（留到那个版本在用时再删）。
      if (record.major !== undefined && record.major !== launch.major) continue
      await this.#deleteViaCli(launch, id, record.cwd ?? launch.cwd, record.attempts ?? 0)
    }
  }

  async #read(launch: () => Promise<ProbeLaunch>, models: readonly string[]): Promise<ModelEffortsRefresh> {
    if (models.length === 0) return { status: 'done', read: 0, failed: 0 }
    let plan: ProbeLaunch
    try {
      plan = await launch()
      this.#redact = createRedactor(secretsOf(plan.env))
    } catch (error) {
      return this.#finish(undefined, { status: 'failed', read: 0, failed: models.length, reason: messageOf(error) }, false)
    }
    try {
      await ensureProbeDir(plan.cwd)
    } catch (error) {
      return this.#finish(plan.major, { status: 'failed', read: 0, failed: models.length, reason: messageOf(error) }, true)
    }
    const proc = this.#d.runner.spawn({ argv: plan.argv, cwd: plan.cwd, env: plan.env })
    const client = createReadOnlyClient(proc, this.#d.stepMs ?? EFFORT_PROBE_STEP_MS, 'OpenCode 深度探测')
    const deadline = Date.now() + (this.#d.totalMs ?? EFFORT_PROBE_TOTAL_MS)
    let sessionId: string | undefined
    let canDelete = false
    let read = 0
    let failed = 0
    let reason: string | undefined
    try {
      const init = await client.initialize()
      const actual = init.agentInfo?.version === undefined ? undefined : parseVersion(init.agentInfo.version)?.major
      if (actual !== undefined && actual !== plan.major) throw new Error(`OpenCode 版本已变化（按 ${String(plan.major)}.x 拉起，实际是 ${init.agentInfo?.version ?? '?'}），请重新读取`)
      canDelete = hasDelete(init.agentCapabilities)
      const created = await client.newSession(plan.cwd)
      sessionId = created.sessionId
      await this.#d.store.rememberProbeSession(sessionId, { major: plan.major, cwd: plan.cwd, created_at: new Date().toISOString(), attempts: 0 })
      const modelOption = configOptionOf(created.configOptions, 'model')
      if (modelOption === undefined) throw new Error('会话回执里没有 model 配置项')
      const overdue = `整轮超过 ${String(this.#d.totalMs ?? EFFORT_PROBE_TOTAL_MS)}ms，已保存读到的部分`
      for (const model of models) {
        if (Date.now() > deadline) {
          reason = overdue
          failed += models.length - read - failed
          break
        }
        try {
          // F040-CODE-016：每一步等「单步上限」与「整轮剩余时间」里较小的那个，单个模型卡住时到点即止。
          const options = await beforeDeadline(client.setConfigOption(sessionId, modelOption.id, model), deadline)
          await this.#d.store.put(plan.major, model, effortsAfterSwitch(options, model), 'probe')
          read += 1
        } catch (error) {
          if (error === DEADLINE) {
            reason = overdue
            failed += models.length - read - failed
            break
          }
          failed += 1
          reason ??= `${model}：${messageOf(error)}`
        }
      }
    } catch (error) {
      reason = messageOf(error)
      failed = models.length - read
    }
    const deleted = await this.#deleteSession(client, plan, sessionId, canDelete && !proc.exited)
    await client.close()
    const status = read > 0 || (failed === 0 && reason === undefined) ? 'done' : 'failed'
    return this.#finish(plan.major, { status, read, failed, ...(reason === undefined ? {} : { reason }) }, deleted)
  }

  /** 删探测会话：进程活着且声明了 delete 走 ACP，否则走 CLI；删掉即删记录。返回是否已删（没有会话算已删）。 */
  async #deleteSession(client: AcpReadOnlyClient, plan: ProbeLaunch, sessionId: string | undefined, viaAcp: boolean): Promise<boolean> {
    if (sessionId === undefined) return true
    if (viaAcp) {
      try {
        await client.deleteSession(sessionId)
        await this.#d.store.forgetProbeSession(sessionId)
        return true
      } catch {
        /* 退回 CLI 删除 */
      }
    }
    await client.close()
    return this.#deleteViaCli(plan, sessionId, plan.cwd, 0)
  }

  async #deleteViaCli(plan: ProbeLaunch, id: string, cwd: string, attempts: number): Promise<boolean> {
    await ensureProbeDir(cwd).catch(() => undefined)
    try {
      const result = await this.#d.runner.run({ argv: [plan.binary, ...sessionDeleteArgs(plan.major, id)], cwd, env: plan.env, timeoutMs: PROBE_DELETE_TIMEOUT_MS })
      if (result.code === 0 && !result.timedOut) {
        await this.#d.store.forgetProbeSession(id)
        return true
      }
      // F040-CODE-013：会话已经不在（之前删过或被用户删了）就当已删，不再无限重试。
      if (SESSION_GONE.test(result.stderr)) {
        await this.#d.store.forgetProbeSession(id)
        return true
      }
      throw new Error(result.timedOut ? '超时' : `退出码 ${String(result.code)}：${result.stderr.trim().slice(0, 200)}`)
    } catch (error) {
      if (attempts + 1 >= PROBE_DELETE_MAX_ATTEMPTS) {
        await this.#d.store.forgetProbeSession(id)
        this.#log(`[orkest] OpenCode 深度探测会话 ${id} 已失败 ${String(attempts + 1)} 次，放弃自动删除（请手动 opencode session delete ${id}）：${messageOf(error)}`)
        return false
      }
      await this.#d.store.rememberProbeSession(id, { major: plan.major, cwd, attempts: attempts + 1 })
      this.#log(`[orkest] OpenCode 深度探测会话 ${id} 删除失败（第 ${String(attempts + 1)} 次，记录保留到下次启动再删）：${messageOf(error)}`)
      return false
    }
  }

  /** TR-001：一行运行日志。 */
  #finish(major: OpencodeMajor | undefined, result: ModelEffortsRefresh, deleted: boolean): ModelEffortsRefresh {
    const version = major === undefined ? '' : `（${String(major)}.x）`
    this.#log(`[opencode] 深度目录${version}：读取 ${String(result.read + result.failed)} 个模型，成功 ${String(result.read)}，失败 ${String(result.failed)}，探测会话${deleted ? '已删除' : '待删'}${result.reason === undefined ? '' : `（${result.reason}）`}`)
    return result.reason === undefined ? result : { ...result, reason: this.#redact(result.reason) }
  }

  /** 运行日志一律按值脱敏（F040-CODE-016）。 */
  #log(message: string): void {
    this.#d.log(this.#redact(message))
  }
}

function hasDelete(capabilities: unknown): boolean {
  const delete_ = (capabilities as { sessionCapabilities?: { delete?: unknown } } | undefined)?.sessionCapabilities?.delete
  return delete_ !== undefined && delete_ !== null
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
