/**
 * F016 T029（`UX-006`）— 验收视图样式：只消费 `--dsw-alias-*` 语义 token（深色由 dsh 重映射），不写色值（ADR-0010 决策 9）；
 * 组件形态照基线稿回写的验收组件（`ui-reference/orkest-baseline/`）。
 * @module @qiaozhi/orkest-evidence/client/styles
 */
import type { CSSProperties } from 'react'

const v = (name: string): string => `var(--dsw-alias-${name})`

export const T = {
  layer1: v('bg-layer-1'), layer2: v('bg-layer-2'), border: v('border-l1'), border2: v('border-l2'),
  label: v('label-primary'), secondary: v('label-secondary'), tertiary: v('label-tertiary'), link: v('link'),
  warnBg: v('state-warn-tertiary'), warnLabel: v('state-warn-label'), error: v('state-error-primary'), success: v('state-success-primary'), brand: v('brand-primary'),
} as const

export const S = {
  view: { display: 'flex', flexDirection: 'column', gap: 12, padding: '10px 12px', overflow: 'auto', minHeight: 0 } satisfies CSSProperties,
  section: { display: 'flex', flexDirection: 'column', gap: 6 } satisfies CSSProperties,
  muted: { color: T.secondary, fontSize: 12 } satisfies CSSProperties,
  cards: { display: 'flex', gap: 8 } satisfies CSSProperties,
  card: { flex: '1 1 0', border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 10px', background: T.layer1, cursor: 'pointer', textAlign: 'left', font: 'inherit', color: T.label } satisfies CSSProperties,
  row: { border: `1px solid ${T.border}`, borderRadius: 6, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 4 } satisfies CSSProperties,
  grey: { opacity: 0.55 } satisfies CSSProperties,
  link: { border: 'none', background: 'none', color: T.link, cursor: 'pointer', padding: 0, font: 'inherit', fontSize: 12 } satisfies CSSProperties,
  button: { border: `1px solid ${T.border2}`, borderRadius: 6, background: 'transparent', color: T.label, cursor: 'pointer', padding: '2px 10px', font: 'inherit', fontSize: 12 } satisfies CSSProperties,
  warn: { background: T.warnBg, color: T.warnLabel, borderRadius: 6, padding: '6px 8px', fontSize: 12 } satisfies CSSProperties,
  pre: { whiteSpace: 'pre-wrap', fontFamily: 'var(--dsw-alias-font-mono, monospace)', fontSize: 12, margin: 0 } satisfies CSSProperties,
} as const
