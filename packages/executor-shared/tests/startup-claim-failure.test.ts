/**
 * F036 T006（`US-002`, `FR-002`, `AC-003`）：启动接管的最终失败事实（design §4「计入 / 不计入 / 清除」）。
 * 门面 `startupClaimFailure` 的装配见 `startup-gate-settle.test.ts` 同一夹具下的用例（本文件只测记录口径）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { claimOnActivation, claimSession, recordClaimOutcomes, retryConflictedClaims, startupClaimFailureOf } from '../src/takeover.ts'
import { takeoverHarness } from './support/takeover-harness.ts'

test('计入：首轮写所有权被占、重试用尽仍失败 → 带原因；清除：之后显式 claim 取到写句柄即清除', async () => {
  const h = takeoverHarness()
  h.seed('ses_a', 'claimed')
  h.seed('ses_b', 'claimed')
  h.persistence.holdElsewhere('ses_b')
  const first = await claimOnActivation(h.deps)
  recordClaimOutcomes(h.deps, first)
  const retried = await retryConflictedClaims(h.deps, first, { delays: [0], sleep: async () => {} })
  recordClaimOutcomes(h.deps, retried)
  assert.equal(startupClaimFailureOf(h.deps, 'ses_a'), undefined)
  assert.match(startupClaimFailureOf(h.deps, 'ses_b')?.reason ?? '', /write ownership conflict on "ses_b"/)

  // 另一个持有者放手后，续派前的接管 / 显式 claim 取到写句柄 → 清除。
  const other = await h.persistence.open('ses_b', 'read')
  await other.close() // close 让夹具放掉 ses_b 的占用
  assert.equal((await claimSession(h.deps, 'ses_b')).state, 'claimed')
  assert.equal(startupClaimFailureOf(h.deps, 'ses_b'), undefined)
})

test('计入：重试接上的会话清除首轮的失败', async () => {
  const h = takeoverHarness()
  h.seed('ses_c', 'claimed')
  h.persistence.holdElsewhere('ses_c')
  const first = await claimOnActivation(h.deps)
  recordClaimOutcomes(h.deps, first)
  assert.ok(startupClaimFailureOf(h.deps, 'ses_c') !== undefined)
  const retried = await retryConflictedClaims(h.deps, first, {
    delays: [0],
    sleep: async () => { const held = await h.persistence.open('ses_c', 'read'); await held.close() },
  })
  recordClaimOutcomes(h.deps, retried)
  assert.equal(startupClaimFailureOf(h.deps, 'ses_c'), undefined)
})

test('计入：未知会话等非冲突失败同样计入（原因原样）', () => {
  const h = takeoverHarness()
  recordClaimOutcomes(h.deps, [{ sessionId: 'ses_x', state: 'failed', reason: 'ownership record for "ses_x" was not updated: disk full' }])
  assert.deepEqual(startupClaimFailureOf(h.deps, 'ses_x'), { reason: 'ownership record for "ses_x" was not updated: disk full' })
})

test('不计入：本实例此时已持有写句柄（期间接管已取到）→ 过时的失败结论不记', async () => {
  const h = takeoverHarness()
  h.seed('ses_d', 'claimed')
  assert.equal((await claimSession(h.deps, 'ses_d')).state, 'claimed')
  recordClaimOutcomes(h.deps, [{ sessionId: 'ses_d', state: 'failed', reason: 'stale' }])
  assert.equal(startupClaimFailureOf(h.deps, 'ses_d'), undefined)
})

test('不重试：会话文件不存在等非所有权冲突的失败不标 conflict（启动门控不必白等约一分钟的重试）', async () => {
  const h = takeoverHarness()
  h.seed('ses_gone', 'claimed')
  const notFound = Object.assign(new Error('session "ses_gone" not found'), { name: 'SessionPersistenceNotFoundError' })
  const open = h.persistence.open.bind(h.persistence)
  h.persistence.open = async (id, access) => { if (id === 'ses_gone') throw notFound; return open(id, access) }
  const [outcome] = await claimOnActivation(h.deps)
  assert.equal(outcome?.state, 'failed')
  assert.equal(outcome?.conflict, undefined, '不进冲突重试')
  assert.match(outcome?.reason ?? '', /cannot open "ses_gone" for write: session "ses_gone" not found/)
  let slept = 0
  const retried = await retryConflictedClaims(h.deps, [outcome!], { sleep: async () => { slept += 1 } })
  assert.equal(slept, 0, '没有退避')
  assert.equal(retried.length, 0)
})
