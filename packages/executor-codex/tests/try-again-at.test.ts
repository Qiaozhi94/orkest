/**
 * F014 T008（spec FR-008；design §4「失败的 resetsAt」、§5「Codex try again at 解析」）——Codex 额度失败带结构化重置时刻。
 *
 * Codex 的额度报错原文只给钟点（「try again at 5:44 PM」，BUG-20260929008 实录），可带日期（「on Nov 3」）；不带时区，按本机时区
 * 推下一次该钟点。额度类 codexErrorInfo 都是账户级（`limitScope = 'account'`）。认不出就只留原文。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { nextWallClock } from '@qiaozhi/orkest-contracts'

import { CodexEventMapper } from '../src/mapping.ts'

const NOW = Date.parse('2026-10-31T10:00:00.000Z')

function errorOf(message: string, info: unknown = 'usageLimitExceeded'): { code: string; message: string; resetsAt?: number; limitScope?: string } {
  const out = new CodexEventMapper(() => undefined, () => NOW).notification('error', { threadId: 't', turnId: 'u', willRetry: false, error: { message, codexErrorInfo: info } })
  return out[0] as { code: string; message: string; resetsAt?: number; limitScope?: string }
}

test('「try again at 5:44 PM」→ 本机时区下一个 17:44；账户级；原文保留', () => {
  const text = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 5:44 PM."
  const e = errorOf(text)
  assert.equal(e.code, 'rate_limited')
  assert.equal(e.message, text)
  assert.equal(e.resetsAt, nextWallClock({ hour: 17, minute: 44, second: 0 }, NOW))
  assert.equal(e.limitScope, 'account')
})

test('带秒与带日期的变体', () => {
  assert.equal(errorOf('try again at 5:44:30 PM.').resetsAt, nextWallClock({ hour: 17, minute: 44, second: 30 }, NOW))
  assert.equal(errorOf('try again on Nov 3rd, 2026 9:30 AM.').resetsAt, nextWallClock({ hour: 9, minute: 30, second: 0, month: 11, day: 3 }, NOW))
  assert.equal(errorOf('try again at Nov 3, 9:30 AM').resetsAt, nextWallClock({ hour: 9, minute: 30, second: 0, month: 11, day: 3 }, NOW))
})

test('认不出的形态不给 resetsAt（不估算）；rateLimitExceeded 同样账户级', () => {
  for (const text of ['额度已耗尽', 'try again later', 'try again in a few hours', 'try again at noon']) {
    const e = errorOf(text)
    assert.equal(e.resetsAt, undefined, text)
    assert.equal(e.limitScope, 'account', '没有时刻也知道是账户级')
  }
  assert.equal(errorOf('try again at 1:05 AM', 'rateLimitExceeded').resetsAt, nextWallClock({ hour: 1, minute: 5, second: 0 }, NOW))
})

test('非额度失败不解析、不带 limitScope', () => {
  const e = errorOf('try again at 5:44 PM', 'sessionBudgetExceeded')
  assert.equal(e.code, 'sessionBudgetExceeded')
  assert.equal(e.resetsAt, undefined)
  assert.equal(e.limitScope, undefined)
})
