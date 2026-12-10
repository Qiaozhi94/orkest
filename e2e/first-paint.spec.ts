/**
 * T027 — 产品层首响（spec NFR-001 / AC-004，design §6）：点击发送 → 该派工的 `pending_start` 行出现。
 * 界面打点写进 `__orkestMetrics.productFirstPaintMs` 并打一行控制台日志；这里读出可读数值并按 p50 ≤ 1.5s 判定。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('产品层首响：连续 5 次派工，每次点击发送到 pending_start 行出现都有数值，p50 ≤ 1500ms', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const logs: string[] = []
  page.on('console', m => { if (m.text().includes('产品层首响')) logs.push(m.text()) })
  await newTask(page, '首响：打点')
  for (let i = 0; i < 5; i++) {
    const target = i === 0 ? 'c:e2e-full' : 'p:'
    await send(page, `第 ${i + 1} 次`, [target])
    await page.waitForFunction(n => ((globalThis as { __orkestMetrics?: { productFirstPaintMs: number[] } }).__orkestMetrics?.productFirstPaintMs.length ?? 0) >= n, i + 1, { timeout: 10_000 })
    await page.locator('[data-dispatch-row]').nth(i).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  }
  const samples = await page.evaluate(() => (globalThis as { __orkestMetrics?: { productFirstPaintMs: number[] } }).__orkestMetrics?.productFirstPaintMs ?? [])
  const sorted = [...samples].sort((a, b) => a - b)
  const p50 = sorted[Math.floor(sorted.length / 2)] as number
  console.log(`[T027] 产品层首响样本（ms）：${samples.join(', ')}；p50 = ${p50}ms`)
  assert.equal(samples.length, 5)
  assert.ok(samples.every(ms => Number.isFinite(ms) && ms >= 0))
  assert.ok(p50 <= 1500, `p50 ${p50}ms 超过 1.5s`)
  assert.equal(logs.length, 5, '每次打点都有一行可读日志')
  await page.close()
})
