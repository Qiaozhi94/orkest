/**
 * F004 派工弹窗与「这次给了它什么」的纯逻辑（T017–T022、T033）：模式文案与默认值、会给它什么、缺项补救、编号成员序号与来源。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ContextPreview, Dispatch, RoomParticipant } from '@qiaozhi/orkest-core-service/types'

import {
  assembledCountOf, behaviorOptionsOf, defaultModeOf, givesTextOf, INDEPENDENCE_COPY, isFreshMode, memberOrdinalOf, memberOriginOf, missingCopyOf, MODES, modeLabelOf,
  currentPreviewOf, draftFor, draftKeyOf, draftPrecheckOf, normalizePasted, pasteMarksOf, removedSourceLabelOf, sessionNoticeOf, sessionPrimitiveOf, verifySubjectOf,
} from '../src/client/dispatch-model.ts'

const T = (s: number) => new Date(Date.UTC(2026, 8, 25, 10, 0, s)).toISOString()

function dsp(id: string, target: string, mode: Dispatch['mode'], at: number): Dispatch {
  return {
    dispatch_id: id, room_id: 'r', origin: 'user', target_participant_id: target, combo_snapshot: { combo_ref: 'codex/x', model: 'gpt', effort: 'high' },
    instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: T(at), ...(mode === undefined ? {} : { mode }),
  }
}
function par(id: string, at: number, state: RoomParticipant['state'] = 'active', combo = 'codex/x'): RoomParticipant {
  return { participant_id: id, room_id: 'r', kind: 'agent', combo_ref: combo, state, joined_at: T(at) }
}
const preview = (patch: Partial<ContextPreview>): ContextPreview => ({ ok: true, mode: 'implement', groups: [], missing: [], candidates: [], pasteHint: false, defaultMode: 'implement', ...patch })

test('各模式按基线稿顺序，每项一句「会给它什么」；未知模式显示「旧派工」（BUG-20261017008：不露内部术语）', () => {
  // F033：「验证」改称「检视」；六个存储值的名称仍在（历史派工按原名显示），新派工只列讨论 / 实现 / 检视。
  // F016 T017：追加「执行」；投影缺省（旧服务端）时不可选，可选性以投影为准。
  assert.deepEqual(MODES.map(m => m.label), ['讨论', '规划', '实现', '检视', '返工', '并行调研', '执行'])
  assert.deepEqual(behaviorOptionsOf().map(m => m.mode), ['discuss', 'implement', 'verify'])
  assert.ok(MODES.every(m => m.gives.length > 0))
  assert.equal(modeLabelOf(undefined), '旧派工')
  assert.deepEqual(['verify', 'research', 'execute', 'implement'].map(m => isFreshMode(m as never)), [false, true, true, false])
  assert.deepEqual(['verify', 'research', 'execute', 'implement'].map(m => sessionPrimitiveOf(m as never)), ['reviewer', 'fresh', 'fresh', 'continue'])
})

test('F062 sessionNoticeOf：区分 fresh（将新开会话）与 reviewer（首轮/未交付新开 vs 已交付续用隔离会话）', () => {
  const empty = { participants: [], dispatches: [] }
  assert.equal(sessionNoticeOf(empty, 'execute', 'codex/x'), '将新开会话')
  assert.equal(sessionNoticeOf(empty, 'implement', 'codex/x'), undefined)
  assert.equal(sessionNoticeOf(empty, 'verify', 'codex/x'), '将新开独立检视会话（与实现隔离）')
  const undeliveredReviewer = {
    participants: [{ ...par('par_rev', 1, 'active', 'codex/x'), role: 'reviewer' as const }],
    dispatches: [dsp('d_cancel', 'par_rev', 'verify', 1)],
  }
  assert.equal(sessionNoticeOf(undeliveredReviewer, 'verify', 'codex/x'), '将新开独立检视会话（与实现隔离）', '首轮撤销/未交付尚无会话，仍提示新开')
  const deliveredReviewer = {
    participants: [{ ...par('par_rev', 1, 'active', 'codex/x'), role: 'reviewer' as const }],
    dispatches: [{ ...dsp('d_ok', 'par_rev', 'verify', 1), submitted_at: T(2) }],
  }
  assert.equal(sessionNoticeOf(deliveredReviewer, 'verify', 'codex/x'), '将续用独立检视会话（与实现隔离）')
  assert.equal(sessionNoticeOf(deliveredReviewer, 'verify', 'claude/y'), '将新开独立检视会话（与实现隔离）')
})

test('F033 默认行为：取投影给出的 defaultBehavior（与 send 同一个判定）；投影缺省时为实现', () => {
  assert.equal(defaultModeOf({ defaultBehavior: 'verify' }), 'verify')
  assert.equal(defaultModeOf({}), 'implement')
})

test('F033 行为档案经投影取：标签、能否新派、会话原语以 RoomView.behaviors 为准，UI 不另算', () => {
  const view = { behaviors: [
    { mode: 'discuss' as const, label: '讨论', selectable: true, session: 'continue' as const, requiredRoles: [], adoption: false, promptNote: '' },
    { mode: 'verify' as const, label: '审阅', selectable: true, session: 'fresh' as const, requiredRoles: ['result' as const], adoption: true, promptNote: '' },
    { mode: 'research' as const, label: '并行调研', selectable: false, session: 'continue' as const, requiredRoles: [], adoption: true, promptNote: '' },
  ] }
  assert.deepEqual(behaviorOptionsOf(view).map(m => [m.mode, m.label]), [['discuss', '讨论'], ['verify', '审阅']])
  assert.equal(modeLabelOf('verify', view), '审阅')
  assert.deepEqual([isFreshMode('verify', view), isFreshMode('research', view)], [true, false], '会话原语以投影为准')
})

test('会给它：取预览的分组（不列指令与协作元信息）；没有预览时回落到静态说明；项数不含指令', () => {
  const p = preview({ groups: [
    { role: 'goal', title: '', items: [{ kind: 'task', id: 't', role: 'goal', delivery: 'rendered', label: 'g' }] },
    { role: 'history', title: '', items: [{ kind: 'message', id: 'm1', role: 'history', delivery: 'rendered', label: 'a' }, { kind: 'message', id: 'm2', role: 'history', delivery: 'in_session', label: 'b' }] },
    { role: 'collab_meta', title: '', items: [{ kind: 'collab_meta', id: 'c', role: 'collab_meta', delivery: 'rendered', label: 'c' }] },
    { role: 'instruction', title: '', items: [{ kind: 'instruction', id: 'x', role: 'instruction', delivery: 'rendered', label: 'x' }] },
  ] })
  assert.equal(givesTextOf(p, 'plan'), '目标 + 历史')
  assert.equal(givesTextOf(undefined, 'research'), '只给目标')
  assert.equal(givesTextOf(preview({ groups: [] }), 'research'), '只有本次指令')
  assert.equal(assembledCountOf(p), 4)
})

test('缺项补救路径（UX-003）：先完成一次检视 / 改选检视对象 / 收窄去掉不可读的回答；可选缺项不提示', () => {
  const copy = (missing: ContextPreview['missing'], mode: Parameters<typeof missingCopyOf>[1]) => missingCopyOf(preview({ missing }), mode).map(m => m.remedy)
  assert.deepEqual(copy([{ role: 'verdict', reason: 'no_candidate', required: true }], 'rework'), ['先对上次结果完成一次检视'])
  assert.deepEqual(copy([{ role: 'result', reason: 'no_candidate', required: true, id: 'dsp_x' }], 'verify'), ['改选一条已正常结算的回答作为检视对象'])
  assert.deepEqual(copy([{ role: 'result', reason: 'no_candidate', required: true }], 'verify'), ['先完成一次实现，或选一条回答 / 填写要检视的文件'])
  assert.deepEqual(copy([{ role: 'result', reason: 'unreadable', required: true, id: 'docs/spec.md' }], 'verify'), ['确认文件路径存在且可读'])
  assert.deepEqual(copy([{ role: 'history', reason: 'unreadable', required: true, id: 'dsp_a' }], 'discuss'), ['收窄覆盖，去掉读不出的那条回答'])
  assert.deepEqual(copy([{ role: 'plan', reason: 'unreadable', required: false, id: 'dsp_p' }], 'implement'), [])
})

test('BUG-20260929002：按推荐发送前的缺项预检——只在检视且装配失败时给出缺什么与补救，其它情形不拦', () => {
  const missing: ContextPreview['missing'] = [{ role: 'result', reason: 'no_candidate', required: true, id: 'dsp_x' }]
  const failing = preview({ mode: 'verify', missing, failure: 'missing_source' })
  assert.deepEqual(draftPrecheckOf('verify', failing).map(m => m.remedy), ['改选一条已正常结算的回答作为检视对象'])
  assert.deepEqual(draftPrecheckOf('verify', preview({ mode: 'verify', missing: [] })), [])
  assert.deepEqual(draftPrecheckOf('verify', undefined), [], '预览未到不在这里拦（由发送前的就绪判定等）')
  assert.deepEqual(draftPrecheckOf('implement', preview({ mode: 'implement', missing, failure: 'missing_source' })), [], '只有检视按推荐装配对象')
  assert.deepEqual(draftPrecheckOf('verify', preview({ mode: 'discuss', missing, failure: 'missing_source' })), [], '预览与当前行为不符（旧预览）不算')
})

test('编号成员：来源标签由首条派工的模式派生；默认成员没有序号', () => {
  const view = {
    participants: [par('par_default', 0), par('par_v1', 5), par('par_r1', 7)],
    dispatches: [dsp('d0', 'par_default', 'implement', 1), dsp('dv', 'par_v1', 'verify', 5), dsp('dr', 'par_r1', 'research', 7)],
  }
  assert.equal(memberOriginOf(view, 'par_default'), undefined)
  assert.equal(memberOriginOf(view, 'par_v1'), '由检视派工创建')
  assert.equal(memberOriginOf(view, 'par_r1'), '由调研派工创建')
  assert.equal(memberOrdinalOf(view, 'par_default'), undefined)
  assert.deepEqual([memberOrdinalOf(view, 'par_v1'), memberOrdinalOf(view, 'par_r1')], [2, 3])
})

test('序号按 joined_at 排、同刻按 participant_id；排名含已 left 的成员（撤销后序号不漂移）；别的组合不计', () => {
  const view = {
    participants: [par('par_b', 5), par('par_a', 5, 'left'), par('par_c', 9), par('par_other', 6, 'active', 'claude/y')],
    dispatches: [dsp('da', 'par_a', 'verify', 5), dsp('db', 'par_b', 'verify', 5), dsp('dc', 'par_c', 'verify', 9), dsp('do', 'par_other', 'verify', 6)],
  }
  assert.deepEqual(['par_a', 'par_b', 'par_c'].map(p => memberOrdinalOf(view, p)), [2, 3, 4])
  assert.equal(memberOrdinalOf(view, 'par_other'), 2)
})

test('独立性三档的人话齐全；「成立」不再带开发态注记，相关 / 降级的提示保留（BUG-20261017008）', () => {
  assert.deepEqual(Object.keys(INDEPENDENCE_COPY).sort(), ['correlated', 'degraded', 'independent'])
  assert.equal(INDEPENDENCE_COPY.correlated.label, '成立但相关')
  assert.equal(INDEPENDENCE_COPY.independent.note, undefined)
  assert.ok((INDEPENDENCE_COPY.correlated.note ?? '').length > 0)
  assert.match(INDEPENDENCE_COPY.degraded.note ?? '', /整个会话/)
})

test('F004-CODE-002：验证模式总是显式带被验证对象——预览未就绪（弹窗关着 / 加载中 / 失败 / 仍是旧模式）时不许发送', () => {
  const fresh = preview({ mode: 'verify', subjectDispatchId: 'dsp_impl', candidates: [{ dispatchId: 'dsp_impl', label: 'a' }] })
  assert.deepEqual(verifySubjectOf('implement', undefined, undefined), { ready: true })
  assert.deepEqual(verifySubjectOf('verify', undefined, undefined), { ready: false })
  assert.deepEqual(verifySubjectOf('verify', undefined, preview({ mode: 'implement' })), { ready: false }, '预览还是旧模式的')
  assert.deepEqual(verifySubjectOf('verify', undefined, fresh), { ready: true, subject: 'dsp_impl' })
  assert.deepEqual(verifySubjectOf('verify', 'dsp_old', fresh), { ready: true, subject: 'dsp_old' }, '改选过的对象优先')
  assert.deepEqual(verifySubjectOf('verify', undefined, preview({ mode: 'verify' })), { ready: true }, '没有候选：照发，交付按缺项显式失败（预检只提示不阻止）')
})

test('F004-CODE-005：粘贴标记在发送时按片段重新定位——前面补字、后面补字、CRLF 都不丢；被改掉的片段才丢', () => {
  const pasted = '把引用解析改成按内容哈希派生：同一份内容在任何机器上得到同一个 locator。'
  assert.equal(normalizePasted('a\r\nb\rc'), 'a\nb\nc')
  assert.deepEqual(pasteMarksOf(pasted, [{ start: 0, text: pasted }]), [{ start: 0, end: pasted.length }])
  const shifted = `我补一句开头：${pasted}`
  assert.deepEqual(pasteMarksOf(shifted, [{ start: 0, text: pasted }]), [{ start: 7, end: 7 + pasted.length }], '前面补字：偏移平移')
  const multi = normalizePasted('第一行\r\n第二行')
  assert.deepEqual(pasteMarksOf(`前缀${multi}`, [{ start: 2, text: multi }]), [{ start: 2, end: 2 + multi.length }])
  assert.deepEqual(pasteMarksOf('片段被改掉了', [{ start: 0, text: pasted }]), [])
  const twice = `${pasted}中间${pasted}`
  assert.deepEqual(pasteMarksOf(twice, [{ start: 0, text: pasted }, { start: pasted.length + 2, text: pasted }]).map(m => m.start), [0, pasted.length + 2], '两次粘贴同一段各占一处')
})

test('F004-CODE-007：草稿 key 含模式 / 覆盖 / 被验证对象 / 粘贴标记——传输失败后改了其中任一项再发，换新的客户端消息 id', () => {
  const base = { roomId: 'r', body: 'b', targets: ['c:x'], mode: 'verify' as const, override: { removed: [], expanded: false }, subject: 'dsp_a', marks: [] }
  const k = draftKeyOf(base)
  assert.equal(draftKeyOf({ ...base }), k)
  for (const changed of [{ mode: 'plan' as const }, { override: { removed: [], expanded: true } }, { subject: 'dsp_b' }, { marks: [{ start: 0, end: 1 }] }, { body: 'c' }]) {
    assert.notEqual(draftKeyOf({ ...base, ...changed }), k, JSON.stringify(changed))
  }
})

test('F004-CODE-009：预览只在它对应的入参（目标 / 模式 / 覆盖 / 被验证对象 / 粘贴）仍是当前入参时才算数，否则按「正在计算」', () => {
  const ready = { status: 'ready' as const, value: preview({ mode: 'discuss' }) }
  assert.equal(currentPreviewOf(ready, 'k1', 'k1'), ready)
  assert.deepEqual(currentPreviewOf(ready, 'k1', 'k2'), { status: 'loading' }, '换了模式 / 目标：旧预览不再展示、不能勾选')
  assert.equal(currentPreviewOf(undefined, undefined, 'k1'), undefined)
  const failed = { status: 'error' as const, message: 'x' }
  assert.deepEqual(currentPreviewOf(failed, 'k1', 'k2'), { status: 'loading' })
})

test('F004-CODE-016：同一份草稿重试沿用首次发送的客户端消息 id 与被验证对象——预览刷新出新的默认对象不算改草稿（否则重试会发出第二条派工）', () => {
  let n = 0
  const newId = () => `id-${++n}`
  const input = { roomId: 'r', body: 'b', targets: ['c:x'], mode: 'verify' as const, override: { removed: [], expanded: false }, chosenSubject: undefined, marks: [] }
  const first = draftFor(undefined, input, 'dsp_a', newId)
  assert.deepEqual([first.id, first.subject], ['id-1', 'dsp_a'])
  // 传输失败（服务端实已受理）后，窗口内另一条实现结算、预览的默认被验证对象变成 dsp_b：重试仍是同一份草稿
  const retry = draftFor(first, input, 'dsp_b', newId)
  assert.deepEqual([retry.id, retry.subject], ['id-1', 'dsp_a'], '沿用首次的 id 与冻结的被验证对象')
  // 用户显式改选被验证对象 = 改了草稿：新 id、发改选的那条
  const rechosen = draftFor(first, { ...input, chosenSubject: 'dsp_b' }, 'dsp_b', newId)
  assert.deepEqual([rechosen.id, rechosen.subject], ['id-2', 'dsp_b'])
  // 改了其它会发出去的入参同样是新草稿；新草稿取当时所示的默认对象
  const edited = draftFor(first, { ...input, body: 'c' }, 'dsp_b', newId)
  assert.deepEqual([edited.id, edited.subject], ['id-3', 'dsp_b'])
})

test('F016 T014：测试轨与绑定开发实例同组合的注记；没有同组合派工不显示', async () => {
  const { crossTrackNoteOf } = await import('../src/client/dispatch-model.ts')
  assert.equal(crossTrackNoteOf({}), undefined)
  assert.equal(crossTrackNoteOf({ cross_track_same_combo: [] }), undefined)
  assert.deepEqual(crossTrackNoteOf({ cross_track_same_combo: ['dsp_a', 'dsp_b'] }), { label: '与绑定开发实例同执行组合', note: '测试与实现（2 次）由同一个执行组合产出：上下文已隔离，但可能有相同的盲区' })
})

test('范围卡片「已去掉」的项写可读标签、不露内部 id（BUG-20261017008）', () => {
  const msg = { message_id: 'msg_0123456789abcdef', room_id: 'r', seq: 1, author_participant_id: 'u', body: '先写安装段\n再写卸载段', mentions: [], body_digest: 'x', created_at: T(1) }
  const view = { messages: [msg], dispatches: [dsp('dsp_0123456789abcdef', 'par_a', 'implement', 2)] }
  assert.equal(removedSourceLabelOf({ kind: 'message', id: msg.message_id }, view), '「先写安装段 再写卸载段」')
  assert.equal(removedSourceLabelOf({ kind: 'answer', id: 'dsp_0123456789abcdef' }, view), 'gpt high 的回答')
  assert.equal(removedSourceLabelOf({ kind: 'answer', id: 'dsp_gone' }, view), '一次回答')
  assert.equal(removedSourceLabelOf({ kind: 'file', id: 'docs/a.md' }, view), 'docs/a.md')
  assert.equal(removedSourceLabelOf({ kind: 'task', id: 'tsk_1' }, view), '任务目标')
  for (const k of ['message', 'answer', 'task'] as const) assert.doesNotMatch(removedSourceLabelOf({ kind: k, id: 'zzz_0123456789' }, { messages: [], dispatches: [] }), /zzz_/)
})
