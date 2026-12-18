/**
 * F038（FR-007 / UX-003；design §6）—— 居中新建页的输入框卡片（展示组件）：输入区、附件、项目 chip（置灰）、
 * 卡片底部「＋ 附加 · 审批档 ▾ · 行为 ▾ · 模型组合 ▾ · 发送」、快捷起手（BUG-20261025002 起照 zcode 起手建议）。状态与发送都在 `new-entry-pane.tsx`。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/new-entry-card
 */
import { useRef } from 'react'
import type { CSSProperties } from 'react'
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { Button, IconLoadingOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalTier, ComboOption } from '@qiaozhi/orkest-core-service/types'

import { TIER_OPTIONS } from '../../approval-policy-model.ts'
import { useAutoHeight } from '../composer-autosize.ts'
import { composerFrameCss, muted, T } from '../styles.ts'
import { ChipMenu } from './chip-menu.tsx'
import { NEW_ENTRY_COPY, BEHAVIOR_LABEL, TIER_DEFAULT_LABEL } from './new-entry-model.ts'
import type { NewEntryBehavior } from './new-entry-model.ts'
import { NO_PROJECT_ITEM } from './project-choice-model.ts'
import type { ProjectChip } from './project-choice-model.ts'
import { ComboPicker } from '../combo-picker/combo-picker.tsx'
import { locateOf, pickerTreeOf, triggerLoadingOf } from '../combo-picker/combo-picker-model.ts'
import { pickerDepth, pickerModelDetail, pickerModelName } from '../combo-picker/combo-picker-panel-data.ts'
import type { PickerExecutor } from '../combo-picker/combo-picker-model.ts'
import { quickStartsOf } from './quick-starts.ts'
import type { QuickIcon, QuickStart, QuickStartKind } from './quick-starts.ts'
import { QUICK_START_CSS, QUICK_START_DELAY_VAR, QUICK_STARTS_ATTR, quickStartDelayOf } from './quick-start-style.ts'
import type { Attachment } from './attachments.ts'

declare const __ORKEST_ENTRY_CSS__: string
const QUICK_ICONS = {
  gauge: 'stat', globe: 'search', think: 'chat', inspect: 'code',
  warning: 'alert', plus: 'plus', checklist: 'done', code: 'code',
} as const satisfies Record<QuickIcon, string>

export interface NewEntryCardProps {
  readonly kind: QuickStartKind
  readonly contextKind: 'task' | 'room'
  readonly placeholder: string
  readonly goal: string
  readonly onGoal: (text: string) => void
  /** F012：项目选择（只有新建任务给）。 */
  readonly project?: ProjectChip
  /** 项目 chip 的说明（任务页 / 会话页文案不同，F053 UX-002）；缺省任务页文案。 */
  readonly projectTitle?: string
  readonly attachments: readonly Attachment[]
  readonly attachNotice: string | undefined
  readonly onFiles: (files: readonly File[]) => void
  readonly onRemoveAttachment: (name: string) => void
  readonly tierEditable: boolean
  /** F013：`default` = Core 默认档还没读回（显示「默认」，发送不带档）。 */
  readonly tier: ApprovalTier | 'default'
  /** F052-CODE-001：组合选择置灰所按的档（由 `pickerTierOf` 按上下文算好；`undefined` = 不判，交给 Core 入口）。 */
  readonly pickerTier: ApprovalTier | undefined
  readonly onTier: (tier: ApprovalTier) => void
  readonly behavior: NewEntryBehavior
  readonly behaviors: readonly { readonly id: NewEntryBehavior; readonly label: string }[]
  readonly onBehavior: (b: NewEntryBehavior) => void
  /** Core 给的组合（`startOptions`，含三态）；两级菜单由它与执行器清单派生（BUG-20261017004）。 */
  readonly options: readonly ComboOption[]
  /** 执行器名与额度（组标题用）。 */
  readonly executors: readonly PickerExecutor[]
  readonly combosLoaded: boolean
  readonly comboOptionsState: 'loading' | 'ready' | 'error'
  readonly comboError?: string
  readonly comboRef: string | undefined
  readonly onCombo: (ref: string) => void
  /** F040 UX-001：深度子菜单「不准？」里的重新读取。 */
  readonly busy: boolean
  readonly sendDisabled?: boolean
  readonly onSend: () => void
  readonly onQuick: (q: QuickStart) => void
  readonly error: string | undefined
}

const CARD: CSSProperties = {
  boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 8, padding: 10,
}
const GOAL: CSSProperties = {
  boxSizing: 'border-box', display: 'block', width: '100%', minHeight: 58, padding: '2px 5px 6px',
  border: 0, outline: 'none', resize: 'none', background: 'transparent', font: 'inherit', fontSize: 14, lineHeight: '24px', color: T.label,
}
const SEND: CSSProperties = {
  display: 'grid', placeItems: 'center', flex: 'none', width: 34, height: 34, padding: '1px 6px', border: 'none', borderRadius: '50%',
  cursor: 'pointer',
}
/** 悬停、禁用与占位色（内联样式写不了伪类）。 */
const NEW_ENTRY_CSS = [
  __ORKEST_ENTRY_CSS__,
  composerFrameCss,
  `[data-new-entry-stack] { --dsw-radius-sm: 6px; --dsh-hairline-width: 1px; container-type: inline-size; }
   [data-new-entry-stack] .dsh-btn { font-family: inherit; }
   [data-new-entry-stack] [data-new-entry-options] { display: inline-flex; min-width: 0; max-width: 100%; }
   [data-new-entry-stack] .tools [data-new-entry-combo-menu] { font-size: 13px; padding-inline: 6px; }
   [data-new-entry-stack] .end { flex-wrap: wrap; justify-content: flex-end; }
   @container (max-width: 600px) { [data-new-entry-stack] .tools [data-new-entry-combo-menu] { font-size: 12px; } }`,
  `[data-new-entry-send] { background: ${T.link}; color: ${T.foreground}; }`,
  `[data-new-entry-send]:disabled { background: ${T.label}; color: ${T.bg}; }`,
  '[data-new-entry-send]:hover:not(:disabled) { background: var(--dsw-alias-button-info-hover); }',
  '[data-new-entry-send]:disabled { opacity: 0.4; cursor: default; }',
].join('\n')

export function NewEntryCard(p: NewEntryCardProps) {
  const fileInput = useRef<HTMLInputElement>(null)
  const goalRef = useRef<HTMLTextAreaElement>(null)
  useAutoHeight(goalRef, p.goal)
  const tierItems: MenuEntry[] = TIER_OPTIONS.map(t => ({ id: t.id, label: <span data-new-entry-tier-option={t.id} title={t.note}>{t.label}</span> }))
  const behaviorItems: MenuEntry[] = p.behaviors.map(b => ({ id: b.id, label: <span data-new-entry-behavior={b.id}>{b.label}</span> }))
  // F052 FR-011：按将要用的审批档置灰不支持它的执行器；用哪一档由 `pickerTierOf` 按上下文定（F052-CODE-001：不可改档时不按默认档）。
  const tree = pickerTreeOf(p.options.map(o => ({ id: o.comboRef, combo: o })), p.executors, [], Date.now(), p.pickerTier)
  const hit = p.comboRef === undefined ? undefined : locateOf(tree, p.comboRef)
  const triggerText = hit === undefined ? '选择模型' : [
    pickerModelDetail(hit.model.executorId, p.executors), pickerModelName(hit.model, tree.groups.find(group => group.executorId === hit.model.executorId)?.models), ...(hit.model.submenu ? [pickerDepth(hit.leaf)] : []),
  ].join(' · ')
  // BUG-20261109001：读取中只在选择框里转圈，不在卡片下方另起一行文字。
  const trigger = triggerLoadingOf(tree, p.comboRef, p.combosLoaded)
    ? <span data-new-entry-combo-loading="" role="status" aria-busy="true" aria-label={triggerText} title={triggerText} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><StateDot state="ongoing" size={12} /><WorkbenchIcon name="down" size={13} /></span>
    : <><span>{triggerText}</span><WorkbenchIcon name="down" size={13} /></>
  const tierLabel = p.tier === 'default' ? TIER_DEFAULT_LABEL : TIER_OPTIONS.find(t => t.id === p.tier)?.label ?? p.tier
  return (
    <div data-new-entry-stack="" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <style>{NEW_ENTRY_CSS}</style>
      {/* 项目：照 dsh 工作区行放在卡片上方；新建任务与新建独立会话有（F053 推翻 F012 Q-003），任务内新会话随任务（另一个面板）。 */}
      {p.project !== undefined && (
        <div style={{ display: 'flex', marginBottom: -2 }}>
          <span data-new-entry-chip="project" title={p.projectTitle ?? NEW_ENTRY_COPY.projectChipTitle} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 28, fontSize: 13 }}>
            <ChipMenu attr="data-new-entry-project-menu" attrValue={p.project.selectedId ?? ''} variant="ghost" entry text={<><WorkbenchIcon name="folder" />{p.project.text}</>} ariaLabel={NEW_ENTRY_COPY.projectMenuLabel}
              items={p.project.items.map(i => ({ id: i.id, label: <span data-new-entry-project={i.id}>{i.label}</span> }))} selectedId={p.project.selectedId ?? NO_PROJECT_ITEM} onSelect={p.project.onSelect} />
          </span>
        </div>
      )}
      <div data-new-entry-card="" data-new-entry-context={p.contextKind} style={CARD}>
        <textarea ref={goalRef} aria-label="目标或正文" data-new-entry-goal="" data-new-entry-input="" placeholder={p.placeholder} value={p.goal} rows={2} autoFocus
          onChange={e => { p.onGoal(e.target.value) }} style={GOAL} />
        {p.attachments.length > 0 && (
          <div data-new-entry-attachments="" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '0 14px' }}>
            {p.attachments.map(a => (
              <span key={a.name} data-new-entry-attachment={a.name} title={`${String(a.bytes)} 字节`} style={{ padding: '2px 8px', borderRadius: 10, background: T.tint, fontSize: 12 }}>
                📎 {a.name} <button type="button" aria-label={`移除 ${a.name}`} onClick={() => { p.onRemoveAttachment(a.name) }} style={{ border: 'none', background: 'none', color: T.secondary, cursor: 'pointer' }}>×</button>
              </span>
            ))}
          </div>
        )}
        {p.attachNotice !== undefined && <div role="status" data-new-entry-attach-notice="" style={{ ...muted, color: T.warnLabel, padding: '0 14px' }}>{p.attachNotice}</div>}
        <div className="tools" data-new-entry-toolbar="" style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <button type="button" data-new-entry-attach="" aria-label="附加文本文件" title="附加文本文件" onClick={() => { fileInput.current?.click() }} className="dsh-btn dsh-btn--ghost dsh-btn--icon-sm"><WorkbenchIcon name="plus" /></button>
          <input ref={fileInput} type="file" multiple hidden data-new-entry-attach-input="" onChange={e => { p.onFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
          {p.tierEditable
            ? <ChipMenu variant="ghost" attr="data-new-entry-tier" entry attrValue={p.tier} text={`审批档：${tierLabel}`} items={tierItems} selectedId={p.tier} onSelect={id => { p.onTier(id as ApprovalTier) }} />
            : <Button size="sm" variant="ghost" disabled data-new-entry-tier="follow">审批档：随任务</Button>}
          <ChipMenu variant="ghost" attr="data-new-entry-behavior-menu" entry attrValue={p.behavior} text={BEHAVIOR_LABEL[p.behavior]} items={behaviorItems} selectedId={p.behavior} onSelect={id => { p.onBehavior(id as NewEntryBehavior) }} />
          <span data-new-entry-options={p.comboOptionsState}>
            <ComboPicker attr="data-new-entry-combo-menu" attrValue={p.comboRef ?? ''} trigger={trigger} tree={tree} executors={p.executors}
              selected={p.comboRef === undefined ? [] : [p.comboRef]} onPick={p.onCombo} optionAttr="data-new-entry-option" modelAttr="data-new-entry-model" disabled={p.options.length === 0} />
          </span>
          <span className="line end" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
            <button type="button" data-new-entry-send="" aria-label={p.busy ? '正在开始…' : '发送'} title={p.busy ? '正在开始…' : '发送'} disabled={p.busy || p.sendDisabled === true || !p.goal.trim()} onClick={p.onSend} style={SEND}>
              {p.busy ? <IconLoadingOutlineRegular size={16} /> : <WorkbenchIcon name="send" size={18} />}
            </button>
          </span>
        </div>
      </div>
      {p.comboOptionsState === 'error' && <span role="alert" style={{ color: T.warnLabel, fontSize: 12, padding: '0 8px' }}>执行器信息读不出来（{p.comboError ?? '未知原因'}）</span>}
      {p.error !== undefined && <div role="alert" data-new-entry-error="" style={{ color: T.error, fontSize: 12, padding: '0 8px' }}>{p.error}</div>}
      <style>{QUICK_START_CSS}</style>
      <div className="entry-starts" {...{ [QUICK_STARTS_ATTR]: '' }}>
        {quickStartsOf(p.kind).map((q, i) => (
          <button key={q.id} type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-quick-start={q.id} title={q.label} onClick={() => { p.onQuick(q) }} style={{ [QUICK_START_DELAY_VAR]: quickStartDelayOf(i) } as CSSProperties}>
            <WorkbenchIcon name={QUICK_ICONS[q.icon]} />{q.label}
          </button>
        ))}
      </div>
    </div>
  )
}
