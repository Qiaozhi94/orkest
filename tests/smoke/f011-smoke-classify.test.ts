/**
 * F011-CODE-011 —— 冒烟「成员没进 running 就结束」的判定纯逻辑离线回归：只有环境类失败码（缺二进制 / 未登录 / 额度 / 版本不兼容，
 * 即 contracts 的 `DEGRADED_FAILURE_CLASSES`）与「自然跑完、没有在跑窗口」才跳过；Core 自有码与其它执行失败一律判红，
 * 不得统称环境阻塞。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { earlyEndOf } from './support/f011-smoke.ts'

test('环境类失败码 → 跳过并写明；自然跑完 → 跳过（没有在跑窗口）', () => {
  for (const code of ['missing_binary', 'not_signed_in', 'rate_limited', 'incompatible_version']) {
    const r = earlyEndOf({ state: 'failed', failure_code: code })
    assert.equal(r?.kind, 'skip', code)
    assert.match(r?.reason ?? '', new RegExp(code))
  }
  assert.equal(earlyEndOf({ state: 'settled' })?.kind, 'skip')
})

test('Core 自有码与其它执行失败（scope_closing、start_interrupted、missing_source、protocol、无码）→ 判红', () => {
  for (const code of ['scope_closing', 'start_interrupted', 'missing_source', 'protocol', 'process_exit', undefined]) {
    const r = earlyEndOf({ state: 'failed', ...(code === undefined ? {} : { failure_code: code }) })
    assert.equal(r?.kind, 'fail', String(code))
  }
})

test('还没结束（submitted / running）→ 无判定', () => {
  assert.equal(earlyEndOf({ state: 'submitted' }), undefined)
})
