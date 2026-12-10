/**
 * F014 T017（spec FR-012；F008 FR-010）——Orkest 成员用量：只读成员会话日志（`assistant/message` 的 `usage`），**不读成员私有库**，
 * 按执行器、近 7 天（以执行开始时刻判）汇总会话数 / 轮次数 / token 数；与 CLI 本机用量不相加、各注口径。
 * 读不出的会话日志跳过（计入 `unreadable`，不估算）；没有任何执行为 `undefined`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutionRef } from '@qiaozhi/orkest-core-domain'

import { memberUsageOf } from '../src/member-usage.ts'

const NOW = Date.parse('2026-10-31T10:00:00.000Z')
const day = 24 * 3_600_000
const exec = (id: string, sessionId: string, executorId: string, startedMsAgo: number): ExecutionRef => ({
  execution_id: id, dispatch_id: `d_${id}`, sequence: 1, executor_id: executorId, runtime_id: 'local', executor_session_id: sessionId,
  observed_state: 'completed', cold_start: false, started_at: new Date(NOW - startedMsAgo).toISOString(), last_observed_at: new Date(NOW).toISOString(),
})
const turn = (totalTokens?: number, n = 1) => ({ type: 'assistant/message', data: { turn: n, message: {}, ...(totalTokens === undefined ? {} : { usage: { totalTokens } }) } })

test('按执行器、近 7 天汇总；同一会话多次执行只算一个会话；超出窗口与别的执行器不计', async () => {
  const logs: Record<string, unknown[]> = {
    s1: [turn(undefined, 1), turn(100, 1), turn(50, 2), { type: 'tool/result', data: {} }], // 第 1 轮两条 assistant/message 只算一轮
    s2: [turn(10, 1), turn(undefined, 2)],
    old: [turn(999)],
    other: [turn(7)],
  }
  const read: string[] = []
  const usage = await memberUsageOf({
    executions: [exec('e1', 's1', 'zcode', day), exec('e2', 's1', 'zcode', 2 * day), exec('e3', 's2', 'zcode', 3 * day), exec('e4', 'old', 'zcode', 8 * day), exec('e5', 'other', 'codex', day)],
    readSessionEvents: async id => { read.push(id); return logs[id] ?? [] },
  }, 'zcode', NOW)
  assert.deepEqual(usage, { label: 'Orkest 成员用量（成员会话日志）', window: '7d', sessions: 2, turns: 4, totalTokens: 160 })
  assert.deepEqual(read.sort(), ['s1', 's2'], '只读窗口内该执行器的成员会话日志，每个会话一次')
})

test('读不出的会话跳过、记 unreadable；该执行器没有任何执行 → undefined', async () => {
  const usage = await memberUsageOf({
    executions: [exec('e1', 's1', 'zcode', day), exec('e2', 'bad', 'zcode', day)],
    readSessionEvents: async id => { if (id === 'bad') throw new Error('日志损坏'); return [turn(5)] },
  }, 'zcode', NOW)
  assert.deepEqual(usage, { label: 'Orkest 成员用量（成员会话日志）', window: '7d', sessions: 1, turns: 1, totalTokens: 5, unreadable: 1 })
  assert.equal(await memberUsageOf({ executions: [], readSessionEvents: async () => [] }, 'zcode', NOW), undefined)
})
