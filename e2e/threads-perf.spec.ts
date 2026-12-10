/**
 * F011 T033（NFR-004，AC-017）——会话面在 200 个 Orkest 会话 + 200 个需要过滤的 dsh 会话下，点「会话」到左栏出现首屏行 ≤ 1 秒（本机）。
 * 夹具：经 Core `startRoom` 建 200 个独立会话、每个都派给替身执行器——于是 dsh 会话目录里同时多出 200 个 Orkest 成员会话，
 * dsh 分类要按成员清单把它们全部滤掉（同时压测过滤路径）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SKIP, useEnv } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'

const env = useEnv()
const N = 200

test('AC-017：200 个 Orkest 会话 + 200 个成员会话下，会话面首屏 ≤ 1 秒；dsh 分类滤掉全部成员会话', { skip: SKIP, timeout: 600_000 }, async () => {
  const page = await env.current.open()
  const combos = await callRemote<{ comboRef: string; executorId: string }[]>(page, 'orkestProjection/combos', { input: {} })
  const fake = combos.find(c => c.comboRef.startsWith('e2e-full'))
  assert.ok(fake !== undefined, '替身执行组合在线')
  const stamp = String(Date.now())
  for (let i = 0; i < N; i += 20) {
    await Promise.all(Array.from({ length: Math.min(20, N - i) }, (_, k) => {
      const n = i + k
      return callRemote(page, 'orkestRooms/startRoom', { input: { body: `性能夹具 ${stamp} #${String(n)}`, mentions: [{ comboRef: fake.comboRef }], clientMessageId: `perf-${stamp}-${String(n)}`, idempotencyKey: `perf-${stamp}-${String(n)}` } })
    }))
  }
  // 派工异步交付：等执行引用（成员会话）全部建出
  let ids: string[] = []
  for (let waited = 0; waited < 180_000; waited += 1_000) {
    ids = (await callRemote<{ ids: string[] }>(page, 'orkestProjection/memberSessionIds', { _input: {} })).ids
    if (ids.length >= N) break
    await page.waitForTimeout(1_000)
  }
  assert.ok(ids.length >= N, `成员会话至少 ${String(N)} 个（实际 ${String(ids.length)}）`)
  await page.reload()
  await page.locator('[data-orkest-workbench]').waitFor({ timeout: 30_000 })
  await page.waitForTimeout(2_000) // 让任务面首推与执行器探测先结束，只测会话面
  const t0 = Date.now()
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-tab="solo"]')
  await page.locator('[data-room-row]').first().waitFor({ timeout: 10_000 })
  const elapsed = Date.now() - t0
  console.log(`[perf] 会话面首屏 ${String(elapsed)}ms（${String(await page.locator('[data-room-row]').count())} 行）`)
  assert.ok(elapsed <= 1_000, `首屏 ${String(elapsed)}ms ≤ 1000ms`)
  await page.click('[data-threads-tab="solo"]')
  await page.locator('[data-native-filter="ready"]').waitFor({ timeout: 10_000 })
  const listed = await page.locator('[data-native-row]').evaluateAll(els => els.map(e => e.getAttribute('data-native-row')))
  const member = new Set(ids)
  assert.equal(listed.filter(id => id !== null && member.has(id)).length, 0, 'dsh 分类不含任何成员会话')
  await page.close()
})
