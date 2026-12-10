/**
 * T006 — 幂等键与确定性 id 派生（spec FR-001 / FR-002 / FR-003 / IR-005；design §3「确定性 id」）。
 *
 * 三条要锁住的性质：同输入同 id（重试与崩溃重放得到同一组 id）；异输入异 id（包括拼接歧义）；
 * 全部 path-safe（storage-json per-record 把 key 当路径段，T003 实测 `:` `/` `.` 写入即拒）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  approvalOperationIdOf,
  inputAnswerOperationIdOf,
  bodyDigestOf,
  defaultMemberIdOf,
  dispatchIdOf,
  dispatchStartOperationIdOf,
  executionIdOf,
  isPathSafeId,
  messageIdOf,
  numberedMemberIdOf,
  sendFingerprintOf,
  sendOperationIdOf,
  sessionIdOf,
  steerOperationIdOf,
  stopOperationIdOf,
  taskCreationIdsOf,
  userParticipantIdOf,
} from '../src/index.ts'

const COMBO = 'claude-code/cli-login/claude-sonnet-4-5/high'
const PATH_SAFE = /^[a-zA-Z0-9_-]+$/

function allIds(room: string, clientMessageId: string): string[] {
  const created = taskCreationIdsOf('create-1')
  const dispatch = dispatchIdOf(room, clientMessageId, 'p-1')
  const exec = executionIdOf(dispatch)
  return [
    created.task_id, created.room_id, created.idempotency_key,
    userParticipantIdOf(room), defaultMemberIdOf(room, COMBO), numberedMemberIdOf(room, COMBO, 'msg-1'),
    sendOperationIdOf(room, clientMessageId), messageIdOf(room, clientMessageId),
    dispatch, dispatchStartOperationIdOf(dispatch), exec, sessionIdOf(dispatch),
    steerOperationIdOf('msg-1', 'p-1'), stopOperationIdOf(dispatch), approvalOperationIdOf(exec, '7'), inputAnswerOperationIdOf(exec, '7'),
  ]
}

test('同输入同 id：重算两遍得到完全相同的一组 id', () => {
  assert.deepEqual(allIds('room-1', 'client:msg/1.a'), allIds('room-1', 'client:msg/1.a'))
})

test('全部 id path-safe，即使输入含 `:` `/` `.`（dsh session id 与客户端消息 id 不得直接作 key）', () => {
  for (const id of allIds('room-1', 'claude-code:exec-1/a.b')) {
    assert.match(id, PATH_SAFE, id)
    assert.ok(isPathSafeId(id))
    assert.ok(id.length <= 80, `定长且不触文件名上限：${id}`)
  }
  assert.equal(isPathSafeId('a/b'), false)
  assert.equal(isPathSafeId('a.b'), false)
  assert.equal(isPathSafeId('claude-code:exec-1'), false)
  assert.equal(isPathSafeId(''), false)
})

test('一组 id 两两不同（不同种类不会撞在同一个值上）', () => {
  const ids = allIds('room-1', 'm-1')
  assert.equal(new Set(ids).size, ids.length)
})

test('FR-002：用户参与者、默认成员与 #n 成员三者互不撞 id；同组合再次 @ 复用默认成员', () => {
  const room = 'room-1'
  const ids = [userParticipantIdOf(room), defaultMemberIdOf(room, COMBO), numberedMemberIdOf(room, COMBO, 'msg-1')]
  assert.equal(new Set(ids).size, 3)
  assert.equal(defaultMemberIdOf(room, COMBO), defaultMemberIdOf(room, COMBO))
  assert.notEqual(numberedMemberIdOf(room, COMBO, 'msg-1'), numberedMemberIdOf(room, COMBO, 'msg-2'))
  assert.notEqual(defaultMemberIdOf('room-1', COMBO), defaultMemberIdOf('room-2', COMBO))
})

test('拼接歧义不撞 id：("a|b","c") 与 ("a","b|c") 必须不同', () => {
  assert.notEqual(messageIdOf('a|b', 'c'), messageIdOf('a', 'b|c'))
  assert.notEqual(steerOperationIdOf('ab', 'c'), steerOperationIdOf('a', 'bc'))
  assert.notEqual(approvalOperationIdOf('e1', '12'), approvalOperationIdOf('e11', '2'))
})

test('send 的 operation id 按 (room, clientMessageId) 派生：同一 id 换 Room 不串', () => {
  assert.notEqual(sendOperationIdOf('room-1', 'm-1'), sendOperationIdOf('room-2', 'm-1'))
  assert.notEqual(dispatchIdOf('room-1', 'm-1', 'p-1'), dispatchIdOf('room-1', 'm-1', 'p-2'))
})

test('审批幂等键按 (execution_id, requestId)：新一轮同号 requestId 不撞旧 operation（FR-010 / IR-005）', () => {
  const e1 = executionIdOf(dispatchIdOf('room-1', 'm-1', 'p-1'))
  const e2 = executionIdOf(dispatchIdOf('room-1', 'm-2', 'p-1'))
  assert.notEqual(approvalOperationIdOf(e1, '1'), approvalOperationIdOf(e2, '1'))
})

test('创建任务：同一幂等键得到同一 task / room；不同键不同', () => {
  assert.deepEqual(taskCreationIdsOf('k-1'), taskCreationIdsOf('k-1'))
  assert.notEqual(taskCreationIdsOf('k-1').task_id, taskCreationIdsOf('k-2').task_id)
})

test('send 指纹：正文或 @ 目标变化都会改变指纹（同 id 不同内容 → 结构化拒绝的判据）', () => {
  const base = sendFingerprintOf('@codex 干活', ['p-1'])
  assert.equal(base, sendFingerprintOf('@codex 干活', ['p-1']))
  assert.notEqual(base, sendFingerprintOf('@codex 干活！', ['p-1']))
  assert.notEqual(base, sendFingerprintOf('@codex 干活', ['p-2']))
  assert.notEqual(base, sendFingerprintOf('@codex 干活', ['p-1', 'p-2']))
  assert.notEqual(sendFingerprintOf('a', ['b', 'c']), sendFingerprintOf('a', ['b,c']))
})

test('body_digest：确定、定长、不含正文', () => {
  const body = '把 README 的安装段补全'
  assert.equal(bodyDigestOf(body), bodyDigestOf(body))
  assert.notEqual(bodyDigestOf(body), bodyDigestOf(`${body} `))
  assert.match(bodyDigestOf(body), /^[0-9a-f]{64}$/)
})
