/**
 * F020 通知插件的共享类型（design §3 / §4 / §5）。服务端判定、记录库、Remote 与浏览器端都按这一份类型协作。
 *
 * 只 type-import Core 的派生类型（`@qiaozhi/orkest-core-domain` 是无 `apply` 的库包，不触静默失效 #5）。
 */
import type { AttentionCode, AttentionItem } from '@qiaozhi/orkest-core-domain'

/** 通知类型（设置里按它开关；design §4 映射表）。 */
export const NOTIFY_KINDS = ['approval', 'decide', 'verify', 'problem'] as const
export type NotifyKind = (typeof NOTIFY_KINDS)[number]

/** 投递去向：写记录时一次定下，之后不改（spec FR-002 判定表、§5）。 */
export type Delivery = 'viewing' | 'in_app' | 'desktop' | 'unreachable' | 'baseline' | 'disabled'

/** 页面上报的桌面通知能力（design §4 `presence`）。 */
export type DesktopState = 'granted' | 'denied' | 'default' | 'unsupported' | 'insecure'

/** 一个在线页面的在场状态；`pageId` = `<invocation.peer.id>/<页面上报的 pageId>`（见 `presence.ts`）。 */
export interface PageState {
  readonly pageId: string
  /** `document.visibilityState === 'visible'`。 */
  readonly visible: boolean
  /** 可见 ∧ `document.hasFocus()`。 */
  readonly focused: boolean
  /** 最近一次用户操作的时刻（**宿主时钟**毫秒）：收到上报时刻减页面报的 `idleMs`，不取浏览器墙钟（CODE-003）。 */
  readonly lastActivityAt: number
  /** 正显示的 Room（不在 Orkest 工作面或没有选中 Room 时缺省）。 */
  readonly viewing?: { readonly roomId: string }
  readonly desktop: DesktopState
}

/** 插件配置（dsh settings；缺省全开、正文最简）。 */
export interface NotifySettings {
  readonly inApp: boolean
  readonly desktop: boolean
  readonly kinds: Readonly<Record<NotifyKind, boolean>>
  /** `minimal`：只写提醒码句子；`title`：附任务 / 会话标题（FR-007）。 */
  readonly desktopDetail: 'minimal' | 'title'
}

export const DEFAULT_SETTINGS: NotifySettings = {
  inApp: true,
  desktop: true,
  kinds: { approval: true, decide: true, verify: true, problem: true },
  desktopDetail: 'minimal',
}

/** F056 T031：提醒记录关联的具体请求身份。 */
export interface NotifyRequestRef {
  readonly kind: 'approval' | 'input'
  readonly executionId: string
  readonly requestId: string
}

/** Core 推给插件的提醒视图（IR-001 `AttentionView`）。 */
export type AttentionView = AttentionItem & { readonly taskTitle?: string; readonly roomTitle?: string; readonly requests?: readonly NotifyRequestRef[] }

/** 一次出现 = 一条通知记录（design §3 `notifications` 表）。 */
export interface NotificationRecord {
  /** `<source_key>#<seq>`，主键。 */
  readonly occurrence_id: string
  /** `ntf_<sha256(occurrence_id)>`。 */
  readonly id: string
  readonly source_key: string
  readonly seq: number
  readonly code: AttentionCode
  readonly kind: NotifyKind
  readonly room_id: string
  readonly task_id?: string
  readonly ref: { readonly kind: 'dispatch' | 'coordinator_call'; readonly id: string }
  readonly summary: string
  readonly task_title?: string
  readonly room_title?: string
  /** Watcher 观察到出现的时刻（ISO）；不是 `AttentionItem.at`。 */
  readonly opened_at: string
  /** 观察到消失的时刻；缺省 = 未结束 = 需处理。 */
  readonly closed_at?: string
  readonly created_at: string
  readonly delivery: Delivery
  readonly delivery_reason: string
  readonly delivered_to?: string
  /** 冷却合并时指向合并组首条的 `id`。 */
  readonly merged_into?: string
  readonly ack_at?: string
  readonly ack_result?: 'shown' | 'failed' | 'unconfirmed'
  readonly ack_reason?: string
  readonly read_at?: string
  readonly read_via?: 'open' | 'viewing' | 'mark'
  /** F056 T031（optional，兼容历史派工级通知）：该次出现携带的具体待答请求身份清单。 */
  readonly requests?: readonly NotifyRequestRef[]
}

/** 冷却合并组（内存，重启清零；design §5「冷却与合并」）。 */
export interface CooldownGroup {
  readonly headId: string
  /** 头条时刻（墙钟毫秒）；窗口从这里起固定 60 秒，不随合并续期。 */
  readonly headAt: number
  readonly headPage: string
  readonly mergedIds: readonly string[]
}

/** Planner 对一次出现的判定结果。 */
export interface Plan {
  readonly delivery: Delivery
  /** 写进 `delivery_reason` 的人话理由（如「有页面聚焦，页内」）。 */
  readonly reason: string
  /** 目标页面（`in_app` / `desktop` 时有）。 */
  readonly target?: string
  /** 冷却合并时的合并组首条 `id`。 */
  readonly mergedInto?: string
}

// ── Remote `orkestNotify` 的边界类型（IR-003 / IR-004；design §4）。Typert 生成器要求从公开的 `./types` 子路径导出。 ──

/** 页面（浏览器端 T013）上报的在场状态。`pageId` 由页面加载时生成（随机，每个页面一份；原因见 `presence.ts` 文件头）。 */
export interface PresenceReport {
  readonly pageId: string
  readonly visible: boolean
  readonly focused: boolean
  /**
   * 上报时刻距最近一次用户操作的毫秒数（≥ 0），页面拿**自己的时钟**算差值。只报相对量：浏览器与宿主的墙钟可能差几分钟
   * （WSL2 睡眠唤醒、经 SSH 隧道访问另一台机器），绝对时刻跨时钟比较会把闲置页判成活跃或反之（F020-CODE-003）。
   */
  readonly idleMs: number
  readonly viewing?: { readonly roomId: string }
  readonly desktop: DesktopState
}

/** 点击后打开的目标（交给 core-ui `orkestWorkbench.open`）。 */
export interface NotifyTarget {
  readonly roomId: string
  readonly taskId?: string
  readonly ref: { readonly kind: 'dispatch' | 'coordinator_call'; readonly id: string }
  readonly requestId?: string
  readonly executionId?: string
  readonly requestKind?: 'approval' | 'input'
}

/** 投递流的一项：只推给被选中的那个页面。 */
export interface DeliveryPush {
  readonly id: string
  readonly channel: 'in_app' | 'desktop'
  /** 桌面：恒为「Orkest」；页内：任务标题 → 会话标题 → 通知类型显示名。 */
  readonly title: string
  /** 桌面：按提醒码的一句说明（FR-007，从不含 summary）；页内：summary。 */
  readonly body: string
  /** 提醒原有摘要（只在 Orkest 页面内显示，不进桌面通知）。 */
  readonly summary: string
  readonly kind: NotifyKind
  readonly code: string
  readonly target: NotifyTarget
  /** 只有桌面：`orkest-room-<roomId>`（同 Room 静默替换，`renotify: false`）。 */
  readonly tag?: string
  /** 冷却合并组全体 id（含本条，头条在前）；点开时整组 `markRead(mergedIds, 'open')`。 */
  readonly mergedIds: readonly string[]
}

/** 收件箱的一条。 */
export interface InboxItem {
  readonly id: string
  readonly code: string
  readonly kind: NotifyKind
  readonly summary: string
  readonly taskTitle?: string
  readonly roomTitle?: string
  readonly openedAt: string
  readonly closedAt?: string
  readonly unread: boolean
  readonly requiresAction: boolean
  readonly delivery: Delivery
  /** 悬停显示的投递理由。 */
  readonly deliveryReason: string
  /** 送达确认（如 `unconfirmed` + 「宿主重启，未确认送达」）。 */
  readonly ackResult?: 'shown' | 'failed' | 'unconfirmed'
  readonly ackReason?: string
  readonly target: NotifyTarget
  readonly requests?: readonly NotifyRequestRef[]
}

/** 本页面的渠道状态：设置开关 + 该页最近一次上报的桌面能力（未上报过则缺省）。 */
export interface ChannelState {
  readonly inApp: boolean
  readonly desktop: boolean
  readonly desktopState?: DesktopState
}

/** 收件箱流的一项。`core: 'not_ready'` = Core 未就绪（记录照常列出，界面写「通知暂不可用：Orkest 核心未就绪」）。 */
export type InboxView =
  | {
    readonly ok: true
    readonly items: readonly InboxItem[]
    readonly unreadCount: number
    readonly channels: ChannelState
    readonly core: 'ready' | 'not_ready'
  }
  | { readonly ok: false; readonly code: 'unavailable'; readonly message: string; readonly channels: ChannelState }

/** 调用类方法的统一失败形状。 */
export interface NotifyRejection {
  readonly ok: false
  readonly code: 'not_ready' | 'invalid_input' | 'notification_not_found' | 'not_delivered'
  readonly message: string
  /** `notification_not_found`：不存在的 id。 */
  readonly missing?: readonly string[]
  /** `notification_not_found`：同一次调用里其余存在的 id 照常处理，真正改成已读的那些。 */
  readonly marked?: readonly string[]
}

export type PresenceResult = { readonly ok: true } | NotifyRejection
/** `marked`：本次真正从未读改为已读的 id（已读 / 基线 / 类型已关闭的不在内）。 */
export type MarkReadResult = { readonly ok: true; readonly marked: readonly string[] } | NotifyRejection
/** `written: false` = 已确认过（幂等），没有再写。 */
export type AckResult = { readonly ok: true; readonly written: boolean } | NotifyRejection
