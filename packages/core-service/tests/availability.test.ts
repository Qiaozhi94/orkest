/**
 * CODE-005 — 执行器可用性判定不得在发送路径上做真实探测（用户裁决 2026-09-24「离线读缓存」）：
 *
 * - 「插件未加载」实时判定（读注册表的能力位缓存，不触发探测）；
 * - 「离线 / 降级」读最近一次探测结论：首次使用时预热一次，之后超过 TTL 在后台刷新，也可显式刷新；
 *   滞后期内派出的工在交付时由执行器拒绝并落 failed（带失败码），不会产生无归属执行。
 * - 真实探测一次数秒：send 必须在 1.5 秒内写出 pending_start（NFR-001），且探测不占串行队列。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchHarness } from './support/dispatch-harness.ts'

test('探测很慢（每次 2 秒）时：预热之后 send 仍在 1.5 秒内受理，写出 pending_start', async () => {
  const h = await dispatchHarness()
  try {
    await h.dispatch.refreshAvailability()
    const origList = h.executors.list.bind(h.executors)
    h.executors.list = async () => { await new Promise(r => setTimeout(r, 2_000)); return origList() }
    const started = Date.now()
    const r = await h.send('m-1', '@codex 干活')
    const elapsed = Date.now() - started
    assert.equal(r.ok, true)
    assert.ok(elapsed < 1_500, `send 用了 ${elapsed}ms`)
    assert.equal(h.f.store.list('dispatches')[0]?.state, 'pending_start')
  } finally { await h.f.close() }
})

test('插件未加载：不等刷新，立即整条拒绝（实时判定，读注册表）', async () => {
  const h = await dispatchHarness()
  try {
    await h.dispatch.refreshAvailability()
    h.executors.unregister('codex')
    const r = await h.send('m-1', '@codex 干活')
    assert.equal(r.ok, false)
    if (!r.ok) { assert.equal(r.code, 'executor_unavailable'); assert.match(r.message, /未加载/) }
  } finally { await h.f.close() }
})

test('离线：以最近一次探测结论为准——刷新前按上次结论受理，刷新后整条拒绝', async () => {
  const h = await dispatchHarness()
  try {
    await h.dispatch.refreshAvailability()
    h.executors.setOffline('codex', '未登录')
    const before = await h.send('m-1', '@codex 第一条')
    assert.equal(before.ok, true, '滞后期内按上次结论受理（交付时由执行器拒绝）')
    await h.dispatch.refreshAvailability()
    const r = await h.send('m-3', '@codex 第三条')
    assert.equal(r.ok, false)
    if (!r.ok) { assert.equal(r.code, 'executor_unavailable'); assert.match(r.message, /未登录/) }
  } finally { await h.f.close() }
})

test('结论过期（超过 TTL）：下一次判定触发后台刷新，不阻塞本次；刷新完成后的判定用新结论', async () => {
  const h = await dispatchHarness({ availabilityTtlMs: 30 })
  try {
    await h.dispatch.refreshAvailability()
    let lists = 0
    const origList = h.executors.list.bind(h.executors)
    h.executors.list = async () => { lists += 1; return origList() }
    h.executors.setOffline('codex', '未登录')
    await new Promise(r => setTimeout(r, 50))
    await h.send('m-1', '@codex 第一条')
    await new Promise(r => setTimeout(r, 20))
    assert.ok(lists >= 1, '过期后触发了刷新')
    const r = await h.send('m-2', '@codex 第二条')
    assert.equal(r.ok, false)
  } finally { await h.f.close() }
})
