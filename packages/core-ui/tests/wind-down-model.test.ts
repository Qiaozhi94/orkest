/**
 * F011 T028（`FR-009`、`UX-005`、`AC-009`；基线 `f011-lifecycle-*`）——先停再关确认框的模型（关闭任务 / 归档任务 / 结束会话共用）：
 * 标题与按钮文案按动作；在跑成员行（执行组合 · 行为 · 已运行；交付中写「正在交给执行器」；不支持停止 / 状态未知写原因并置灰确认键）；
 * 将作废的推荐 / 排期条数；无在飞时普通确认；失败态写「<执行组合> 停不下来：<原因>」并说明作用域保持原状；scope_changed 要求重新预览。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { windDownViewOf, windDownFailureOf } from '../src/client/views/task/wind-down-model.ts'

const NOW = Date.parse('2026-10-12T10:10:00.000Z')
const member = (over: Record<string, unknown> = {}) => ({
  dispatchId: 'dsp_a', combo: 'Claude Code · sonnet', mode: 'implement', since: '2026-10-12T10:00:00.000Z', phase: 'submitted', stoppable: true, ...over,
}) as never
const preview = (over: Record<string, unknown> = {}) => ({ fingerprint: 'fp', inFlight: [], proposals: [], schedules: [], ...over }) as never

test('无在飞：普通确认（按钮为动作名，不标先停再关、不危险样式）；作废项写「没有待确认推荐与排期派工」', () => {
  const v = windDownViewOf({ action: 'close', name: 'ATL-1', preview: preview(), now: NOW })
  assert.deepEqual([v.kind, v.title, v.confirm.label, v.confirm.disabled, v.confirm.danger], ['关闭任务', '关闭任务 ATL-1？', '关闭任务', false, false])
  assert.match(v.lead, /没有成员在跑/u)
  assert.deepEqual(v.voids, ['没有待确认推荐与排期派工'])
  assert.ok(v.keep.length > 0)
})

test('在飞：成员行写组合 · 行为 · 已运行；交付中写「正在交给执行器」；作废条数；按钮「停止并关闭 / 归档 / 结束」、危险样式', () => {
  const p = preview({ inFlight: [member(), member({ dispatchId: 'dsp_b', phase: 'handing_off', mode: 'discuss' })], proposals: ['r1', 'r2'], schedules: ['s1'] })
  const v = windDownViewOf({ action: 'close', name: 'ATL-1', preview: p, now: NOW })
  assert.equal(v.kind, '关闭任务 · 先停再关')
  assert.deepEqual(v.members.map(m => [m.id, m.label, m.mode, m.note, m.state]), [
    ['dsp_a', 'Claude Code · sonnet', '实现', '已运行 10m00s', 'running'],
    ['dsp_b', 'Claude Code · sonnet', '讨论', '正在交给执行器：交出去后再停', 'handing_off'],
  ])
  assert.deepEqual(v.voids, ['2 条待确认推荐', '1 条排期派工'])
  assert.deepEqual([v.confirm.label, v.confirm.disabled, v.confirm.danger], ['停止并关闭', false, true])
  assert.equal(windDownViewOf({ action: 'archive', name: 'ATL-1', preview: p, now: NOW }).confirm.label, '停止并归档')
  const end = windDownViewOf({ action: 'end_room', name: '调研', preview: p, now: NOW })
  assert.deepEqual([end.title, end.confirm.label], ['结束会话「调研」？', '停止并结束'])
})

test('不支持停止 / 状态未知：成员行写原因、确认键置灰并在提示里写明', () => {
  const p = preview({ inFlight: [member({ stoppable: false, reason: '执行器不支持停止：等它跑完再关' })] })
  const v = windDownViewOf({ action: 'close', name: 'ATL-1', preview: p, now: NOW })
  assert.deepEqual([v.members[0]?.state, v.members[0]?.note], ['unstoppable', 'Claude Code · sonnet 不支持停止：等它跑完再关'])
  assert.deepEqual([v.confirm.disabled, v.confirm.title], [true, 'Claude Code · sonnet 不支持停止：等它跑完再关'])
  const u = windDownViewOf({ action: 'close', name: 'ATL-1', preview: preview({ inFlight: [member({ stoppable: false, reason: '状态未知：先重新探测或放弃' })] }), now: NOW })
  assert.deepEqual([u.members[0]?.state, u.members[0]?.note, u.confirm.disabled], ['unknown', '状态未知：先重新探测或放弃', true])
})

test('停止进行中：按钮「正在停止…」置灰；成员行写「正在停止…」，交付中的写「等它交给执行器后停止…」', () => {
  const p = preview({ inFlight: [member(), member({ dispatchId: 'dsp_b', phase: 'handing_off' })] })
  const v = windDownViewOf({ action: 'close', name: 'ATL-1', preview: p, now: NOW, phase: 'stopping' })
  assert.deepEqual([v.confirm.label, v.confirm.disabled], ['正在停止…', true])
  assert.deepEqual(v.members.map(m => m.note), ['正在停止…', '等它交给执行器后停止…'])
})

test('失败：stop_failed → 「<组合> 停不下来：<原因>」+ 作用域保持原状；失败行标 stop_failed、其余标已停止；按钮「知道了」', () => {
  const p = preview({ inFlight: [member(), member({ dispatchId: 'dsp_b', combo: 'Codex · gpt-5' })] })
  const failure = windDownFailureOf('close', { ok: false, code: 'stop_failed', message: 'Codex · gpt-5 停不下来：会话正忙', dispatchId: 'dsp_b', reason: '会话正忙' } as never)
  assert.equal(failure.kind, 'stop_failed')
  const v = windDownViewOf({ action: 'close', name: 'ATL-1', preview: p, now: NOW, phase: 'failed', failure })
  assert.equal(v.failed, 'Codex · gpt-5 停不下来：会话正忙。没有关闭任务，任务保持进行中；已停下的成员保持停止。')
  assert.deepEqual(v.members.map(m => [m.state, m.note]), [['stopped', '已停止'], ['stop_failed', '停不下来：会话正忙']])
  assert.deepEqual([v.confirm.label, v.confirm.disabled], ['知道了', false])
  assert.deepEqual(v.voids, [], '失败态只交代结果，不列作废')
  const endFailed = windDownViewOf({ action: 'end_room', name: '调研', preview: p, now: NOW, phase: 'failed', failure })
  assert.match(endFailed.failed ?? '', /没有结束会话，会话保持活跃/u)
})

test('scope_changed → 需要重新预览；其它拒绝原样给文案', () => {
  assert.deepEqual(windDownFailureOf('close', { ok: false, code: 'scope_changed', message: 'x' } as never), { kind: 'scope_changed', text: '在跑的成员或待确认推荐有变化：已重新列出，请再确认一次' })
  assert.deepEqual(windDownFailureOf('archive', { ok: false, code: 'scope_closing', message: '任务正在关闭，暂时不能派工或发消息' } as never), { kind: 'other', text: '任务正在关闭，暂时不能派工或发消息' })
})
