/**
 * F004 派工弹窗（T017–T020；逐区块对照 F006 基线稿 B3 / B5 / B6，design §6）：模式、会给它什么、验证态预告、被验证对象、
 * 上下文范围与覆盖、缺项预检、文件行。
 *
 * 已知偏离：指令与发送键沿用 F003 的唯一输入框（FR-003：UI 唯一的发送动作），弹窗只承载模式与上下文设置；
 * 文件行按 ADR-0010 层二置灰「后续版本开放」（DOC-005）。
 *
 * 2026-10-12 用户要求压低面板高度：「会给它」「上下文与文件」收进每个行为旁的 `?` 卡片（点击打开、点外面 / Esc 关闭；
 * 可勾选覆盖，所以是可交互的小卡片而不是悬停提示）。具体条目只有当前选中的行为有预览，其余行为的卡片不放说明
 * （BUG-20261017008：开发态解释文字一律不上界面）。覆盖后果、缺项预检与「将新开会话」仍常显在面板里（静默失效 #6）。
 * @module @qiaozhi/orkest-core-ui/client/views/dispatch-panel
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ContextPreview, RoomView, SourceKey } from '@qiaozhi/orkest-core-service/types'

import { GREYOUT_COPY } from '../copy.ts'
import type { Loadable } from '../data/store.ts'
import { executeOptionOf } from '../execute-option.ts'
import { assembledCountOf, behaviorOptionsOf, givesTextOf, isFixedScopeRole, missingCopyOf, removedSourceLabelOf, roleLabelOf, sessionNoticeOf } from '../dispatch-model.ts'
import type { WorkMode } from '../dispatch-model.ts'
import { greyed, muted, T } from './styles.ts'

export interface ContextOverrideDraft {
  readonly removed: readonly SourceKey[]
  readonly expanded: boolean
}

export const NO_OVERRIDE: ContextOverrideDraft = { removed: [], expanded: false }

const row = { display: 'grid', gridTemplateColumns: '56px 1fr', gap: 8, alignItems: 'start' } as const
const note = { fontSize: 12, color: T.secondary } as const
const warn = { fontSize: 12, color: T.warnLabel } as const

export function DispatchPanel(props: {
  view: RoomView
  targetLabel: string | undefined
  targetComboRef: string | undefined
  mode: WorkMode
  defaultMode: WorkMode
  onMode: (mode: WorkMode) => void
  preview: Loadable<ContextPreview> | undefined
  override: ContextOverrideDraft
  onOverride: (override: ContextOverrideDraft) => void
  subjectDispatchId: string | undefined
  onSubject: (dispatchId: string) => void
  /** F033：检视对象为文件路径（原样文本，换行或逗号分隔）。 */
  subjectPathsText: string
  onSubjectPaths: (text: string) => void
  onClose: () => void
}) {
  const { view, mode, preview, override } = props
  const ready = preview?.status === 'ready' ? preview.value : undefined
  const removedIds = new Set(override.removed.map(k => k.id))
  const toggleRemoved = (key: SourceKey): void => {
    props.onOverride({ ...override, removed: removedIds.has(key.id) ? override.removed.filter(k => k.id !== key.id) : [...override.removed, { kind: key.kind, id: key.id }] })
  }
  // 同组合预判取服务端（与交付时 independence.sameCombo 同口径），UI 不另算（F004-CODE-012）。
  const sameCombo = mode === 'verify' && ready?.sameCombo === true
  const sessionNotice = sessionNoticeOf(view, mode, props.targetComboRef)
  const [tipFor, setTipFor] = useState<WorkMode | undefined>(undefined)
  return (
    <section role="dialog" aria-label="派工" data-dispatch-panel="" style={{ border: `1px solid ${T.border2}`, borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8, background: T.layer2 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>派工{props.targetLabel === undefined ? '' : ` · @${props.targetLabel}`}</strong>
        <button type="button" aria-label="关闭派工设置" data-dispatch-panel-close="" onClick={props.onClose} style={{ border: 'none', background: 'none', color: T.secondary, cursor: 'pointer' }}>×</button>
      </header>

      <div style={row}>
        <span style={muted}>行为</span>
        <div>
          <div role="radiogroup" aria-label="行为" style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {behaviorOptionsOf(view).map(m => {
              const gate = m.mode === 'execute' ? executeOptionOf(view, props.targetComboRef) : undefined
              const disabled = gate?.disabled === true
              return (
                <span key={m.mode} style={{ position: 'relative', display: 'inline-flex', gap: 2, alignItems: 'center' }}>
                  <label data-mode-option={m.mode} data-mode-disabled={disabled ? '' : undefined} title={gate?.disabled === true ? gate.reason : undefined}
                    style={{ display: 'inline-flex', gap: 4, alignItems: 'center', cursor: disabled ? 'not-allowed' : 'pointer', color: disabled ? T.tertiary : undefined }}>
                    <input type="radio" name="work-mode" disabled={disabled} checked={mode === m.mode} onChange={() => { props.onMode(m.mode) }} />
                    {m.label}{m.mode === props.defaultMode && <span data-mode-default="" style={note}>[默认]</span>}
                    {gate?.disabled === true && <span data-mode-disabled-reason="" style={note}>（{gate.reason}）</span>}
                  </label>
                  <button type="button" data-mode-tip-button={m.mode} aria-label={`${m.label}：会给它什么`} aria-expanded={tipFor === m.mode}
                    onClick={() => { setTipFor(t => (t === m.mode ? undefined : m.mode)) }}
                    style={{ width: 16, height: 16, padding: 0, borderRadius: 8, border: `1px solid ${T.border2}`, background: tipFor === m.mode ? T.tint : 'transparent', color: T.secondary, fontSize: 11, lineHeight: '14px', cursor: 'pointer' }}>?</button>
                  {tipFor === m.mode && (
                    <ModeTip onClose={() => { setTipFor(undefined) }}>
                      <strong>{m.label}</strong>
                      {m.mode === mode && <>
                        <div data-mode-gives="">会给它：{givesTextOf(ready, mode)}</div>
                        <ContextScope view={view} ready={ready} preview={preview} targetLabel={props.targetLabel} mode={mode} override={override} removedIds={removedIds} toggleRemoved={toggleRemoved} onOverride={props.onOverride} />
                      </>}
                      <div>
                        <span style={muted}>文件　</span>
                        <span data-later="files" aria-disabled="true" title={`文件 · ${GREYOUT_COPY.later()}`} style={greyed}>文件范围 · {GREYOUT_COPY.later()}</span>
                      </div>
                    </ModeTip>
                  )}
                </span>
              )
            })}
          </div>
        </div>
      </div>

      {sessionNotice !== undefined && (
        <div data-fresh-notice="" style={{ ...note, borderLeft: `3px solid ${T.border2}`, paddingLeft: 6 }}>
          <div>{sessionNotice}</div>
        </div>
      )}

      {mode === 'verify' && (
        <div style={row}>
          <span style={muted}>检视文件</span>
          <textarea aria-label="要检视的文件路径" data-subject-paths="" rows={1} value={props.subjectPathsText} placeholder="相对路径，可多个（可不填）"
            onChange={e => { props.onSubjectPaths(e.target.value) }} style={{ font: 'inherit', fontSize: 12, padding: 4, borderRadius: 4, border: `1px solid ${T.border2}`, background: T.bg, color: T.label, resize: 'vertical' }} />
        </div>
      )}

      {mode === 'verify' && ready !== undefined && ready.candidates.length > 0 && (
        <div style={row}>
          <span style={muted}>检视对象</span>
          <div>
            <select aria-label="检视的派工" data-subject-select="" value={props.subjectDispatchId ?? ready.subjectDispatchId ?? ''} onChange={e => { props.onSubject(e.target.value) }}>
              {ready.candidates.map(c => <option key={c.dispatchId} value={c.dispatchId}>{c.label}</option>)}
            </select>
            {sameCombo && <div data-correlated-note="" style={note}>ⓘ 与实现方同组合：上下文已隔离，但结论可能相关</div>}
          </div>
        </div>
      )}

      {(override.removed.length > 0 || override.expanded) && (
        <div data-override-consequence="" style={warn}>
          {override.removed.length > 0 && <div>已收窄：去掉 {override.removed.length} 项</div>}
          {override.expanded && (mode === 'verify'
            ? <div data-degrade-warning="">⚠ 扩大范围将把独立性结论降为「降级」</div>
            : <div>已扩大到整个会话</div>)}
        </div>
      )}
      {ready !== undefined && missingCopyOf(ready, mode).map(m => (
        <div key={m.text} data-precheck="" role="alert" style={warn}>⚠ {m.text}<span data-precheck-remedy="" style={{ marginLeft: 8 }}>补救：{m.remedy}</span></div>
      ))}
    </section>
  )
}

/** 行为旁 `?` 打开的小卡片：点外面或按 Esc 关闭；在面板上方展开（面板贴着输入框，下方没有空间）。 */
function ModeTip(props: { onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const { onClose } = props
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Element | null
      if (ref.current !== null && target !== null && !ref.current.contains(target) && target.closest('[data-mode-tip-button]') === null) onClose()
    }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [onClose])
  return (
    <div ref={ref} role="dialog" aria-label="会给它什么" data-mode-tip=""
      style={{ position: 'absolute', left: 0, bottom: 'calc(100% + 6px)', zIndex: 20, width: 320, maxHeight: 360, overflowY: 'auto', boxSizing: 'border-box', padding: 10, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, borderRadius: 8, border: `1px solid ${T.border2}`, background: T.bg, color: T.label, boxShadow: T.elevationProminent }}>
      {props.children}
    </div>
  )
}

/** 当前行为的上下文条目：可去掉某项、扩大到整个会话（覆盖后果常显在面板里，不在这张卡片里）。 */
function ContextScope(props: {
  view: RoomView
  ready: ContextPreview | undefined
  preview: Loadable<ContextPreview> | undefined
  targetLabel: string | undefined
  mode: WorkMode
  override: ContextOverrideDraft
  removedIds: ReadonlySet<string>
  toggleRemoved: (key: SourceKey) => void
  onOverride: (override: ContextOverrideDraft) => void
}) {
  const { ready, preview, mode, override, removedIds, toggleRemoved } = props
  return (
    <div data-scope="" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={muted}>上下文 · <span data-context-count="">{ready === undefined ? (preview?.status === 'error' ? `预览失败：${preview.message}` : props.targetLabel === undefined ? '先 @ 一位成员再看范围' : '正在计算…') : `${assembledCountOf(ready)} 项`}</span></span>
      {ready !== undefined && <>
        {ready.groups.filter(g => g.role !== 'instruction').map(g => (
          <div key={g.role} data-scope-group={g.role}>
            <span style={muted}>{roleLabelOf(g.role, mode)}</span>
            {g.items.map(i => (
              <label key={i.id} data-scope-item={i.id} style={{ display: 'flex', gap: 4, alignItems: 'center', marginLeft: 12 }}>
                <input type="checkbox" aria-label={`给它：${i.label}`} checked={!removedIds.has(i.id)} disabled={isFixedScopeRole(g.role)} onChange={() => { toggleRemoved(i) }} />
                {i.label}{i.delivery === 'in_session' && <span style={note}>（已在会话中）</span>}
              </label>
            ))}
          </div>
        ))}
        {override.removed.filter(k => !ready.groups.some(g => g.items.some(i => i.id === k.id))).map(k => (
          <label key={k.id} data-scope-removed={k.id} style={{ display: 'flex', gap: 4, marginLeft: 12 }}>
            <input type="checkbox" checked={false} onChange={() => { toggleRemoved(k) }} />已去掉：{removedSourceLabelOf(k, props.view)}
          </label>
        ))}
        <label data-scope-expand="" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input type="checkbox" checked={override.expanded} onChange={() => { props.onOverride({ ...override, expanded: !override.expanded }) }} />扩大到整个会话
        </label>
      </>}
    </div>
  )
}
