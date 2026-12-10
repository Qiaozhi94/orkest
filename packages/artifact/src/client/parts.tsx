/**
 * F015 T024 —— 基线稿共享组件的 React 移植（结构与 data 属性对齐 `ui-reference/orkest-baseline/assets/components.js`）：
 * VS-43 视图分区（loading / empty / error 状态块）、VS-39 分组卡（组头 · 标注 · 组级动作）与按钮（层二置灰）。
 * 按钮用 dsh `ui-primitives` 的 `Button`；样式只用 `--dsw-alias-*` token（`styles.ts`）。
 * @module @qiaozhi/orkest-artifact/client/parts
 */
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import { COPY } from './copy.ts'
import type { ActionView, GroupTag, PartView } from './resources-model.ts'
import { S } from './styles.ts'

/** 动作按钮：层二置灰时可见、可聚焦，点了给原因（不用 disabled 吞掉点击）。 */
export function ActionButton(props: { action: ActionView; onClick: () => void; onRefused: (reason: string) => void; data?: Record<string, string> }) {
  const { action, onClick, onRefused } = props
  const reason = action.disabledReason
  const dataAttrs = Object.fromEntries(Object.entries(props.data ?? {}).map(([k, val]) => [`data-${k}`, val]))
  return (
    <Button size="sm" variant="outline" data-action={action.action} {...dataAttrs}
      aria-disabled={reason === undefined ? undefined : 'true'} title={reason} style={reason === undefined ? undefined : S.greyed}
      onClick={() => { if (reason === undefined) onClick(); else onRefused(reason) }}>
      {action.label}
    </Button>
  )
}

/** VS-43 视图分区：ready 时渲染 children；loading / empty / error 各有状态块，不留空白。 */
export function ViewPart(props: { id: string; part: PartView; onRetry: () => void; children?: ReactNode }) {
  const { id, part } = props
  return (
    <section data-view-part={id} data-part-state={part.state} style={S.part}>
      <header style={S.partHead}>
        <h3 style={S.partTitle}>{part.title}{part.state === 'ready' && part.count !== undefined ? <small style={S.partCount}>{part.count}</small> : null}</h3>
        {part.note !== undefined && <p style={S.note}>{part.note}</p>}
      </header>
      {part.state === 'loading' && (
        <div data-part-state-box="loading" aria-busy="true" aria-label={part.loadingText} style={S.stateBox}>
          {[0, 1].map(i => <span key={i} style={S.skRow}><i style={S.skDot} /><b style={S.skBar} /></span>)}
          <p style={S.stateBody}>{part.loadingText}</p>
        </div>
      )}
      {part.state === 'empty' && <div data-part-state-box="empty" style={S.emptyBox}><p style={S.stateBody}>{part.emptyText}</p></div>}
      {part.state === 'error' && (
        <div data-part-state-box="error" role="alert" style={S.errorBox}>
          <p style={S.errorTitle}>⚠ {part.errorTitle}</p>
          <p style={S.stateBody}>{part.errorText}</p>
          <Button size="sm" variant="outline" data-part-retry={id} onClick={props.onRetry}>{COPY.retry}</Button>
        </div>
      )}
      {part.state === 'ready' && props.children}
    </section>
  )
}

const tagStyle = (kind: GroupTag['kind']) => (kind === 'failed' ? { ...S.tag, ...S.tagFailed } : kind === 'overlap' || kind === 'late' || kind === 'patch' ? { ...S.tag, ...S.tagWarn } : S.tag)

/** VS-39 分组卡：组头（标题 · 元信息 · 组级动作）+ 标注行 + 行。 */
export function GroupCard(props: {
  title: string; meta?: string; focused: boolean; tags?: readonly GroupTag[]; actions?: ReactNode; data: Record<string, string>; children?: ReactNode
  cardRef?: (el: HTMLElement | null) => void
}) {
  const dataAttrs = Object.fromEntries(Object.entries(props.data).map(([k, val]) => [`data-${k}`, val]))
  return (
    <article ref={props.cardRef} {...dataAttrs} data-focused={props.focused ? 'true' : undefined} tabIndex={props.focused ? -1 : undefined}
      style={props.focused ? { ...S.card, ...S.cardFocused } : S.card}>
      <header style={S.cardHead}>
        <div style={S.cardTitle}><strong style={S.cardTitleStrong}>{props.title}</strong>{props.meta !== undefined && <small style={S.cardTitleSmall}>{props.meta}</small>}</div>
        {props.actions !== undefined && <div style={S.cardActions}>{props.actions}</div>}
      </header>
      {(props.tags ?? []).map(t => <p key={`${t.kind}:${t.text}`} data-change-tag={t.kind} style={tagStyle(t.kind)}>{t.text}</p>)}
      {props.children}
    </article>
  )
}
