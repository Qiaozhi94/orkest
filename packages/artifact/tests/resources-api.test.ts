/**
 * F015-CODE-016 —— 资源视图的 Remote 门面：服务还在启动（`not_ready`）不是读取失败——分区显示「读取中」并延时重试；
 * 其它拒绝 / 网关失败照旧是出错态（带重试按钮）。插件（`orkestArtifacts`）与 Core（`orkestWorkspace`）同一口径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import * as api from '../src/client/api.ts'
import type { Namespace } from '../src/client/api.ts'

/** 网关把 unary 返回值包成 `{ ok: true, value }`；业务拒绝在 value 里。 */
const ns = (value: unknown): Namespace => ({ list: async () => ({ ok: true, value }), listChangeSets: async () => ({ ok: true, value }) })

test('not_ready：读接口抛出的错误带 code，映射为读取中 + 延时重试（产出与变更两边一样）', async () => {
  const notReady = { ok: false, code: 'not_ready', message: 'Artifact 插件尚未就绪' }
  for (const read of [() => api.artifactsApiOf(ns(notReady)).list('tsk_1'), () => api.workspaceApiOf(ns(notReady)).listChangeSets('tsk_1')]) {
    const error = await read().then(() => undefined, (e: unknown) => e)
    assert.equal((error as { code?: unknown } | undefined)?.code, 'not_ready')
    const failure = api.queryFailureOf(error)
    assert.deepEqual(failure.query, { status: 'loading' })
    assert.equal(failure.retryMs, api.NOT_READY_RETRY_MS)
    assert.ok(api.NOT_READY_RETRY_MS > 0 && api.NOT_READY_RETRY_MS < 10_000)
  }
})

test('其它拒绝 / 网关失败：出错态，不自动重试', async () => {
  const error = await api.artifactsApiOf(ns({ ok: false, code: 'unavailable', message: '暂时不可用' })).list('tsk_1').then(() => undefined, (e: unknown) => e)
  const failure = api.queryFailureOf(error)
  assert.equal(failure.query.status, 'error')
  assert.match(failure.query.status === 'error' ? failure.query.message : '', /暂时不可用/)
  assert.equal(failure.retryMs, undefined)
  const gateway = api.queryFailureOf(new Error('网关断开'))
  assert.deepEqual([gateway.query, gateway.retryMs], [{ status: 'error', message: '网关断开' }, undefined])
})
