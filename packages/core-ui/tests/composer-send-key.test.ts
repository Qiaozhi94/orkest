/**
 * F033 T058 / FR-017 / UX-002 / AC-017 —— 发送键四种形态：在飞且空 → 停止；在飞且有字 → 发送（服务端分流为引导）；
 * 未 @ 且有人在跑 → 停止弹列表；启动窗口内 → 撤销；其它 → 发送。不支持停止置灰带原因；状态未知照常发送。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { IME_KEY_CODE, isSendEnter, sendKeyOf } from '../src/client/send-key-model.ts'

const exec = (id: string, observed: string, executor = 'e2e-full') => ({ execution_id: `x-${id}`, dispatch_id: id, executor_id: executor, observed_state: observed }) as never
const disp = (id: string, pid: string, state = 'submitted', executor = 'e2e-full') => ({ dispatch_id: id, target_participant_id: pid, state, combo_snapshot: { executor_id: executor, model: 'm1' } }) as never
const status = (id: string, stop: boolean) => ({ executorId: id, displayName: id, capabilities: { stop }, capabilityReasons: { stop: stop ? '' : '上游无停止接口' } }) as never
const executors = [status('e2e-full', true), status('e2e-nostop', false)]
const base = { executors, executorsLoaded: true }

test('@ 的成员在跑且输入为空 → 停止；有字 → 发送（引导由服务端分流）', () => {
  const inflight = [{ dispatch: disp('d1', 'p1'), execution: exec('d1', 'running') }]
  const stop = sendKeyOf({ ...base, body: '', pickedCount: 1, pickedParticipantIds: ['p1'], inflight })
  assert.deepEqual(stop.kind === 'stop' ? [stop.kind, stop.target.dispatchId, stop.target.disabledReason] : [stop.kind], ['stop', 'd1', undefined])
  assert.equal(sendKeyOf({ ...base, body: '先别动 tests/', pickedCount: 1, pickedParticipantIds: ['p1'], inflight }).kind, 'send')
  const waiting = sendKeyOf({ ...base, body: '', pickedCount: 1, pickedParticipantIds: ['p1'], inflight: [{ dispatch: disp('d1', 'p1'), execution: exec('d1', 'waiting_approval') }] })
  assert.equal(waiting.kind, 'stop', '等待审批也算在跑')
  const asking = sendKeyOf({ ...base, body: '', pickedCount: 1, pickedParticipantIds: ['p1'], inflight: [{ dispatch: disp('d1', 'p1'), execution: exec('d1', 'waiting_input') }] })
  assert.equal(asking.kind, 'stop', 'F008：等你回答也算在跑（RUNNING 集合含 waiting_input）')
})

test('执行器不支持停止 → 停止键置灰并写明原因（不写「暂未开放」）', () => {
  const inflight = [{ dispatch: disp('d2', 'p2', 'submitted', 'e2e-nostop'), execution: exec('d2', 'running', 'e2e-nostop') }]
  const key = sendKeyOf({ ...base, body: '', pickedCount: 1, pickedParticipantIds: ['p2'], inflight })
  assert.equal(key.kind, 'stop')
  const why = key.kind === 'stop' ? key.target.disabledReason ?? '' : ''
  assert.match(why, /不支持停止/)
  assert.match(why, /上游无停止接口/)
  assert.doesNotMatch(why, /暂未开放/)
})

test('未 @ 且有成员在跑 → 停止弹出在跑成员列表；没人在跑 → 发送', () => {
  const inflight = [
    { dispatch: disp('d1', 'p1'), execution: exec('d1', 'running') },
    { dispatch: disp('d2', 'p2', 'submitted', 'e2e-nostop'), execution: exec('d2', 'running', 'e2e-nostop') },
    { dispatch: disp('d3', 'p3'), execution: exec('d3', 'unknown') },
  ]
  const key = sendKeyOf({ ...base, body: '', pickedCount: 0, pickedParticipantIds: [], inflight })
  assert.equal(key.kind, 'stop_menu')
  assert.deepEqual(key.kind === 'stop_menu' ? key.targets.map(t => [t.dispatchId, t.disabledReason !== undefined]) : [], [['d1', false], ['d2', true]], '状态未知的不进停止列表（处置在消息头）')
  assert.equal(sendKeyOf({ ...base, body: '', pickedCount: 0, pickedParticipantIds: [], inflight: [] }).kind, 'send')
})

test('启动窗口内 → 撤销；状态未知 → 照常发送；@ 多人或组合目标 → 发送', () => {
  assert.deepEqual(sendKeyOf({ ...base, body: '', pickedCount: 1, pickedParticipantIds: ['p1'], inflight: [{ dispatch: disp('d1', 'p1', 'pending_start') }] }), { kind: 'undo', dispatchId: 'd1' })
  assert.equal(sendKeyOf({ ...base, body: '', pickedCount: 1, pickedParticipantIds: ['p1'], inflight: [{ dispatch: disp('d1', 'p1'), execution: exec('d1', 'unknown') }] }).kind, 'send')
  const inflight = [{ dispatch: disp('d1', 'p1'), execution: exec('d1', 'running') }]
  assert.equal(sendKeyOf({ ...base, body: '', pickedCount: 2, pickedParticipantIds: ['p1', 'p2'], inflight }).kind, 'send')
  assert.equal(sendKeyOf({ ...base, body: '', pickedCount: 1, pickedParticipantIds: [], inflight }).kind, 'send')
})

test('F033-CODE-025：回车发送要求不在输入法组字中——isComposing 为真或 keyCode 为 229（WebKit 输入法确认候选）都不发送', () => {
  const enter = { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 }
  assert.equal(isSendEnter(enter), true, '普通回车发送')
  assert.equal(isSendEnter({ ...enter, shiftKey: true }), false, 'Shift+回车换行')
  assert.equal(isSendEnter({ ...enter, isComposing: true }), false, '组字中')
  assert.equal(IME_KEY_CODE, 229)
  assert.equal(isSendEnter({ ...enter, keyCode: IME_KEY_CODE }), false, 'WebKit 输入法回车：isComposing 已为 false、keyCode 为 229')
  assert.equal(isSendEnter({ ...enter, key: 'a', keyCode: 65 }), false, '非回车')
})
