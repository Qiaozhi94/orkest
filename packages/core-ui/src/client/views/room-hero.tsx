/**
 * 新建会话的居中形态（见 room-hero-model.ts）：下段预留 64px，余下高度上下平分——上段底部是标题与说明，下段顶部是输入框卡片——整组落在正中。
 * 只改布局，不另起输入框：docked 与 hero 是同一个 Composer。
 * @module @qiaozhi/orkest-core-ui/client/views/room-hero
 */
import { useContext } from 'react'
import { RoomProcess } from './task/room-style.tsx'
import type { ReactNode } from 'react'

import { HERO_MAX_WIDTH, headlineTitleOf } from '../room-hero-model.ts'
import { column, T } from './styles.ts'

/** 标题块：保留调用方的数据锚点（如 `data-timeline-state="empty"`），既有用例照常定位。 */
export function HeroHeadline({ title, subtitle, anchor }: { title?: string; subtitle?: string; anchor?: Record<string, string> }) {
  return (
    <div data-room-hero-headline="" {...anchor} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '0 16px 28px', textAlign: 'center' }}>
      <strong style={{ fontSize: 26, lineHeight: '36px', fontWeight: 600, color: T.label }}>{headlineTitleOf(title)}</strong>
      {subtitle !== undefined && <span style={{ color: T.secondary, fontSize: 13 }}>{subtitle}</span>}
    </div>
  )
}

/**
 * 时间线区 + 输入框。`hero` 时上段和下段平分预留后的空间：上段内容贴底、下段内容贴顶，标题与输入框整组居中；否则时间线占满、输入框贴底。
 * `top` 在两种形态下都放在同一个滚动容器里（BUG-20261012005：时间线在自己的区域里滚动）。
 */
export function RoomStage({ hero, top, composer, showComposer = true, scrollAnchor }: { hero: boolean; showComposer?: boolean; top: ReactNode; composer: ReactNode; scrollAnchor?: Record<string, string> }) {
  const taskRoom = useContext(RoomProcess) !== undefined && showComposer && !hero
  return (
    <>
      <div className={taskRoom ? 'inner' : undefined} {...scrollAnchor} data-room-hero={hero ? '' : undefined} style={{ ...column, flex: '1 1 0', ...(hero ? { display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' } : {}) }}>{top}</div>
      {/* 不裁剪、叠在上段之上：@ 成员下拉、派工面板与 ? 卡片都从卡片往上弹，裁剪或被上段盖住就点不到（e2e 实测）。 */}
      {/* BUG-20261017015：下段不得矮于输入框卡片（min-height: fit-content）——长文撑高时上段（标题）让位，发送键留在屏幕内。 */}
      {/* 切到概览、资源或验收时保留输入框实例与未发送的草稿。 */}
      <div hidden={!showComposer} data-room-hero-composer={hero ? '' : undefined} style={hero ? { flex: '1 1 64px', minHeight: 'fit-content', position: 'relative', zIndex: 1, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '0 16px' } : { flex: '0 0 auto' }}>
        <div style={{ width: hero ? `min(${String(HERO_MAX_WIDTH)}px, 100%)` : '100%' }}>{composer}</div>
      </div>
    </>
  )
}
