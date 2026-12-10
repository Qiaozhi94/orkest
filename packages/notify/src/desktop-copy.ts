/**
 * F020 T012：桌面通知文案与路由日志行（spec FR-007 / NFR-003 / TR-001；design §4「桌面通知参数」「Event / Trace Contract」）。
 *
 * 桌面通知会出现在锁屏与通知中心，所以正文只按提醒码取一句固定说明，**从不读 `summary`**（摘要里可能带派工指令、
 * 回答片段、工具名与参数）；用户选 `desktopDetail = 'title'` 时只多附任务 / 会话标题。日志行只写出现身份、去向与
 * Planner 给的理由。两个函数都只从记录上挑明确需要的字段，签名里就不收 `summary`，杜绝误传。
 */
import { isRegisteredCode, type StrongAttentionCode } from './kind-map.ts'
import type { Delivery, NotificationRecord, NotifySettings } from './types.ts'

/** design §4 表：每个强提醒码一句桌面正文。 */
export const DESKTOP_BODY_OF_CODE: Readonly<Record<StrongAttentionCode, string>> = Object.freeze({
  waiting_approval: '有一条审批等待你处理',
  waiting_input: '成员在等你回答',
  recommendation_pending: '有一条推荐等你确认',
  suggestions_conflict: '几条推荐互相冲突，需要你选',
  member_done_no_suggestion: '成员做完了，没有给出下一步',
  member_done_nothing_next: '成员认为无需下一步，等你确认',
  coordinator_nothing_next: '协调者认为无需下一步，等你确认',
  schedule_due: '预约的派工到点了，等你确认',
  schedule_postponed: '预约的派工已顺延，请留意',
  verify_no_verdict: '验证没有给出结论',
  verify_needs_user: '验证需要你判断',
  execute_awaiting_check: '执行结果等你核对',
  failed: '一次执行失败了',
  unknown: '一次执行结果未知',
  coordinator_failed: '协调调用失败了',
})

/** 未登记码的兜底句（design §4）。 */
export const FALLBACK_DESKTOP_BODY = '有一条事项等你处理'

/** 桌面通知标题恒为它。 */
export const DESKTOP_TITLE = 'Orkest'

/** 附在正文后的标题最多保留的字符数（超出截断加「…」；design 未定，见 T012 回报）。 */
export const DESKTOP_TITLE_MAX = 40

/** `new Notification(title, { body, tag, renotify })` 的参数。 */
export interface DesktopNotice {
  readonly title: typeof DESKTOP_TITLE
  readonly body: string
  /** `orkest-room-<roomId>`：同 Room 的桌面通知按 tag 静默替换。 */
  readonly tag: string
  readonly renotify: false
}

/** 按提醒码取桌面正文；未登记的码用兜底句。 */
export function desktopBodyOf(code: string): string {
  return isRegisteredCode(code) ? DESKTOP_BODY_OF_CODE[code] : FALLBACK_DESKTOP_BODY
}

/** 同 Room 桌面通知的 tag。 */
export function desktopTagOf(roomId: string): string {
  return `orkest-room-${roomId}`
}

/** 压成一行（换行 / 制表符等空白折成一个空格）并去掉首尾空白：日志行用，内容一字不丢、只是不换行。 */
function flatten(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

/**
 * 只取第一个非空行，行内空白折成一个空格（FR-007：首行以外的内容不得出现——未命名的会话标题取自首条消息，
 * 拼接多行会把指令正文带上锁屏）。
 */
function firstLine(text: string): string {
  const first = text.split(/\r\n|[\n\r\u2028\u2029]/u).map(line => line.replace(/\s+/gu, ' ').trim()).find(line => line.length > 0)
  return first ?? ''
}

function clip(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

/** 正文附带的标题：任务标题优先，没有（或全是空白）时用会话标题。 */
function attachedTitleOf(r: Pick<NotificationRecord, 'task_title' | 'room_title'>): string | undefined {
  for (const raw of [r.task_title, r.room_title]) {
    if (raw === undefined) continue
    const t = firstLine(raw)
    if (t.length > 0) return clip(t, DESKTOP_TITLE_MAX)
  }
  return undefined
}

export interface DesktopNoticeOptions {
  readonly detail: NotifySettings['desktopDetail']
  /** 冷却合并时同组的**其它**出现条数（三次出现合并成一条 → 2）；缺省或 0 不追加计数。 */
  readonly others?: number
}

/**
 * 桌面通知参数（design §4）：标题恒为「Orkest」；正文 = 提醒码句子，`detail = 'title'` 时附「 · <标题>」，
 * 合并时追加「（另有 n 条）」；`tag` 按 Room、`renotify: false`（同 tag 静默替换，不再次提醒）。
 */
export function desktopNotice(
  r: Pick<NotificationRecord, 'code' | 'room_id' | 'task_title' | 'room_title'>,
  opts: DesktopNoticeOptions,
): DesktopNotice {
  let body = desktopBodyOf(r.code)
  if (opts.detail === 'title') {
    const title = attachedTitleOf(r)
    if (title !== undefined) body = `${body} · ${title}`
  }
  const others = opts.others ?? 0
  if (others > 0) body = `${body}（另有 ${others} 条）`
  return { title: DESKTOP_TITLE, body, tag: desktopTagOf(r.room_id), renotify: false }
}

/** TR-001 日志行：`notify route <occurrence_id> -> <delivery> (<reason>)`，info 级；不含 summary 等正文。 */
export function routeLogLine(r: {
  readonly occurrence_id: string
  readonly delivery: Delivery
  readonly delivery_reason: string
}): string {
  return `notify route ${flatten(r.occurrence_id)} -> ${r.delivery} (${flatten(r.delivery_reason)})`
}
