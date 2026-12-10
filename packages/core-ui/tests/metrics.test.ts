/**
 * F003 T027 / CODE-007 — 产品层首响打点（点击发送 → 该派工的行出现在时间线）。
 *
 * 推送与回包谁先到不确定：Room 推送（50ms 合并）可能先于 `send` 的回包把行画出来，此时登记还没发生。
 * 这种情况下样本不得丢——行出现的时刻先记下，登记时补算（ci:local 真实 claude 冒烟实测丢过样本）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { expectFirstPaint, sawDispatchRow } from '../src/client/metrics.ts'

const samples = (): number[] => (globalThis as { __orkestMetrics?: { productFirstPaintMs: number[] } }).__orkestMetrics?.productFirstPaintMs ?? []

test('先登记、后出现：记一个样本（点击 → 行出现）', () => {
  const before = samples().length
  const clickedAt = performance.now() - 30
  expectFirstPaint(['d-order-1'], clickedAt)
  sawDispatchRow('d-order-1')
  assert.equal(samples().length, before + 1)
  assert.ok((samples().at(-1) ?? -1) >= 30)
})

test('推送先于回包：行先出现、后登记——仍记一个样本，且按行出现的时刻算（不是登记时刻）', async () => {
  const before = samples().length
  const clickedAt = performance.now()
  await new Promise(r => setTimeout(r, 20))
  sawDispatchRow('d-race-1')
  await new Promise(r => setTimeout(r, 60))
  expectFirstPaint(['d-race-1'], clickedAt)
  assert.equal(samples().length, before + 1, '样本不得丢')
  const ms = samples().at(-1) ?? -1
  // 下限留 1ms：libuv 定时器按毫秒取整的循环时钟计时，按 performance.now() 量 setTimeout(20) 可能只过了 19.x ms（偶发 19ms 红）。
  assert.ok(ms >= 19 && ms < 70, `应按行出现时刻计（约 20ms），实得 ${ms}ms`)
})

test('同一派工只记一次：重复挂载或重复登记不产生第二个样本', () => {
  const before = samples().length
  expectFirstPaint(['d-once-1'], performance.now())
  sawDispatchRow('d-once-1')
  sawDispatchRow('d-once-1')
  expectFirstPaint(['d-once-1'], performance.now())
  sawDispatchRow('d-once-1')
  assert.equal(samples().length, before + 1)
})
