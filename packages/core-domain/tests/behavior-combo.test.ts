/**
 * F033 T038（`FR-014`, `AC-014`；design §2「C 组：行为档案与行为组合」实例派生规则表逐行；ADR-0013 决策 4 / 5）。
 *
 * 内置行为组合「讨论」「开发」以与将来图定义同形的数据表实现；实例**归属以派工记录为准**，实例状态（当前节点、下一节点、
 * 是否结束）由派工与被采纳的建议派生，不另存第二份状态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  BEHAVIOR_COMBO, assignComboDirect, assignComboViaEdge, comboDefOfVersion, comboStateOf, defaultBehaviorOf, failEdgeVerifyOf, naturalNextOf, nextEdgesOf, outcomeLandingOf,
} from '../src/index.ts'
import type { ComboStateInput, Dispatch, ExecutionRef, HandoffSuggestion, WorkMode } from '../src/index.ts'

const t = (min: number) => new Date(Date.UTC(2026, 9, 4, 8, min)).toISOString()
const DEV = BEHAVIOR_COMBO.develop.version
const DIS = BEHAVIOR_COMBO.discuss.version

function dispatch(id: string, mode: WorkMode, min: number, over: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id, room_id: 'r', task_id: 'task', origin: 'user', target_participant_id: `par-${id}`, combo_snapshot: { combo_ref: 'codex/x/y/z' },
    instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: t(min), submitted_at: t(min + 1),
    settled_at: t(min + 2), mode, ...over,
  }
}
const inDev = (instance: string, node: 'implement' | 'verify') => ({ behavior_combo_instance_id: instance, behavior_node_id: node, behavior_combo_def_version: DEV })
const inDis = (instance: string) => ({ behavior_combo_instance_id: instance, behavior_node_id: 'discuss', behavior_combo_def_version: DIS })
const exec = (d: string): ExecutionRef => ({
  execution_id: `exe-${d}`, dispatch_id: d, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${d}`, observed_state: 'completed',
  cold_start: true, last_observed_at: t(0), host_tools_available: ['handoff'],
})
const accepted = (d: string, args: Record<string, unknown>, seq = 1): HandoffSuggestion => ({
  id: `hs-${d}-${seq}`, dispatch_id: d, execution_id: `exe-${d}`, call_seq: seq, args: { reason: 'r', ...args }, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: t(0),
})
const input = (dispatches: Dispatch[], suggestions: HandoffSuggestion[] = []): ComboStateInput =>
  ({ dispatches, executions: dispatches.map(d => exec(d.dispatch_id)), handoffSuggestions: suggestions })

test('定义：讨论 = 讨论 → 结束 / 跨组合交接；开发@2 = 实现 → 检视 / 结束，检视 →（通过）结束 /（不通过）回到实现；保留开发@1', () => {
  assert.equal(DEV, 'builtin:develop@2')
  assert.equal(DIS, 'builtin:discuss@1')
  assert.deepEqual(BEHAVIOR_COMBO.develop.nodes, [{ id: 'implement', behavior: 'implement' }, { id: 'verify', behavior: 'verify' }])
  assert.deepEqual([...BEHAVIOR_COMBO.develop.entries], ['implement', 'verify'])
  assert.deepEqual(nextEdgesOf(DEV, 'implement'), [{ outcome: 'handoff', mode: 'verify' }, { outcome: 'done' }])
  assert.deepEqual(nextEdgesOf('builtin:develop@1', 'implement'), [{ outcome: 'handoff', mode: 'verify' }], '历史 develop@1 定义仍可按版本解析')
  assert.deepEqual(nextEdgesOf(DEV, 'verify'), [{ outcome: 'pass' }, { outcome: 'fail', mode: 'implement' }])
  assert.deepEqual(nextEdgesOf(DIS, 'discuss'), [{ outcome: 'done' }, { outcome: 'handoff', mode: 'discuss' }, { outcome: 'handoff', mode: 'implement' }, { outcome: 'handoff', mode: 'verify' }])
  assert.equal(nextEdgesOf('plugin:unknown@1', 'x'), undefined, '定义不在（插件卸载）→ 不给出边')
  assert.equal(nextEdgesOf(undefined, undefined), undefined, '历史派工没有记录 → 没有出边')
  const handoff = BEHAVIOR_COMBO.develop.edges.find(e => e.from === 'implement' && e.outcome === 'handoff')
  assert.equal(handoff?.target, 'reviewer')
  const fail = BEHAVIOR_COMBO.develop.edges.find(e => e.outcome === 'fail')
  assert.equal(fail?.target, 'same_author_or_suggested')
  assert.equal(comboDefOfVersion('builtin:develop@1')?.version, 'builtin:develop@1')
})

test('模式的自然后继由「开发」的出边推出：实现 → 检视、检视 → 实现；旧值先归一', () => {
  assert.deepEqual((['implement', 'verify', 'rework', 'plan', 'discuss', 'research'] as const).map(naturalNextOf), ['verify', 'implement', 'verify', 'verify', undefined, undefined])
})

test('规则「记录 / 历史」：实例成员只按派工记录；无记录的历史派工不属于任何实例；proposed、撤销的派工不算成员', () => {
  const legacy = dispatch('old', 'implement', 0)
  const a = dispatch('a', 'implement', 10, { ...inDev('bci:a', 'implement'), state: 'submitted', settled_at: undefined })
  const rec = dispatch('rec', 'verify', 20, { state: 'proposed', submitted_at: undefined, settled_at: undefined })
  const withdrawn = dispatch('c', 'implement', 5, { ...inDev('bci:c', 'implement'), state: 'cancelled', submitted_at: undefined, settled_at: undefined })
  const state = comboStateOf(input([legacy, a, rec, withdrawn]))
  assert.deepEqual(state.map(s => [s.id, s.comboId, s.dispatchIds]), [['bci:a', 'develop', ['a']]])
})

test('规则「推进」：当前节点 = 最近一个已结算派工的节点；实现结算 → 下一节点检视；尚无结算 → 停在起点', () => {
  const a = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  const [s] = comboStateOf(input([a]))
  assert.deepEqual([s?.currentNode, s?.next, s?.ended], ['implement', { nodeId: 'verify', behavior: 'verify' }, false])
  // 失败不推进：实例里有一个已结算的实现、再加一个失败的检视 → 当前节点仍是实现、下一节点检视。
  const failedVerify = dispatch('v', 'verify', 20, { ...inDev('bci:a', 'verify'), state: 'failed', settled_at: t(21) })
  const [g] = comboStateOf(input([a, failedVerify]))
  assert.deepEqual([g?.currentNode, g?.next?.behavior, g?.ended], ['implement', 'verify', false], '失败不推进')
})

test('F033-CODE-021：只含失败派工的实例不出现、不影响默认行为（失败记录照常保留）', () => {
  const failed = dispatch('p', 'verify', 10, { ...inDev('bci:p', 'verify'), state: 'failed', settled_at: t(11) })
  assert.deepEqual(comboStateOf(input([failed])), [], '全部成员都失败：派生时跳过')
  assert.equal(defaultBehaviorOf(comboStateOf(input([failed]))), 'implement', '没有进行中的实例 → 实现')
  const acked = { ...failed, failure_acknowledged_at: t(12) }
  assert.deepEqual(comboStateOf(input([acked])), [], '与 failure_acknowledged_at 无关')
})

test('F033-CODE-021 / F062：更早的开发实例 + 之后一个只含失败派工的实例 → 跳过全失败实例；默认行为与图解耦恒返 fallback', () => {
  const impl = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  const failedLater = dispatch('q', 'discuss', 30, { ...inDis('bci:q'), state: 'failed', settled_at: t(31) })
  const instances = comboStateOf(input([impl, failedLater]))
  assert.deepEqual(instances.map(i => i.id), ['bci:a'])
  assert.equal(defaultBehaviorOf(instances), 'implement')
  // 新派工也不归入只含失败派工的实例。
  assert.equal(assignComboDirect(instances, { dispatchId: 'n', behavior: 'discuss', targetParticipantId: 'par-n' })?.behavior_combo_instance_id, 'bci:n')
})

test('规则「推进 / 结束」：检视不通过 → 回到实现（原作者）；通过 → 结束；结果未定 → 停住、没有下一节点', () => {
  const a = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  const v = dispatch('v', 'verify', 20, { ...inDev('bci:a', 'verify'), subject_dispatch_id: 'a' })
  const fail = comboStateOf(input([a, v], [accepted('v', { action: 'next_member', combo_ref: 'c', mode: 'implement' })]))[0]
  assert.deepEqual([fail?.currentNode, fail?.next, fail?.ended, fail?.lastVerdict], ['verify', { nodeId: 'implement', behavior: 'implement', author: 'par-a' }, false, 'fail'])
  const pass = comboStateOf(input([a, v], [accepted('v', { action: 'done' })]))[0]
  assert.deepEqual([pass?.next, pass?.ended, pass?.lastVerdict], [undefined, true, 'pass'])
  const none = comboStateOf(input([a, v]))[0]
  assert.deepEqual([none?.next, none?.ended, none?.lastVerdict], [undefined, false, 'undetermined'])
})

test('规则「推进」讨论：讨论一结算实例即结束（done / 未调 handoff → 结束边；交接 → 跨组合出边，原实例结束）', () => {
  const d = dispatch('d', 'discuss', 10, inDis('bci:d'))
  assert.equal(comboStateOf(input([d]))[0]?.ended, true)
  assert.equal(comboStateOf(input([d], [accepted('d', { action: 'next_member', combo_ref: 'c', mode: 'implement' })]))[0]?.ended, true)
  const running = dispatch('d', 'discuss', 10, { ...inDis('bci:d'), state: 'submitted', settled_at: undefined })
  assert.equal(comboStateOf(input([running]))[0]?.ended, false)
})

test('规则「创建」用户直接派工：最近有活动的进行中实例的下一节点 = 本次行为 → 归入；否则新建以本次行为为起点的实例', () => {
  const a = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  const state = comboStateOf(input([a]))
  assert.deepEqual(assignComboDirect(state, { dispatchId: 'v', behavior: 'verify', targetParticipantId: 'par-v' }),
    { behavior_combo_instance_id: 'bci:a', behavior_node_id: 'verify', behavior_combo_def_version: DEV })
  assert.deepEqual(assignComboDirect(state, { dispatchId: 'b', behavior: 'implement', targetParticipantId: 'par-b' }),
    { behavior_combo_instance_id: 'bci:b', behavior_node_id: 'implement', behavior_combo_def_version: DEV }, '下一节点是检视，实现另开实例')
  assert.deepEqual(assignComboDirect(state, { dispatchId: 'q', behavior: 'discuss', targetParticipantId: 'par-q' }),
    { behavior_combo_instance_id: 'bci:q', behavior_node_id: 'discuss', behavior_combo_def_version: DIS })
  assert.deepEqual(assignComboDirect([], { dispatchId: 'v0', behavior: 'verify', targetParticipantId: 'par-v' }),
    { behavior_combo_instance_id: 'bci:v0', behavior_node_id: 'verify', behavior_combo_def_version: DEV }, '检视可为开发实例的起点')
  assert.equal(assignComboDirect([], { dispatchId: 'x', behavior: 'research', targetParticipantId: 'p' }), undefined, '并行调研不属任何内置行为组合')
})

test('规则「创建」回到实现：检视对象是派工时，目标还须是原作者才归入', () => {
  const a = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  const v = dispatch('v', 'verify', 20, { ...inDev('bci:a', 'verify'), subject_dispatch_id: 'a' })
  const state = comboStateOf(input([a, v], [accepted('v', { action: 'next_member', combo_ref: 'c', mode: 'implement' })]))
  assert.equal(assignComboDirect(state, { dispatchId: 'r1', behavior: 'implement', targetParticipantId: 'par-a' })?.behavior_combo_instance_id, 'bci:a')
  assert.equal(assignComboDirect(state, { dispatchId: 'r2', behavior: 'implement', targetParticipantId: 'par-other' })?.behavior_combo_instance_id, 'bci:r2')
})

test('规则「结束」：走到结束之后归入该实例的请求一律新建实例', () => {
  const a = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  const v = dispatch('v', 'verify', 20, { ...inDev('bci:a', 'verify'), subject_dispatch_id: 'a' })
  const state = comboStateOf(input([a, v], [accepted('v', { action: 'done' })]))
  assert.equal(assignComboDirect(state, { dispatchId: 'n', behavior: 'implement', targetParticipantId: 'par-a' })?.behavior_combo_instance_id, 'bci:n')
})

test('规则「创建」推荐确认：同组合出边归原实例，跨组合出边（讨论之后）新开实例；出边不含本次行为 → 不沿出边', () => {
  const a = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  assert.deepEqual(assignComboViaEdge(a, { dispatchId: 'rec', behavior: 'verify' }),
    { behavior_combo_instance_id: 'bci:a', behavior_node_id: 'verify', behavior_combo_def_version: DEV })
  assert.equal(assignComboViaEdge(a, { dispatchId: 'rec', behavior: 'discuss' }), undefined)
  const v = dispatch('v', 'verify', 20, inDev('bci:a', 'verify'))
  assert.equal(assignComboViaEdge(v, { dispatchId: 'rec', behavior: 'implement' })?.behavior_node_id, 'implement')
  const d = dispatch('d', 'discuss', 10, inDis('bci:d'))
  assert.deepEqual(assignComboViaEdge(d, { dispatchId: 'rec', behavior: 'implement' }),
    { behavior_combo_instance_id: 'bci:rec', behavior_node_id: 'implement', behavior_combo_def_version: DEV })
  assert.deepEqual(assignComboViaEdge(d, { dispatchId: 'rec', behavior: 'verify' })?.behavior_node_id, 'verify', '讨论之后检视 → 以检视为起点的开发')
  assert.equal(assignComboViaEdge(dispatch('old', 'implement', 0), { dispatchId: 'rec', behavior: 'verify' }), undefined, '父派工无实例记录')
})

test('规则「id」：实例 id = bci: + 首个派工的 dispatch id（确定性派生）', () => {
  const r = assignComboDirect([], { dispatchId: 'dsp_abc', behavior: 'implement', targetParticipantId: 'p' })
  assert.equal(r?.behavior_combo_instance_id, 'bci:dsp_abc')
})

test('规则「多实例」与 F062：实例仍按最近活动倒序派生，defaultBehaviorOf 已与图下一节点解耦（恒返回 fallback）', () => {
  assert.equal(defaultBehaviorOf([]), 'implement')
  assert.equal(defaultBehaviorOf([], 'discuss'), 'discuss')
  const a = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  const b = dispatch('b', 'verify', 30, { ...inDev('bci:b', 'verify'), subject_dispatch_id: 'x' })
  const fail = [accepted('b', { action: 'next_member', combo_ref: 'c', mode: 'implement' })]
  const state = comboStateOf(input([a, b], fail))
  assert.deepEqual(state.map(s => s.id), ['bci:b', 'bci:a'], '按最近活动倒序')
  assert.equal(defaultBehaviorOf(state), 'implement')
  assert.equal(defaultBehaviorOf(comboStateOf(input([a]))), 'implement', '实现结算后默认行为不漂移为 verify')
  const ended = dispatch('d', 'discuss', 40, inDis('bci:d'))
  assert.equal(defaultBehaviorOf(comboStateOf(input([a, ended])), 'discuss'), 'discuss')
})

test('F062：develop@2 实现节点 handoff(done) → 实例结束；无建议仍停 next=verify；@1 不受 done 影响且 bound 继承 @1 版本', () => {
  const a2 = dispatch('a2', 'implement', 10, inDev('bci:a2', 'implement'))
  const done2 = comboStateOf(input([a2], [accepted('a2', { action: 'done' })]))[0]
  assert.deepEqual([done2?.ended, done2?.next], [true, undefined])
  const noSug2 = comboStateOf(input([a2]))[0]
  assert.deepEqual([noSug2?.ended, noSug2?.next?.behavior], [false, 'verify'])
  const a1 = dispatch('a1', 'implement', 10, { behavior_combo_instance_id: 'bci:a1', behavior_node_id: 'implement', behavior_combo_def_version: 'builtin:develop@1' })
  const s1 = comboStateOf(input([a1], [accepted('a1', { action: 'done' })]))[0]
  assert.deepEqual([s1?.ended, s1?.next?.behavior], [false, 'verify'], '历史 develop@1 无 done 出边，仍停 verify')
  const exe = dispatch('e1', 'execute', 20, {
    behavior_combo_instance_id: 'bci:v1', behavior_node_id: 'execute', behavior_combo_def_version: BEHAVIOR_COMBO.verify.version,
    track: 'test', behavior_bound_instance_id: 'bci:a1',
    node_outcome: { outcome: 'impl_error', source: 'evidence_check', check_ref: 'c1', recorded_at: t(21) },
  })
  const landing = outcomeLandingOf(exe, [a1, exe])
  assert.equal(landing.kind, 'recommend')
  if (landing.kind === 'recommend') assert.equal(landing.def.version, 'builtin:develop@1', 'outcomeLandingOf 继承绑定实例的 @1 版本')
})

test('检视意见按实例内 fail 边定位：推荐来的取父检视派工；直接派到实现节点的取本实例最近一次不通过的检视', () => {
  const a = dispatch('a', 'implement', 10, inDev('bci:a', 'implement'))
  const v1 = dispatch('v1', 'verify', 20, { ...inDev('bci:a', 'verify'), subject_dispatch_id: 'a' })
  const fail = [accepted('v1', { action: 'next_member', combo_ref: 'c', mode: 'implement' })]
  const viaRec = dispatch('r', 'implement', 30, { ...inDev('bci:a', 'implement'), parent_dispatch_id: 'v1', state: 'pending_start', submitted_at: undefined, settled_at: undefined })
  assert.equal(failEdgeVerifyOf(viaRec, input([a, v1, viaRec], fail))?.dispatch_id, 'v1')
  const direct = dispatch('r2', 'implement', 30, { ...inDev('bci:a', 'implement'), state: 'pending_start', submitted_at: undefined, settled_at: undefined })
  assert.equal(failEdgeVerifyOf(direct, input([a, v1, direct], fail))?.dispatch_id, 'v1')
  assert.equal(failEdgeVerifyOf(a, input([a, v1], fail)), undefined, '实例的首个实现不是来自 fail 边')
  assert.equal(failEdgeVerifyOf(direct, input([a, v1, direct], [accepted('v1', { action: 'done' })])), undefined, '检视通过不算')
  const retry = dispatch('p2', 'implement', 15, { ...inDev('bci:p', 'implement'), state: 'pending_start', submitted_at: undefined, settled_at: undefined })
  assert.equal(failEdgeVerifyOf(retry, input([dispatch('p', 'implement', 5, { ...inDev('bci:p', 'implement'), state: 'failed' }), retry])), undefined, '起点重试不是返工')
})
