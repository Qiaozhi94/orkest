/**
 * 新建会话的居中形态（见 room-hero-model.ts）：上下两段等分剩余高度——上段底部是标题与说明，下段顶部是输入框卡片——整组落在正中。
 * 只改布局，不另起输入框：docked 与 hero 是同一个 Composer。
 * @module @qiaozhi/orkest-core-ui/client/views/room-hero
 */
import type { ReactNode } from 'react'

import { HERO_MAX_WIDTH, headlineTitleOf } from '../room-hero-model.ts'
import { column, T } from './styles.ts'

/** 标题块：保留调用方的数据锚点（如 `data-timeline-state="empty"`），既有用例照常定位。 */
export function HeroHeadline({ title, subtitle, anchor }: { title?: string; subtitle?: string; anchor?: Record<string, string> }) {
  return (
    <div data-room-hero-headline="" {...anchor} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '0 16px 16px', textAlign: 'center' }}>
      {/* BUG-20261031003：照 dsh 新会话页标题（HeroShell：26px / 32px、字重 500）。 */}
      <strong style={{ fontSize: 26, lineHeight: '32px', fontWeight: 500, color: T.label }}>◆ {headlineTitleOf(title)}</strong>
      {subtitle !== undefined && <span style={{ color: T.secondary, fontSize: 13 }}>{subtitle}</span>}
    </div>
  )
}

/**
 * 时间线区 + 输入框。`hero` 时两段各占一半剩余高度：上段内容贴底、下段内容贴顶，标题与输入框整组居中；否则时间线占满、输入框贴底。
 * `top` 在两种形态下都放在同一个滚动容器里（BUG-20261012005：时间线在自己的区域里滚动）。
 */
export function RoomStage({ hero, top, composer, scrollAnchor }: { hero: boolean; top: ReactNode; composer: ReactNode; scrollAnchor?: Record<string, string> }) {
  if (!hero) {
    return (
      <>
        <div {...scrollAnchor} style={{ ...column, flex: '1 1 0' }}>{top}</div>
        {composer}
      </>
    )
  }
  return (
    <>
      <div {...scrollAnchor} data-room-hero="" style={{ ...column, flex: '1 1 0', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>{top}</div>
      {/* 不裁剪、叠在上段之上：@ 成员下拉、派工面板与 ? 卡片都从卡片往上弹，裁剪或被上段盖住就点不到（e2e 实测）。 */}
      {/* BUG-20261017015：下段不得矮于输入框卡片（min-height: fit-content）——长文撑高时上段（标题）让位，发送键留在屏幕内。 */}
      <div data-room-hero-composer="" style={{ flex: '1 1 0', minHeight: 'fit-content', position: 'relative', zIndex: 1, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '0 16px' }}>
        <div style={{ width: `min(${String(HERO_MAX_WIDTH)}px, 100%)` }}>{composer}</div>
      </div>
    </>
  )
}
