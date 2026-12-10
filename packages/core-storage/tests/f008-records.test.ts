/**
 * F008 design §0 第 2 条 / AC-005：可应答提问的存储扩展只给两处 zod enum 各追加一个值，不新增字段——
 * `executions.observed_state += 'waiting_input'`、`operations.kind += 'input_answer'`。
 * 锁住：新值可写可读（漏登记会让带新值的记录在重启时被 backup-and-skip，静默失效 #2 / #11）；旧记录（只用旧值）原样读回；
 * 写入经 `CoreStore.put` 先校验，非法值当场被拒；真实 domain 重开后原样读回。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { inputAnswerOperationIdOf } from '@qiaozhi/orkest-core-domain'
import type { ExecutionRef, Operation } from '@qiaozhi/orkest-core-domain'

import { createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-10-09T10:00:00.000Z'

const LEGACY_EXEC = {
  execution_id: 'exe_1', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 'ses_1',
  observed_state: 'waiting_approval', cold_start: true, last_observed_at: AT,
} as const satisfies ExecutionRef
const WAITING_INPUT = { ...LEGACY_EXEC, execution_id: 'exe_2', executor_id: 'zcode', observed_state: 'waiting_input' } as const satisfies ExecutionRef
const ANSWER_OP = {
  operation_id: inputAnswerOperationIdOf('exe_2', 'perm_q'), kind: 'input_answer', state: 'settled', dispatch_id: 'dsp_1', execution_id: 'exe_2',
  intent: { request_id: 'perm_q', action: 'accept' }, outcome: 'delivered', created_at: AT, settled_at: AT,
} as const satisfies Operation

test('新枚举值过 schema：observed_state = waiting_input、operation kind = input_answer；旧值照旧', () => {
  assert.deepEqual(recordSchemas.executions.parse(WAITING_INPUT), WAITING_INPUT)
  assert.deepEqual(recordSchemas.executions.parse(LEGACY_EXEC), LEGACY_EXEC)
  assert.deepEqual(recordSchemas.operations.parse(ANSWER_OP), ANSWER_OP)
  assert.equal(recordSchemas.executions.safeParse({ ...LEGACY_EXEC, observed_state: 'waiting_answer' }).success, false, '枚举外的值仍被拒')
  assert.equal(recordSchemas.operations.safeParse({ ...ANSWER_OP, kind: 'answer' }).success, false)
})

test('真实 domain：带新值的记录经 CoreStore.put 写入、重开后原样读回（不被 backup-and-skip）；旧记录同在', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    await s1.put('executions', LEGACY_EXEC)
    await s1.put('executions', WAITING_INPUT)
    await s1.put('operations', ANSWER_OP)
    await assert.rejects(s1.put('executions', { ...LEGACY_EXEC, execution_id: 'exe_bad', observed_state: 'nope' } as never), '坏值当场被拒（#11）')
    await s1.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    assert.deepEqual(s2.get('executions', 'exe_2'), WAITING_INPUT)
    assert.deepEqual(s2.get('executions', 'exe_1'), LEGACY_EXEC)
    assert.deepEqual(s2.get('operations', ANSWER_OP.operation_id), ANSWER_OP)
    assert.equal(s2.get('executions', 'exe_bad'), undefined)
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})
