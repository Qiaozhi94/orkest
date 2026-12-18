/**
 * F016 T029（`UX-006`）— 验收视图样式：从 `@qiaozhi/orkest-contracts/ui-tokens` 消费统一语义 token、圆角与禁用透明度，
 * 不写色值（ADR-0010 决策 9；`docs/design-system/foundations.md`）。
 * @module @qiaozhi/orkest-evidence/client/styles
 */
import type { CSSProperties } from 'react'

import { UI_DISABLED_OPACITY, UI_FONT_MONO, UI_RADIUS, UI_TOKENS } from '@qiaozhi/orkest-contracts/ui-tokens'

export const T = UI_TOKENS

export const S = {
  view: { display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 } satisfies CSSProperties,
  section: { display: 'flex', flexDirection: 'column', gap: 6 } satisfies CSSProperties,
  muted: { color: T.secondary, fontSize: 12 } satisfies CSSProperties,
  cards: { display: 'grid', gap: 0 } satisfies CSSProperties,
  card: { display: 'flex', alignItems: 'center', gap: 12, border: 0, borderTop: `1px solid var(--ork-rule, ${T.border})`, padding: '10px 8px', background: 'transparent', cursor: 'pointer', textAlign: 'left', font: 'inherit', color: T.label } satisfies CSSProperties,
  row: { borderTop: `1px solid var(--ork-rule, ${T.border})`, padding: '12px 6px', display: 'flex', flexDirection: 'column', gap: 4 } satisfies CSSProperties,
  grey: { opacity: UI_DISABLED_OPACITY } satisfies CSSProperties,
  link: { border: 'none', background: 'none', color: T.link, cursor: 'pointer', padding: 0, font: 'inherit', fontSize: 12 } satisfies CSSProperties,
  button: { minHeight: 28, border: `1px solid ${T.border2}`, borderRadius: UI_RADIUS.sm, background: 'transparent', color: T.label, cursor: 'pointer', padding: '2px 10px', font: 'inherit', fontSize: 12 } satisfies CSSProperties,
  warn: { background: T.warnBg, color: T.warnLabel, borderRadius: UI_RADIUS.sm, padding: '6px 8px', fontSize: 12 } satisfies CSSProperties,
  pre: { whiteSpace: 'pre-wrap', fontFamily: UI_FONT_MONO, fontSize: 12, margin: 0 } satisfies CSSProperties,
} as const
