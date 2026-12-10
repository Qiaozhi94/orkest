/**
 * 工作面共享样式：只消费 `--dsw-alias-*` 语义 token（深色由 dsh 的 `body[data-ds-dark-theme]` 重映射），不写色值。
 * @module @qiaozhi/orkest-core-ui/client/views/styles
 */
import type { CSSProperties } from 'react'

export const T = {
  link: 'var(--dsw-alias-link)',
  bg: 'var(--dsw-alias-bg-base)',
  layer1: 'var(--dsw-alias-bg-layer-1)',
  layer2: 'var(--dsw-alias-bg-layer-2)',
  skeleton: 'var(--dsw-alias-bg-skeleton)',
  border: 'var(--dsw-alias-border-l1)',
  border2: 'var(--dsw-alias-border-l2)',
  label: 'var(--dsw-alias-label-primary)',
  secondary: 'var(--dsw-alias-label-secondary)',
  tertiary: 'var(--dsw-alias-label-tertiary)',
  caption: 'var(--dsw-alias-label-caption)',
  brand: 'var(--dsw-alias-brand-primary)',
  tint: 'var(--dsw-specific-bubble)',
  hover: 'var(--dsw-alias-interactive-bg-hover)',
  warn: 'var(--dsw-alias-state-warn-primary)',
  warnBg: 'var(--dsw-alias-state-warn-tertiary)',
  warnLabel: 'var(--dsw-alias-state-warn-label)',
  error: 'var(--dsw-alias-state-error-primary)',
  errorBg: 'var(--dsw-alias-state-error-secondary)',
  success: 'var(--dsw-alias-state-success-primary)',
} as const

export const column: CSSProperties = { boxSizing: 'border-box', minHeight: 0, overflow: 'auto' }

export const muted: CSSProperties = { color: T.tertiary, fontSize: 12 }

export const card: CSSProperties = { border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px', background: T.layer1 }

/** 置灰控件：保留可见（置灰一律不隐藏，PRD §3.3），只降对比度并禁止点击。 */
export const greyed: CSSProperties = { opacity: 0.45, cursor: 'not-allowed' }

/**
 * 整栏 / 整区空态的居中位置（BUG-20261031001 / 002）：都按所在栏的**整列高度**居中、再统一上提同一距离，
 * 左栏空态与主区空态因此在同一水平线上（用像素而非百分比：padding 百分比按宽度算，两栏宽度不同会错开）。
 */
export const EMPTY_STATE_LIFT_PX = 64

export const stateBox: CSSProperties = { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, padding: 16, color: T.secondary }
