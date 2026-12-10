/**
 * F036（design §2 / §5）：启动门控 `orkestStartupGate`——独立一行、**不声明 inject** 的 Service。
 *
 * `startup-gate.patch.yml` 让 dsh 的 `webserver` 行 `inject` 它：门控的 init 等 Orkest 的启动 claim 结算后才完成，
 * Web 服务（连同间接排在它之后的 `session-controller`）在 Orkest 取完全部写句柄之前根本不监听，开着的页面
 * 重连只能落在 claim 之后，dsh 自带恢复只会得到 `session/writer-held`。
 *
 * 判定只用启动时可确定的事实（loader 配置树），判不出就放行并留日志（放行优先，design §5「失败方向」）。
 * 不 inject 任何服务：cordis 的 epoch 只由 inject 的键拼成，主行重启不连带重启门控与 `webserver`。
 * @module @qiaozhi/orkest-executor-shared/startup-gate
 */
import { Service, type Context } from '@deepseek-ai/cordis'

import { startupGateState, type StartupGateState } from './startup-gate-state.ts'

/** 服务名（补丁里 `webserver.inject` 追加的就是它）。 */
export const STARTUP_GATE_SERVICE = 'orkestStartupGate'

/** 执行器共享层的包名（门控按包名而非行 id 匹配）。 */
export const EXECUTOR_SHARED_PACKAGE = '@qiaozhi/orkest-executor-shared'

/** 实例锁服务所在的包名。 */
export const CORE_STORAGE_PACKAGE = '@qiaozhi/orkest-core-storage'

/** 等启动 claim 结算的上限：> 实例锁最长等待（约 60 秒）+ 冲突重试（约 60 秒）+ 余量（design §5）。 */
export const STARTUP_GATE_TIMEOUT_MS = 150_000

/** loader 配置树里一行的最小面（`disabled` 是 getter，`!!js` 表达式求值可能抛错）。 */
export interface GateEntryLike {
  readonly options: { readonly name: string }
  readonly disabled: unknown
}

/** 门控的结论（逐条对应一行日志）。 */
export type GateOutcome = 'already-open' | 'no-loader' | 'executor-disabled' | 'lock-disabled' | 'opened' | 'timed-out' | 'disposed'

/** 某个包有没有启用的行；`disabled` 求值抛错按停用处理。 */
function enabled(entries: Iterable<GateEntryLike>, pkg: string): boolean {
  for (const entry of entries) {
    if (entry.options.name !== pkg) continue
    try {
      if (!entry.disabled) return true
    } catch {
      // `!!js` 的 disabled 表达式抛错：按停用处理，继续看同名的其它行。
    }
  }
  return false
}

const defaultWait = (ms: number, signal: AbortSignal): Promise<void> => new Promise(resolve => {
  const timer = setTimeout(resolve, ms)
  timer.unref?.()
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
})

/**
 * 门控的判定与等待（design §5 的表）。返回时门即打开，并把状态标为已打开——`disposed`（门控行自身在等待中卸载）除外。
 * @param deps - `entries` 返回 undefined 表示读不到 loader；`wait` 可注入（测试用假时钟）；`disposed` 兑现即结束等待。
 * @returns 本次放行的依据。
 */
export async function openStartupGate(deps: {
  readonly state: StartupGateState
  readonly entries: () => Iterable<GateEntryLike> | undefined
  readonly log: (message: string) => void
  readonly timeoutMs?: number
  readonly now?: () => number
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly disposed?: Promise<void>
}): Promise<GateOutcome> {
  const { state } = deps
  if (state.opened) return 'already-open'
  const outcome = await decide(deps)
  if (outcome !== 'disposed') state.opened = true
  return outcome
}

async function decide(deps: Parameters<typeof openStartupGate>[0]): Promise<GateOutcome> {
  const { state, log } = deps
  let entries: GateEntryLike[] | undefined
  try {
    const listed = deps.entries()
    entries = listed === undefined ? undefined : [...listed]
  } catch (error: unknown) {
    log(`[orkest] 启动门控放行：读加载器配置树失败（${error instanceof Error ? error.message : String(error)}），启动接管不受门控保护`)
    return 'no-loader'
  }
  if (entries === undefined) {
    log('[orkest] 启动门控放行：读不到加载器配置树，启动接管不受门控保护')
    return 'no-loader'
  }
  if (!enabled(entries, EXECUTOR_SHARED_PACKAGE)) {
    log('[orkest] 启动门控放行：执行器共享层未启用')
    return 'executor-disabled'
  }
  if (!enabled(entries, CORE_STORAGE_PACKAGE)) {
    // 无锁服务时启动 claim 要等 appReady，而 appReady 要等 webserver——等就是死锁。
    log('[orkest] 启动门控放行：实例锁服务未启用，启动接管不受门控保护')
    return 'lock-disabled'
  }
  const timeoutMs = deps.timeoutMs ?? STARTUP_GATE_TIMEOUT_MS
  const now = deps.now ?? Date.now
  const started = now()
  log(`[orkest] 启动门控等待启动接管结算（上限 ${Math.round(timeoutMs / 1000)} 秒）`)
  const stop = new AbortController()
  const ended = await Promise.race([
    state.settled.then(() => 'settled' as const),
    (deps.wait ?? defaultWait)(timeoutMs, stop.signal).then(() => 'timeout' as const),
    // cordis 卸载 fiber 时先等它的 init 完成：不在这里结束等待，宿主关停会被门控拖到上限。
    ...(deps.disposed === undefined ? [] : [deps.disposed.then(() => 'disposed' as const)]),
  ])
  stop.abort()
  if (ended === 'disposed') {
    log('[orkest] 启动门控随卸载结束等待')
    return 'disposed'
  }
  if (ended === 'timeout') {
    log(`[orkest] 启动门控超时放行：启动接管在 ${Math.round(timeoutMs / 1000)} 秒内未结算`)
    return 'timed-out'
  }
  log(`[orkest] 启动门控已打开（等 ${now() - started}ms）`)
  return 'opened'
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** F036 启动门控：无方法，存在即表示门已开。 */
    orkestStartupGate: OrkestStartupGate
  }
}

/** 门控行的插件本体：init 完成即门打开，`webserver` 行才启动。 */
export default class OrkestStartupGate extends Service {
  constructor(ctx: Context) {
    super(ctx, STARTUP_GATE_SERVICE)
  }

  protected async [Service.init](): Promise<void> {
    const loader = this.ctx.get('loader' as never) as { entries(): Iterable<GateEntryLike> } | undefined
    // 本 fiber 卸载时 cordis 先发 `internal/plugin`（uid 已置空）再等 init：据此结束等待（宿主在启动途中关停）。
    const fiber = this.ctx.fiber
    const disposed = new Promise<void>(resolve => {
      const on = (this.ctx as unknown as { on(name: string, listener: (f: unknown) => void): unknown }).on
      on.call(this.ctx, 'internal/plugin', f => { if (f === fiber && fiber.uid === null) resolve() })
    })
    await openStartupGate({
      disposed,
      state: startupGateState(),
      entries: () => loader?.entries(),
      log: message => {
        // F001 已验证：dsh web 下 ctx.logger 不刷新到控制台，故写 stdout（与主行同法）。
        process.stdout.write(`${message}\n`)
      },
    })
  }
}
