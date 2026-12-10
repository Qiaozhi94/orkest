/**
 * BUG-20261009001 — 执行器 start / continue 同步拒绝（`ExecutorServiceError`）的原因原文落到 Dispatch 的 `failure_detail`，
 * 重启后仍在；非结构化异常（Core 自己的意外）只记 `protocol`、不把异常文本当原因。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { FAILURE_DETAIL_MAX } from '@qiaozhi/orkest-core-domain'

import { dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered } from './support/mode-harness.ts'

test('start 同步拒绝：failure_code 与原因原文都落盘，重启后仍在', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.reject('start', 'unsupported')
    const failed = await delivered(h, 'm-1', 'implement')
    assert.equal(failed.state, 'failed')
    assert.equal(failed.failure_code, 'unsupported')
    assert.equal(failed.failure_detail, 'fake start rejected: unsupported')
    const r = await h.restart()
    try {
      assert.equal(r.f.store.get('dispatches', failed.dispatch_id)?.failure_detail, 'fake start rejected: unsupported', '重启后原因仍在')
    } finally { await r.f.close() }
  } finally { await h.f.close() }
})

test('continue 同步拒绝：同样记下原因原文', async () => {
  const h = await dispatchHarness()
  try {
    await answered(h, 'm-1', 'implement', '好')
    h.executors.reject('continue', 'session_busy')
    const failed = await delivered(h, 'm-2', 'implement')
    assert.equal(failed.failure_code, 'session_busy')
    assert.equal(failed.failure_detail, 'fake continue rejected: session_busy')
  } finally { await h.f.close() }
})

test('原因原文截断到上限', async () => {
  const h = await dispatchHarness()
  try {
    const long = `zcode 当前默认模型 GLM 没有深度 max（可选：${'x'.repeat(FAILURE_DETAIL_MAX)}）`
    h.executors.rejectWith('start', 'unsupported', long)
    const failed = await delivered(h, 'm-1', 'implement')
    assert.equal(failed.failure_detail?.length, FAILURE_DETAIL_MAX)
    assert.ok(long.startsWith(failed.failure_detail ?? '?'))
  } finally { await h.f.close() }
})
