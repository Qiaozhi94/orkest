/**
 * F020 浏览器半边的界面文案（取自基线稿 `COPY.notify`，`ui-reference/orkest-baseline/assets/components.js` 的「通知」一族）。
 * 类型名与 `kind-map.ts` 的 `KIND_LABELS` 同文：这里另写一份，免得浏览器包把服务端模块（及其 core-domain 依赖）打进来。
 * @module @qiaozhi/orkest-notify/client/copy
 */
import type { Delivery, NotifyKind } from '../types.ts'

export const COPY = {
  bell: '通知',
  bellLabel: (n: number): string => (n > 0 ? `通知 · ${String(n)} 条未读` : '通知 · 没有未读'),
  badge: (n: number): string => (n > 99 ? '99+' : String(n)),
  title: '通知',
  unread: (n: number): string => (n > 0 ? `${String(n)} 条未读` : '没有未读'),
  unreadMark: '未读',
  needs: '需处理',
  markOne: '标为已读',
  markAll: '全部标为已读',
  markAllNone: '没有未读通知',
  empty: '暂无通知',
  loading: '正在读取通知…',
  error: (why: string): string => `通知读取失败：${why}`,
  retry: '重试',
  coreNotReady: '通知暂不可用：Orkest 核心未就绪',
  toastRegion: '页内提示',
  toastHandled: '已处理',
  toastClose: '关闭提示',
  readonly: '该事项已处理或不再可操作',
  notFound: '没找到这条通知指向的会话',
  codeFallback: '有一条事项等你处理',
  ack: { unconfirmed: '未确认送达', failed: (why: string): string => `桌面通知没弹出来：${why}` },
  channel: {
    granted: '桌面通知可用',
    default: '桌面通知还没授权',
    allow: '允许桌面通知',
    denied: '桌面通知不可用：浏览器拒绝了授权，到浏览器的网站设置里改回允许',
    unsupported: '桌面通知不可用：这个浏览器不支持桌面通知',
    insecure: '桌面通知不可用：当前地址不是安全上下文，用 localhost 或 HTTPS 打开',
    off: '桌面通知已在设置里关闭',
    inAppOff: '页内提示也已关闭：新通知只会出现在这里',
  },
} as const

/** 通知类型显示名（设置开关的粒度；收件箱没有标题时作标题兜底）。 */
export const KIND_LABEL: Readonly<Record<NotifyKind, string>> = {
  approval: '待审批 / 待回答',
  decide: '待你决定',
  verify: '待验收 / 待核对',
  problem: '失败 / 结果未知',
}

/** 提醒种类（行与提示里写这一列；按提醒码取）。 */
export const CODE_LABEL: Readonly<Record<string, string>> = {
  waiting_approval: '等待审批', waiting_input: '等你回答',
  recommendation_pending: '推荐待确认', suggestions_conflict: '推荐互相冲突', member_done_no_suggestion: '做完了，没给下一步',
  member_done_nothing_next: '认为无需下一步', coordinator_nothing_next: '协调者认为无需下一步',
  schedule_due: '预约的派工到点了', schedule_postponed: '预约的派工已顺延',
  verify_no_verdict: '验证没有结论', verify_needs_user: '需要你判断', execute_awaiting_check: '执行结果待核对',
  failed: '执行失败', unknown: '结果未知', coordinator_failed: '协调调用失败',
}

export const codeLabelOf = (code: string): string => (Object.hasOwn(CODE_LABEL, code) ? CODE_LABEL[code] as string : COPY.codeFallback)

/** 投递去向的短名（收件箱悬停时排在服务端理由前面）。 */
export const DELIVERY_LABEL: Readonly<Record<Delivery, string>> = {
  viewing: '未打扰',
  in_app: '页内提示',
  desktop: '桌面通知',
  unreachable: '未投递',
  baseline: '未提醒',
  disabled: '类型已关闭',
}

/** 打开结果的界面提示（`opened` 不提示）。 */
export function openNoticeOf(result: string): string | undefined {
  if (result === 'readonly') return COPY.readonly
  if (result === 'not_found') return COPY.notFound
  return undefined
}
