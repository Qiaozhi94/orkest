/**
 * F020 T015（`FR-003`, `FR-004`, `FR-007`；design §5「送达确认」、§6「桌面通知」）—— 桌面通知器。
 *
 * - `new Notification(title, { body, tag, renotify: false })`：标题 / 正文 / tag 原样取服务端投递（正文已按 FR-007 最小化、不含
 *   summary）；同 Room 的合并投递带同一 tag，由系统静默替换上一条。
 * - 构造成功即 `ack(shown)`（交给系统即算显示；DQ-003 的度量口径也是「构造出通知」）。
 * - 点击：阻止浏览器默认行为 → `focus()` 带回前台 → 关掉该通知 → `open(target)` → 合并组全组 `markRead(mergedIds, 'open')`；
 *   打开失败也照样标已读（用户已点开它，FR-005）。
 * - 构造抛错 / 没有 `Notification` → `ack(failed, 原因)` 并 `onUnsupported()`（本页此后报 `unsupported`）；**不改投、不退回页内**
 *   （宁漏不重，NFR-002），该条留在收件箱为未读。
 * @module @qiaozhi/orkest-notify/client/desktop-notifier
 */
import type { DeliveryPush, NotifyTarget } from '../types.ts'

export interface NotificationLike {
  onclick: ((event: { preventDefault?(): void }) => void) | null
  close(): void
}

export type NotificationCtor = new (title: string, options: { body: string; tag?: string; renotify?: boolean }) => NotificationLike

export interface DesktopNotifierDeps {
  /** 每次显示时现取（`globalThis.Notification`）。 */
  readonly ctor: () => NotificationCtor | undefined
  readonly focus: () => void
  readonly open: (target: NotifyTarget) => Promise<unknown>
  readonly markRead: (ids: readonly string[], via: 'open') => Promise<unknown>
  readonly ack: (id: string, result: 'shown' | 'failed', reason?: string) => Promise<unknown>
  readonly onUnsupported: () => void
}

export interface DesktopNotifier {
  show(push: DeliveryPush): 'shown' | 'failed'
}

const quiet = (p: Promise<unknown>): void => { p.catch(() => undefined) }

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)) || '构造桌面通知失败'

export function createDesktopNotifier(deps: DesktopNotifierDeps): DesktopNotifier {
  const click = async (push: DeliveryPush, n: NotificationLike): Promise<void> => {
    try { deps.focus() } catch { /* 带不回前台时仍打开目标并标已读（DQ-002） */ }
    try { n.close() } catch { /* 已被系统关闭 */ }
    try { await deps.open(push.target) } catch { /* 打开失败也标已读 */ }
    await deps.markRead(push.mergedIds, 'open')
  }
  return {
    show(push) {
      if (push.channel !== 'desktop') throw new Error(`desktop notifier only shows desktop deliveries, got ${push.channel}`)
      let n: NotificationLike
      try {
        const Ctor = deps.ctor()
        if (Ctor === undefined) throw new Error('这个浏览器不支持桌面通知')
        n = new Ctor(push.title, { body: push.body, ...(push.tag === undefined ? {} : { tag: push.tag }), renotify: false })
      } catch (error) {
        quiet(deps.ack(push.id, 'failed', messageOf(error)))
        deps.onUnsupported()
        return 'failed'
      }
      n.onclick = event => {
        event.preventDefault?.()
        quiet(click(push, n))
      }
      quiet(deps.ack(push.id, 'shown'))
      return 'shown'
    },
  }
}
