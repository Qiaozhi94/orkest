/**
 * F040-CODE-027 —— 每轮发出 prompt 之前的检查（`beforeTurn`）：首轮按拉起档（入参 undefined）、续派按该轮带的档；
 * 结论事件记到本轮（先于 prompt）；抛错即本轮不发（首轮按启动失败结算，续派当场拒绝）；只为接管 / 复活（无首轮）不查。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError, savedAllowRulesEvent } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

import { openRunning, openSession } from './support/harness.ts'
import { tick, waitFor } from './support/fake-agent.ts'

const FOUND = savedAllowRulesEvent({ status: 'found', rules: [{ action: 'shell', resource: 'npm test' }] })
const isSaved = (e: { kind: string; sourceType?: string }): boolean => e.kind === 'raw' && e.sourceType === 'orkest/saved-allow-rules'

function recorder(reject: (tier: ApprovalTier | undefined) => boolean = () => false) {
  const tiers: (ApprovalTier | undefined)[] = []
  const beforeTurn = async (tier: ApprovalTier | undefined) => {
    tiers.push(tier)
    if (reject(tier)) throw new ExecutorServiceError({ code: 'protocol', message: '严格档：已保存的总是允许' })
    return FOUND
  }
  return { tiers, beforeTurn }
}

test('CODE-027：首轮之前按拉起档检查一次，结论事件先于 prompt 发出', async () => {
  const r = recorder()
  const h = await openRunning({ beforeTurn: r.beforeTurn })
  assert.deepEqual(r.tiers, [undefined])
  const savedAt = h.events.findIndex(isSaved)
  assert.ok(savedAt >= 0)
  assert.ok(h.events.findIndex(e => e.kind === 'status' && (e as { state: string }).state === 'running') > savedAt, '结论在本轮开跑之前')
})

test('CODE-027：续派带严格档且检查抛错 → 续派当场拒绝，不发 prompt；标准档照常发并记结论', async () => {
  const r = recorder(tier => tier === 'strict')
  const h = await openRunning({ beforeTurn: r.beforeTurn })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  await assert.rejects(h.session.continue('again', { approvalTier: 'strict' }), (error: unknown) => error instanceof ExecutorServiceError && /严格档/u.test(error.message))
  await tick(10)
  assert.equal(h.proc.requests('session/prompt').length, 1, '被拒的一轮没有发出')
  await h.session.continue('again', { approvalTier: 'standard' })
  await waitFor(() => h.proc.requests('session/prompt').length === 2)
  assert.deepEqual(r.tiers, [undefined, 'strict', 'standard'])
  assert.equal(h.events.filter(isSaved).length, 2)
})

test('CODE-027：首轮之前的检查抛错 → 按启动失败结算（protocol），不发首轮', async () => {
  const r = recorder(() => true)
  const h = openSession({ beforeTurn: r.beforeTurn })
  const error = await h.until(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /严格档/u)
  assert.equal(h.proc.requests('session/prompt').length, 0)
})

test('CODE-027：没有首轮（只为接管 / 复活而开）→ 不检查，留给续派那一轮', async () => {
  const r = recorder()
  const h = openSession({ beforeTurn: r.beforeTurn, prompt: '' })
  await h.until(e => e.kind === 'status' && (e as { state: string }).state === 'ready')
  await tick(10)
  assert.deepEqual(r.tiers, [])
  assert.equal(h.events.some(isSaved), false)
})
