/**
 * F020 T016（`FR-006`, `UX-002`；基线 VS-54，交互稿 NT-01）—— 竖栏底部 `sidebar.footer.action` 的通知入口（条目 id `orkest-notify-bell`）：
 * 铃铛线框图标 +「通知」+ 未读红点（数量保留在辅助名称和悬停提示）；点击开 / 关收件箱弹层。
 * 座位由 core-ui 竖栏声明并渲染在设置之上（与设置同一个不收缩的底部容器），本插件只注册自有条目（#3 / #4 不涉及）。
 * @module @qiaozhi/orkest-notify/client/bell
 */
import { useSyncExternalStore } from 'react'

import { COPY } from './copy.ts'
import type { NotifyController } from './controller.ts'
import { Icon } from './icons.tsx'
import { bellOf } from './inbox-model.ts'
import { BELL_CSS } from './styles.ts'

export function NotifyBell({ notify }: { readonly notify: NotifyController }) {
  const stream = useSyncExternalStore(notify.inbox.subscribe, notify.inbox.get)
  const panel = useSyncExternalStore(notify.panel.subscribe, notify.panel.get)
  const bell = bellOf(stream)
  return (
    <>
      <style>{BELL_CSS}</style>
      <button
        type="button" className={`ntf-bell${panel.open ? ' active' : ''}`} title={bell.unread > 0 ? bell.label : COPY.bell} aria-label={bell.label}
        aria-haspopup="dialog" aria-expanded={panel.open} data-ntf-bell="" data-ntf-unread={String(bell.unread)}
        onClick={event => { notify.togglePanel(event.currentTarget.getBoundingClientRect().right) }}
      >
        <Icon name="bell" className="ntf-bell-icon" />
        <small>{COPY.bell}</small>
        {bell.badge !== undefined && <b className="ntf-badge" aria-hidden="true" data-ntf-badge={bell.badge} />}
      </button>
    </>
  )
}
