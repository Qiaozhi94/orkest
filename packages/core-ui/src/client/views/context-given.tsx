/**
 * F004 T022 —「这次给了它什么」（spec NFR-001 / NFR-004；逐区块对照 F006 基线稿 B15 与 B14 的历史派工行，design §6）。
 *
 * 按装配角色分组列出 context_refs，每项可跳到来源处；in_session 标「已在会话中」、omitted 标「未提供（不可读）」；
 * 验证派工多一行独立性结论。F003 时期的派工没有 mode：只写「同会话既有消息（N 项）」，不回填。
 * 已知偏离：「产出」行与「文件范围」字样不显示（DOC-005；BUG-20261017008 去掉开发态说明与手工转述行）。
 * @module @qiaozhi/orkest-core-ui/client/views/context-given
 */
import type { Dispatch, RoomView } from '@qiaozhi/orkest-core-service/types'

import { isDeliveryUnknown } from '@qiaozhi/orkest-core-domain'

import { clockText, contextGivenUndeliveredText, memberNameOf } from '../copy.ts'
import { INDEPENDENCE_COPY, crossTrackNoteOf, modeLabelOf } from '../dispatch-model.ts'
import { emptyRoleTextOf, givenRolesOf, roleLabelOf } from '../role-label.ts'
import { GoalTextLine } from './goal-text.tsx'
import { referenceReposLabelOf } from './project/project-context-label.ts'
import { muted, T } from './styles.ts'

function clip(text: string, n = 36): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > n ? `${flat.slice(0, n)}…` : flat
}

function jump(kind: string, id: string): void {
  const selector = kind === 'answer' ? `[data-dispatch-row="${CSS.escape(id)}"]` : kind === 'message' || kind === 'instruction' ? `[data-message="${CSS.escape(id)}"]` : undefined
  if (selector !== undefined) document.querySelector(selector)?.scrollIntoView({ block: 'center' })
}

export function ContextGiven({ dispatch, view, panel }: { dispatch: Dispatch; view: RoomView; panel?: boolean }) {
  if (dispatch.state === 'pending_start' || dispatch.state === 'cancelled') return null
  // 交付前就失败（装配缺项 / 不可读 / F002 同步拒绝…）：什么都没下发，不渲染来源表——否则像是交付了空上下文（F004-CODE-010）。
  if (dispatch.state === 'failed' && dispatch.submitted_at === undefined) {
    return (
      <div data-context-given={isDeliveryUnknown(dispatch) ? 'delivery_unknown' : 'undelivered'} style={{ ...muted, fontSize: 12 }}>
        {contextGivenUndeliveredText(dispatch)}
      </div>
    )
  }
  if (dispatch.mode === undefined) {
    if (panel) return <small data-context-given="legacy">同会话既有消息（{dispatch.context_sources.length} 项）</small>
    return (
      <details data-context-given="legacy" style={{ fontSize: 12 }}>
        <summary style={{ ...muted, cursor: 'pointer' }}>▸ 派工 · {clockText(dispatch.created_at)}</summary>
        <div style={muted}>同会话既有消息（{dispatch.context_sources.length} 项）</div>
      </details>
    )
  }
  const refs = dispatch.context_refs ?? []
  const mode = dispatch.mode
  // F033：检视对象为文件时单独成行「被检视文件」（不混进「上次结果 / 产出与 diff」）。
  const files = refs.filter(r => r.kind === 'file')
  const crossTrack = crossTrackNoteOf(dispatch)
  // F033 T040：检视派工扩大覆盖时「实现过程对话」照常列出并标降级（隔离被打破）。
  const expanded = dispatch.independence?.expanded === true || dispatch.context_policy?.override?.expanded === true
  const labelOf = (kind: string, id: string): string => {
    if (kind === 'task') return '任务目标'
    if (kind === 'message' || kind === 'instruction') {
      const m = view.messages.find(x => x.message_id === id)
      return m === undefined ? (kind === 'instruction' ? clip(dispatch.instruction) : '（消息不在本会话）') : `「${clip(m.body)}」`
    }
    if (kind === 'answer') {
      const d = view.dispatches.find(x => x.dispatch_id === id)
      return d === undefined ? '某次派工的回答' : `${memberNameOf(d.combo_snapshot)} 的回答（${modeLabelOf(d.mode, view)}）`
    }
    if (kind === 'file') return id
    if (kind === 'reference_repos') return referenceReposLabelOf(dispatch, view.referenceRepos)
    return '协作元信息'
  }
  const Container = panel ? 'div' : 'details'
  return (
    <Container data-context-given={dispatch.mode} style={panel ? { fontSize: 12 } : { fontSize: 12, border: `1px solid ${T.border}`, borderRadius: 6, padding: '4px 8px' }}>
      {panel ? <small>上下文</small> : <summary style={{ ...muted, cursor: 'pointer' }}>
        这次给了它什么 · {clockText(dispatch.submitted_at ?? dispatch.created_at)} · {modeLabelOf(dispatch.mode, view)}
      </summary>}
      <div style={{ display: 'grid', gridTemplateColumns: '64px minmax(0, 1fr)', gap: '2px 8px', marginTop: 4 }}>
        {files.length > 0 && [
          <span key="files-l" style={muted}>被检视文件</span>,
          <div key="files-v" data-given-files="">
            {files.map(r => (
              <div key={r.id} data-given-item={r.id} data-delivery={r.delivery}>
                <code>{r.id}</code>{r.sha256 !== undefined && <span style={{ ...muted, marginLeft: 6 }}>sha256 {r.sha256.slice(0, 12)}</span>}
                {r.delivery === 'omitted' && <span style={{ color: T.warnLabel, marginLeft: 6 }}>未提供（不可读）</span>}
              </div>
            ))}
          </div>,
        ]}
        {givenRolesOf(mode, refs.map(r => r.role)).map(role => {
          const items = refs.filter(r => r.role === role && r.kind !== 'file')
          const degraded = mode === 'verify' && role === 'history' && expanded && items.length > 0
          return [
            <span key={`${role}-l`} style={muted}>{roleLabelOf(role, mode)}</span>,
            <div key={`${role}-v`} data-given-role={role} data-given-label={roleLabelOf(role, mode)}>
              {degraded && <div data-given-degraded="" style={{ color: T.warnLabel }}>⚠ 扩大覆盖：验证隔离已降级，成员看到了实现过程</div>}
              {role === 'instruction' && dispatch.instruction_origin === 'member_draft' && (
                <div data-instruction-origin="member_draft" style={{ color: T.warnLabel }}>ⓘ 指令来自成员草稿：这段信息来自实现者，可能带入实现过程</div>
              )}
              {items.length === 0 ? <span style={muted} data-given-empty="">{emptyRoleTextOf(role, mode)}</span> : items.map(r => (
                <div key={r.id} data-given-item={r.id} data-delivery={r.delivery}>
                  <button type="button" data-given-jump="" onClick={() => { jump(r.kind, r.id) }} style={{ border: 'none', background: 'none', color: T.label, padding: 0, cursor: 'pointer', font: 'inherit' }}>{labelOf(r.kind, r.id)} →</button>
                  {r.kind === 'task' && <GoalTextLine taskId={view.room?.task_id ?? dispatch.task_id} revision={r.revision ?? 1} />}
                  {r.goal_echo === true && <span data-given-goal-echo="" style={{ ...muted, marginLeft: 6 }}>同任务目标</span>}
                  {r.delivery === 'in_session' && <span style={{ ...muted, marginLeft: 6 }}>已在会话中</span>}
                  {r.delivery === 'omitted' && <span style={{ color: T.warnLabel, marginLeft: 6 }}>未提供（不可读）</span>}
                </div>
              ))}
            </div>,
          ]
        })}
        {dispatch.independence !== undefined && [
          <span key="ind-l" style={muted}>独立性</span>,
          <div key="ind-v" data-independence={dispatch.independence.verdict}>
            {INDEPENDENCE_COPY[dispatch.independence.verdict].label}
            {INDEPENDENCE_COPY[dispatch.independence.verdict].note !== undefined && <div style={muted}>ⓘ {INDEPENDENCE_COPY[dispatch.independence.verdict].note}</div>}
          </div>,
        ]}
        {crossTrack !== undefined && [
          <span key="xt-l" style={muted}>轨道</span>,
          <div key="xt-v" data-cross-track-same-combo="">{crossTrack.label}<div style={muted}>ⓘ {crossTrack.note}</div></div>,
        ]}
      </div>
    </Container>
  )
}
