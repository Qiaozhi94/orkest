/**
 * 工作面共享样式：从 `@qiaozhi/orkest-contracts/ui-tokens` 消费统一 `--dsw-*` 语义 token、圆角与禁用透明度，不写色值。
 * @module @qiaozhi/orkest-core-ui/client/views/styles
 */
import type { CSSProperties } from 'react'

import {
  UI_DISABLED_OPACITY,
  UI_EMPTY_STATE_LIFT_PX,
  UI_RADIUS,
  UI_TOKENS,
} from '@qiaozhi/orkest-contracts/ui-tokens'

export const T = UI_TOKENS

export const column: CSSProperties = { boxSizing: 'border-box', minHeight: 0, overflow: 'auto' }

export const muted: CSSProperties = { color: T.tertiary, fontSize: 12 }

export const card: CSSProperties = {
  border: `1px solid ${T.border}`,
  borderRadius: UI_RADIUS.md,
  padding: '8px 12px',
  background: T.layer1,
}

/** 置灰控件：保留可见（置灰一律不隐藏，PRD §3.3），只降对比度并禁止点击（对齐 dsh opacity: 0.4）。 */
export const greyed: CSSProperties = { opacity: UI_DISABLED_OPACITY, cursor: 'not-allowed' }

/**
 * 整栏 / 整区空态的居中位置（BUG-20261031001 / 002）：都按所在栏的**整列高度**居中、再统一上提同一距离，
 * 左栏空态与主区空态因此在同一水平线上（用像素而非百分比：padding 百分比按宽度算，两栏宽度不同会错开）。
 */
export const EMPTY_STATE_LIFT_PX = UI_EMPTY_STATE_LIFT_PX

export const stateBox: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 8,
  padding: 16,
  color: T.secondary,
}
