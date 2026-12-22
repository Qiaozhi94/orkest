/**
 * F004 派工上下文与预览面板（BUG-20261215003 解耦后）：
 * 行为切换统一由工具栏浮动「行为 ▾」菜单承担；本面板不再重复整排行为单选，
 * 打开后直接展示当前行为的「会给它什么」、上下文范围勾选覆盖、文件置灰行、新开会话提示与检视对象设置。
 * @module @qiaozhi/orkest-core-ui/client/views/dispatch-panel
 */
import type { ContextPreview, RoomView, SourceKey } from '@qiaozhi/orkest-core-service/types'

import { GREYOUT_COPY } from '../copy.ts'
import type { Loadable } from '../data/store.ts'
import { assembledCountOf, givesTextOf, isFixedScopeRole, missingCopyOf, modeLabelOf, removedSourceLabelOf, roleLabelOf, sessionNoticeOf } from '../dispatch-model.ts'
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
  return (
    <section role="dialog" aria-label="派工" data-dispatch-panel="" style={{ border: `1px solid ${T.border2}`, borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8, background: T.layer2 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>上下文与派工预览 · {modeLabelOf(mode, view)}{props.targetLabel === undefined ? '' : ` · @${props.targetLabel}`}</strong>
        <button type="button" aria-label="关闭派工设置" data-dispatch-panel-close="" onClick={props.onClose} style={{ border: 'none', background: 'none', color: T.secondary, cursor: 'pointer' }}>×</button>
      </header>

      <div style={row}>
        <span style={muted}>会给它</span>
        <div data-mode-gives="" style={{ fontSize: 12 }}>会给它：{givesTextOf(ready, mode)}</div>
      </div>

      <div style={row}>
        <span style={muted}>上下文</span>
        <ContextScope view={view} ready={ready} preview={preview} targetLabel={props.targetLabel} mode={mode} override={override} removedIds={removedIds} toggleRemoved={toggleRemoved} onOverride={props.onOverride} />
      </div>

      <div style={row}>
        <span style={muted}>文件</span>
        <span data-later="files" aria-disabled="true" title={`文件 · ${GREYOUT_COPY.later()}`} style={{ ...greyed, fontSize: 12 }}>文件范围 · {GREYOUT_COPY.later()}</span>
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

/** 当前行为的上下文条目：可去掉某项、扩大到整个会话。 */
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
    <div data-scope="" style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12 }}>
      <span style={muted}><span data-context-count="">{ready === undefined ? (preview?.status === 'error' ? `预览失败：${preview.message}` : props.targetLabel === undefined ? '先 @ 一位成员再看范围' : '正在计算…') : `${assembledCountOf(ready)} 项`}</span></span>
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
