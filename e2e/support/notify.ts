/**
 * F020 `[TEST]` 验收轨（T101～T105、T019）的通知旅程助手：页面环境替身、直调造提醒、读通知记录与路由日志。
 *
 * **为什么要替身**（`spikes/notify-probe/README.md`「复现要点与坑」，F020 T002 实测）：Playwright 接管的页面恒报
 * `visibilityState = 'visible'`、`hasFocus() = true`，无头 Chromium 的 `Notification.permission` 恒为 `denied`。旅程只验证插件的
 * 判定与界面（真实浏览器的后台推送已由 T002 用原始 CDP 实测），所以在页面脚本运行之前（`addInitScript`）换上可由测试控制的：
 * - 可见性 / 焦点：重定义 `document.visibilityState` / `document.hidden` / `document.hasFocus()`，改动时派发
 *   `visibilitychange` / `focus` / `blur`（插件在场上报器监听的就是这三个事件）；`window.focus()` 记次数并把页面置为聚焦
 *   （模拟点击桌面通知后浏览器把窗口带回前台）。
 * - 墙钟：`Date.now()` 加一个可调的偏移。页面只报相对闲置时长（`idleMs` = 本页时钟的差值），宿主按收到时刻自算最近操作
 *   时刻（F020-CODE-003），所以**固定偏移造不出闲置**——它只用来模拟「浏览器与宿主时钟不一致」（`clockOffsetMs`）。闲置用
 *   {@link idleFor}：页面时钟向前跳过一段（这段时间里没有任何操作）再立即报一次在场，宿主与页面两边都在几秒内进入闲置。
 * - 桌面通知：替身 `Notification` 类记录每次构造的 `title` / `body` / `tag` / `renotify`，`permission` 与 `requestPermission`
 *   的结果可控、调用次数可查，测试可触发某条的 `onclick`；`supported: false` 删掉 `Notification`，`secure: false` 把
 *   `isSecureContext` 改成 false。
 *
 * 造提醒一律经 Web 网关直调（`remote.ts`，`page.request` 不产生 DOM 事件）——不让「发消息」的点击改掉页面的活动时刻。
 */
import { randomUUID } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach } from 'node:test'

import type { Page } from 'playwright'

import type { Env } from './orkest.ts'
import { callRemote, createTaskDirect } from './remote.ts'

/**
 * 每个用例结束（含失败）都关掉它开的全部页面。所有页面都挂着通知插件、都算在线页面：失败用例留下一个聚焦的页面，
 * 下一个用例的路由就会被它截走（「有页面聚焦，页内」投给了已不相干的页面）——失败会连锁成别的用例的假失败。
 */
export function closePagesAfterEach(env: { readonly current: Env }): void {
  afterEach(async () => {
    const browser = (env.current as Env | undefined)?.browser
    for (const context of browser?.contexts() ?? []) await context.close().catch(() => undefined)
  })
}

export interface NotifyPageOptions {
  readonly visible?: boolean
  readonly focus?: boolean
  readonly permission?: 'default' | 'granted' | 'denied'
  /** 点「允许桌面通知」后 `requestPermission()` 的结果（缺省 granted）。 */
  readonly requestResult?: 'granted' | 'denied'
  /** false：页面没有 `Notification`（浏览器不支持）。 */
  readonly supported?: boolean
  /** false：`isSecureContext === false`（局域网 http 访问）。 */
  readonly secure?: boolean
  /** 页面 `Date.now()` 相对真实时间的偏移（毫秒）：模拟浏览器与宿主时钟不一致（不造闲置，见 {@link idleFor}）。 */
  readonly clockOffsetMs?: number
}

/** 替身记下的一次 `new Notification(...)`。 */
export interface CapturedNotice {
  readonly title: string
  readonly body: string
  readonly tag?: string
  readonly renotify?: boolean
  readonly closed: boolean
  readonly hasOnclick: boolean
}

interface EnvState {
  visible: boolean
  focus: boolean
  offset: number
  permission: string
  requestResult: string
  requests: number
  focusCalls: number
  notices: { title: string; body: string; tag?: string; renotify?: boolean; closed: boolean; onclick: ((e: { preventDefault(): void }) => void) | null }[]
}

type Win = typeof globalThis & { __ntfEnv: EnvState }

/** 在页面任何脚本之前装上替身环境（`env.open({ beforeGoto })` 里调用）。 */
export async function installNotifyEnv(page: Page, options: NotifyPageOptions = {}): Promise<void> {
  await page.addInitScript((o: NotifyPageOptions) => {
    const w = globalThis as Win
    const env: EnvState = {
      visible: o.visible ?? true, focus: o.focus ?? true, offset: o.clockOffsetMs ?? 0,
      permission: o.permission ?? 'default', requestResult: o.requestResult ?? 'granted', requests: 0, focusCalls: 0, notices: [],
    }
    w.__ntfEnv = env
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (env.visible ? 'visible' : 'hidden') })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !env.visible })
    document.hasFocus = () => env.focus
    const realNow = Date.now.bind(Date)
    Date.now = () => realNow() + env.offset
    w.focus = () => {
      env.focusCalls += 1
      if (!env.focus) { env.focus = true; w.dispatchEvent(new Event('focus')) }
    }
    if (o.secure === false) Object.defineProperty(w, 'isSecureContext', { configurable: true, get: () => false })
    if (o.supported === false) {
      delete (w as { Notification?: unknown }).Notification
      return
    }
    class FakeNotification {
      static get permission(): string { return env.permission }
      static requestPermission(): Promise<string> {
        env.requests += 1
        env.permission = env.requestResult
        return Promise.resolve(env.permission)
      }
      readonly entry: EnvState['notices'][number]
      constructor(title: string, opts: { body?: string; tag?: string; renotify?: boolean } = {}) {
        if (env.permission !== 'granted') throw new TypeError('替身：尚未授权桌面通知')
        this.entry = { title, body: opts.body ?? '', ...(opts.tag === undefined ? {} : { tag: opts.tag }), ...(opts.renotify === undefined ? {} : { renotify: opts.renotify }), closed: false, onclick: null }
        env.notices.push(this.entry)
      }
      set onclick(fn: EnvState['notices'][number]['onclick']) { this.entry.onclick = fn }
      get onclick(): EnvState['notices'][number]['onclick'] { return this.entry.onclick }
      close(): void { this.entry.closed = true }
    }
    Object.defineProperty(w, 'Notification', { configurable: true, writable: true, value: FakeNotification })
  }, options)
}

/** 宿主与页面都按「3 分钟没有操作」判闲置；{@link idleFor} 缺省跳过 4 分钟。 */
export const IDLE_MS = 4 * 60_000

/** 浏览器时钟与宿主差 10 分钟（快 / 慢）：在场判定不得依赖两边时钟一致（F020-CODE-003）。 */
export const CLOCK_SKEW_MS = 10 * 60_000

/**
 * 模拟页面 `ms` 毫秒没有任何操作：页面时钟向前跳 `ms`（最近操作随之显得是 `ms` 之前，页面侧提示停止计时），再让页面立即
 * 报一次在场（带新的 `idleMs`，宿主据此判闲置）。上报只在状态变化 / 操作 / 30 秒心跳时发，所以借焦点来回切一次触发
 * （不产生操作事件；两次切换之间等上报落到宿主，保证最后一次上报是原焦点状态）。之后的一次真实操作即恢复活跃。
 * 只对可见页面有效（隐藏页的聚焦恒为 false，切焦点不触发上报）。
 */
export async function idleFor(page: Page, ms = IDLE_MS): Promise<void> {
  await page.evaluate(d => { (globalThis as Win).__ntfEnv.offset += d }, ms)
  const focused = await page.evaluate(() => (globalThis as Win).__ntfEnv.focus)
  await setFocus(page, !focused)
  await setFocus(page, focused)
}

/** 窗口获得 / 失去焦点（派发 focus / blur）。 */
export async function setFocus(page: Page, focus: boolean): Promise<void> {
  await page.evaluate(f => {
    const w = globalThis as Win
    w.__ntfEnv.focus = f
    w.dispatchEvent(new Event(f ? 'focus' : 'blur'))
  }, focus)
  await page.waitForTimeout(300) // 在场上报是异步 unary：给它落到宿主
}

/** 标签页显示 / 隐藏（派发 visibilitychange）。 */
export async function setVisible(page: Page, visible: boolean): Promise<void> {
  await page.evaluate(v => {
    const w = globalThis as Win
    w.__ntfEnv.visible = v
    if (!v) w.__ntfEnv.focus = false
    document.dispatchEvent(new Event('visibilitychange'))
    if (!v) w.dispatchEvent(new Event('blur'))
  }, visible)
  await page.waitForTimeout(300)
}

export async function desktopNotices(page: Page): Promise<CapturedNotice[]> {
  return page.evaluate(() => (globalThis as Win).__ntfEnv.notices.map(n => ({
    title: n.title, body: n.body, ...(n.tag === undefined ? {} : { tag: n.tag }), ...(n.renotify === undefined ? {} : { renotify: n.renotify }),
    closed: n.closed, hasOnclick: typeof n.onclick === 'function',
  })))
}

export async function waitNotices(page: Page, count: number, timeout = 20_000): Promise<CapturedNotice[]> {
  await page.waitForFunction(n => (globalThis as Win).__ntfEnv.notices.length >= n, count, { timeout })
  return desktopNotices(page)
}

/** 触发第 `index` 条桌面通知的 onclick（模拟用户点了系统通知）。 */
export async function clickNotice(page: Page, index: number): Promise<void> {
  await page.evaluate(i => {
    const n = (globalThis as Win).__ntfEnv.notices[i]
    if (n?.onclick === null || n === undefined) throw new Error(`第 ${String(i)} 条通知没有 onclick`)
    n.onclick({ preventDefault: () => undefined })
  }, index)
}

export async function envCounters(page: Page): Promise<{ requests: number; focusCalls: number; permission: string }> {
  return page.evaluate(() => {
    const e = (globalThis as Win).__ntfEnv
    return { requests: e.requests, focusCalls: e.focusCalls, permission: e.permission }
  })
}

/** 等竖栏通知入口出现、收件箱流首项到达（`data-ntf-unread` 有值）：此时投递流也已打开、在场已上报。 */
export async function waitNotifyReady(page: Page): Promise<void> {
  await page.locator('[data-ntf-bell]').waitFor({ timeout: 30_000 })
  await page.waitForTimeout(800)
}

// ---------------------------------------------------------------- 直调造提醒

/** 替身 `e2e-full`（支持审批）的组合引用。 */
export async function fullCombo(page: Page): Promise<string> {
  const { options } = await callRemote<{ options: readonly { comboRef: string }[] }>(page, 'orkestProjection/startOptions', { _input: {} })
  const hit = options.find(o => o.comboRef.includes('e2e-full'))
  if (hit === undefined) throw new Error(`没有 e2e-full 组合：${options.map(o => o.comboRef).join(', ')}`)
  return hit.comboRef
}

/** 建一个空任务并经界面点开它的 Room（= `newTask`，另返回 id）：此后页面「正显示」这个 Room。 */
export async function openNewTask(page: Page, goal: string): Promise<{ readonly taskId: string; readonly roomId: string }> {
  const { task, room } = await createTaskDirect(page, goal)
  await page.locator(`[data-task-row="${task.task_id}"]`).click()
  await page.waitForSelector(`[data-task-title]:has-text("${goal.slice(0, 20)}")`)
  return { taskId: task.task_id, roomId: room.room_id }
}

export interface Sent { readonly dispatchId: string; readonly participantId: string }

/**
 * 在 Room 里派一条（不经界面）。讨论模式：成员做完只出弱提醒，不额外产生「待你决定」通知，旅程里只有标记造出的那一条。
 * `to` 是组合引用（新成员）或已有成员。
 */
export async function sendDirect(page: Page, roomId: string, body: string, to: { comboRef: string } | { participantId: string }, mode: 'discuss' | 'plan' = 'discuss'): Promise<Sent> {
  const key = randomUUID()
  const out = await callRemote<{ ok?: boolean; dispatches?: readonly { dispatch_id: string; target_participant_id: string }[]; code?: string; message?: string }>(page, 'orkestDispatch/send', {
    input: { roomId, clientMessageId: key, body, mentions: [to], mode },
  })
  const d = out.dispatches?.[0]
  if (out.ok === false || d === undefined) throw new Error(`send 被拒：${JSON.stringify(out)}`)
  return { dispatchId: d.dispatch_id, participantId: d.target_participant_id }
}

/** 等某派工进入某状态（经 `roomView` 直调）。 */
export async function waitDispatch(page: Page, roomId: string, dispatchId: string, state: string, timeout = 20_000): Promise<void> {
  const until = Date.now() + timeout
  for (;;) {
    const view = await callRemote<{ dispatches?: readonly { dispatch_id: string; state: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
    if (view.dispatches?.find(d => d.dispatch_id === dispatchId)?.state === state) return
    if (Date.now() > until) throw new Error(`${String(timeout)}ms 内派工 ${dispatchId} 没有进入 ${state}`)
    await page.waitForTimeout(200)
  }
}

interface BatchItem { readonly executionId: string; readonly requestId: string; readonly dispatchId: string }

/** 等 Room 里有 `n` 条待审批（Core 已登记）。 */
export async function waitApprovals(page: Page, roomId: string, n = 1, timeout = 20_000): Promise<BatchItem[]> {
  const until = Date.now() + timeout
  for (;;) {
    const out = await callRemote<{ ok?: boolean; items?: readonly BatchItem[] }>(page, 'orkestDispatch/previewApprovalBatch', { input: { roomId } })
    if ((out.items?.length ?? 0) >= n) return [...(out.items ?? [])]
    if (Date.now() > until) throw new Error(`${String(timeout)}ms 内 Room ${roomId} 没有 ${String(n)} 条待审批`)
    await page.waitForTimeout(200)
  }
}

/** 应答 Room 里全部待审批（不经界面：「在别处处理」）。 */
export async function answerAll(page: Page, roomId: string, decision: 'allow' | 'deny' = 'allow'): Promise<void> {
  for (const item of await waitApprovals(page, roomId)) {
    await callRemote(page, 'orkestDispatch/answerApproval', { input: { executionId: item.executionId, requestId: item.requestId, decision } })
  }
}

/** 失败提示的「知道了」（不经界面：「在别处处理」掉一条失败提醒）。 */
export async function acknowledgeFailure(page: Page, dispatchId: string): Promise<void> {
  const out = await callRemote<{ ok?: boolean; code?: string }>(page, 'orkestDispatch/acknowledgeFailure', { input: { dispatchId } })
  if (out.ok === false) throw new Error(`acknowledgeFailure 被拒：${out.code ?? ''}`)
}

/** 关闭任务（先预览取指纹）。 */
export async function closeTaskDirect(page: Page, taskId: string): Promise<void> {
  const preview = await callRemote<{ fingerprint?: string; code?: string }>(page, 'orkestRooms/previewWindDown', { input: { scope: { taskId }, action: 'close' } })
  if (preview.fingerprint === undefined) throw new Error(`previewWindDown 被拒：${preview.code ?? ''}`)
  const out = await callRemote<{ ok?: boolean; code?: string }>(page, 'orkestTasks/closeTask', { input: { taskId, fingerprint: preview.fingerprint, idempotencyKey: randomUUID() } })
  if (out.ok === false) throw new Error(`closeTask 被拒：${out.code ?? ''}`)
}

// ---------------------------------------------------------------- 记录与日志

/** 通知记录（只取旅程要看的字段；全量见 packages/notify/src/types.ts `NotificationRecord`）。 */
export interface NoteRecord {
  readonly id: string
  readonly source_key: string
  readonly seq: number
  readonly code: string
  readonly room_id: string
  readonly ref: { readonly kind: string; readonly id: string }
  readonly delivery: string
  readonly delivery_reason: string
  readonly delivered_to?: string
  readonly merged_into?: string
  readonly closed_at?: string
  readonly ack_result?: string
  readonly read_at?: string
  readonly read_via?: string
}

/**
 * 读盘上的通知记录。domain `orkest-notify` 是 per-record 布局（dsh storage-json）：一条记录一个文件
 * `<root>/storages/orkest_notify/notifications/<id>.json`，内容 `{ version, record }`，原子写——读到的就是已落盘的。
 */
export async function notifyRecords(root: string): Promise<NoteRecord[]> {
  const dir = join(root, 'storages', 'orkest_notify', 'notifications')
  let names: string[]
  try { names = (await readdir(dir)).filter(n => n.endsWith('.json')) } catch { return [] }
  const out: NoteRecord[] = []
  for (const name of names) {
    try { out.push((JSON.parse(await readFile(join(dir, name), 'utf8')) as { record: NoteRecord }).record) } catch { /* 正在原子替换 */ }
  }
  return out
}

/**
 * 把 `meta` 单行（`meta/<key>.json`）的运行心跳改成 `agoMs` 之前：模拟宿主长时间停机。只在宿主停着时调用（`restart` 的 whileStopped）。
 */
export async function rewindHeartbeat(root: string, agoMs: number): Promise<void> {
  const dir = join(root, 'storages', 'orkest_notify', 'meta')
  const [name] = (await readdir(dir)).filter(n => n.endsWith('.json'))
  if (name === undefined) throw new Error('还没有心跳记录')
  const doc = JSON.parse(await readFile(join(dir, name), 'utf8')) as { version: number; record: { last_heartbeat_at: string } }
  doc.record.last_heartbeat_at = new Date(Date.now() - agoMs).toISOString()
  await writeFile(join(dir, name), `${JSON.stringify(doc, null, 2)}\n`)
}

export async function waitRecords(root: string, pick: (r: NoteRecord) => boolean, n = 1, timeout = 20_000): Promise<NoteRecord[]> {
  const until = Date.now() + timeout
  for (;;) {
    const hits = (await notifyRecords(root)).filter(pick)
    if (hits.length >= n) return hits.sort((a, b) => a.seq - b.seq)
    if (Date.now() > until) throw new Error(`${String(timeout)}ms 内没有 ${String(n)} 条匹配的通知记录（现有 ${String(hits.length)}）`)
    await new Promise(resolve => { setTimeout(resolve, 200) })
  }
}

/** 某派工上的记录（按序号）。 */
export const ofDispatch = (dispatchId: string) => (r: NoteRecord): boolean => r.ref.id === dispatchId

/** TR-001 路由日志行：`[orkest-notify] notify route <occurrence> -> <delivery> (<reason>)`。 */
export function routeLines(log: string): { occurrence: string; delivery: string; reason: string }[] {
  return [...log.matchAll(/notify route (\S+) -> (\S+) \((.*)\)/g)].map(m => ({ occurrence: m[1] as string, delivery: m[2] as string, reason: m[3] as string }))
}

// ---------------------------------------------------------------- 收件箱

export interface InboxRowState { readonly id: string; readonly read: boolean; readonly needs: boolean; readonly delivery: string; readonly text: string }

/** 打开收件箱（已开就不动），等它离开加载态。 */
export async function openInbox(page: Page): Promise<void> {
  if (await page.locator('[data-ntf-inbox]').count() === 0) await page.locator('[data-ntf-bell]').click()
  await page.locator('[data-ntf-inbox]:not([data-ntf-inbox="loading"])').waitFor({ timeout: 15_000 })
}

export async function inboxRows(page: Page): Promise<InboxRowState[]> {
  await openInbox(page)
  return page.locator('[data-ntf-row]').evaluateAll(els => els.map(e => ({
    id: e.getAttribute('data-ntf-row') ?? '', read: e.getAttribute('data-ntf-read') === 'true', needs: e.getAttribute('data-ntf-needs') === 'true',
    delivery: e.getAttribute('data-ntf-delivery') ?? '', text: (e as HTMLElement).innerText,
  })))
}

export async function unreadOnBell(page: Page): Promise<number> {
  return Number(await page.locator('[data-ntf-bell]').getAttribute('data-ntf-unread'))
}
