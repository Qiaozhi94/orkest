/**
 * F020 T013（`IR-003`, `FR-002`；design §4 `presence`）—— 页面在场上报器。
 *
 * 上报：可见（`visibilityState === 'visible'`）、聚焦（可见 ∧ `document.hasFocus()`）、距最近一次操作的毫秒数（`idleMs`，
 * 本页时钟的差值；不报绝对时刻，服务端按收到时刻自算，F020-CODE-003）、正在看的 Room
 * （`orkestWorkbench.current`）、桌面能力（{@link desktopStateOf}）。节奏：
 * - 状态（可见 / 聚焦 / 正在看 / 桌面能力）变化即报（`refresh()` 比对上次报出的值，没变不报）；
 * - 操作按 10 秒节流：距上次报告满 10 秒的第一次操作当场报，10 秒内的合并到窗口末尾报一次（带最近一次操作的时刻）；
 * - 每 30 秒心跳，任何一次上报都把下一次心跳顺延；
 * - 打开投递流后立即报一次（`streamOpened()`，服务端据此把本页记为在线，design §0）。
 * `Notification` 构造抛错后本页桌面能力固定报 `unsupported`（`markDesktopUnsupported()`，design §5「送达确认」）。
 *
 * 纯模型：环境、时钟与发送都注入；浏览器事件接线在 `controller.ts`。上报失败只吞掉（下一次状态变化或心跳会再报）。
 * @module @qiaozhi/orkest-notify/client/presence-reporter
 */
import type { DesktopState, PresenceReport } from '../types.ts'
import type { Clock } from './clock.ts'

export const ACTIVITY_THROTTLE_MS = 10_000
export const HEARTBEAT_MS = 30_000

/** 页面加载时生成的页面标识（服务端格式 `/^[A-Za-z0-9_-]{1,64}$/`）；非安全上下文也可用 `getRandomValues`。 */
export function newPageId(): string {
  const bytes = new Uint8Array(12)
  globalThis.crypto.getRandomValues(bytes)
  return `pg_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`
}

/** 环境读数（每次上报现读）。 */
export interface PresenceEnv {
  visible(): boolean
  hasFocus(): boolean
  desktop(): DesktopState
  viewing(): { readonly roomId: string } | undefined
}

export interface PresenceReporterDeps {
  readonly pageId: string
  readonly env: PresenceEnv
  readonly clock: Clock
  readonly send: (report: PresenceReport) => unknown
}

export interface PresenceReporter {
  /** 立即报一次并开始心跳。 */
  start(): void
  /** 环境可能变了（可见性 / 焦点 / 授权 / 正在看的 Room）：与上次报出的比，变了才报。 */
  refresh(): void
  /** 一次用户操作。 */
  activity(): void
  /** 投递流刚打开：立即报一次。 */
  streamOpened(): void
  /** 本页构造桌面通知失败：此后桌面能力报 `unsupported`。 */
  markDesktopUnsupported(): void
  lastActivityAt(): number
  /** 按当前环境算出的报告（不发送）。 */
  snapshot(): PresenceReport
  dispose(): void
}

const stateKey = (r: PresenceReport): string => `${String(r.visible)}|${String(r.focused)}|${r.viewing?.roomId ?? ''}|${r.desktop}`

export function createPresenceReporter(deps: PresenceReporterDeps): PresenceReporter {
  const { env, clock } = deps
  let lastActivity = clock.now()
  let desktopBroken = false
  let disposed = false
  let lastKey: string | undefined
  let lastReportAt = Number.NEGATIVE_INFINITY
  let lastReportedActivity = lastActivity
  let heartbeat: unknown
  let trailing: unknown

  const snapshot = (): PresenceReport => {
    const visible = env.visible()
    const viewing = env.viewing()
    return {
      // 只报相对量（CODE-003）：本页时钟往回拨时差值为负，按 0 报（服务端拒收负数）。
      pageId: deps.pageId, visible, focused: visible && env.hasFocus(), idleMs: Math.max(0, clock.now() - lastActivity),
      ...(viewing === undefined ? {} : { viewing: { roomId: viewing.roomId } }),
      desktop: desktopBroken ? 'unsupported' : env.desktop(),
    }
  }

  const armHeartbeat = (): void => {
    if (heartbeat !== undefined) clock.clearTimeout(heartbeat)
    heartbeat = clock.setTimeout(() => { heartbeat = undefined; report() }, HEARTBEAT_MS)
  }

  function report(): void {
    if (disposed) return
    const r = snapshot()
    lastKey = stateKey(r)
    lastReportAt = clock.now()
    lastReportedActivity = lastActivity
    if (trailing !== undefined) { clock.clearTimeout(trailing); trailing = undefined }
    armHeartbeat()
    try {
      const pending = deps.send(r)
      if (pending instanceof Promise) pending.catch(() => undefined)
    } catch { /* 下一次状态变化或心跳会再报 */ }
  }

  return {
    start: report,
    refresh() {
      if (disposed || lastKey === undefined) return
      if (stateKey(snapshot()) !== lastKey) report()
    },
    activity() {
      if (disposed) return
      lastActivity = clock.now()
      if (lastActivity - lastReportAt >= ACTIVITY_THROTTLE_MS) { report(); return }
      if (trailing !== undefined) return
      trailing = clock.setTimeout(() => {
        trailing = undefined
        if (lastActivity !== lastReportedActivity) report()
      }, lastReportAt + ACTIVITY_THROTTLE_MS - lastActivity)
    },
    streamOpened: report,
    markDesktopUnsupported() {
      if (desktopBroken) return
      desktopBroken = true
      report()
    },
    lastActivityAt: () => lastActivity,
    snapshot,
    dispose() {
      disposed = true
      if (heartbeat !== undefined) clock.clearTimeout(heartbeat)
      if (trailing !== undefined) clock.clearTimeout(trailing)
      heartbeat = undefined
      trailing = undefined
    },
  }
}
