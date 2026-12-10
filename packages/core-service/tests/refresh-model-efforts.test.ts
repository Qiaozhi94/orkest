/**
 * F040 T010 / FR-006 / IR-001 / AC-007 —— Core 的「重新读取深度」：转发给执行器服务；成功后重探一次组合事实，
 * 新档位进组合清单；失败不重探、原因原样给界面；执行器服务不支持即 failed。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ModelEffortsRefresh } from '@qiaozhi/orkest-contracts'

import { createCoreFacade } from '../src/wiring.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

async function facadeWith(refresh: ((executorId: string, model?: string) => Promise<ModelEffortsRefresh>) | undefined) {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  if (refresh !== undefined) Object.assign(executors, { refreshModelEfforts: refresh })
  let probes = 0
  const local = executors.local.bind(executors)
  executors.local = async () => { probes += 1; return local() }
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, comboFactsTtlMs: 0,
  })
  return { core, f, probes: () => probes }
}

test('F040 T010：转发执行器 id 与模型；done 后重探一次组合事实', async () => {
  const seen: [string, string | undefined][] = []
  const { core, f, probes } = await facadeWith(async (executorId, model) => { seen.push([executorId, model]); return { status: 'done', read: 1, failed: 0 } })
  try {
    const before = probes()
    assert.deepEqual(await core.refreshModelEfforts('opencode', 'opencode-go/deepseek-v4.1-flash'), { status: 'done', read: 1, failed: 0 })
    assert.deepEqual(seen, [['opencode', 'opencode-go/deepseek-v4.1-flash']])
    assert.equal(probes(), before + 1, '成功后重探一次')
  } finally { await core.close(); await f.close() }
})

test('F040 T010：failed → 原因原样返回、不重探', async () => {
  const { core, f, probes } = await facadeWith(async () => ({ status: 'failed', read: 0, failed: 2, reason: 'OpenCode 不可用' }))
  try {
    const before = probes()
    assert.deepEqual(await core.refreshModelEfforts('opencode'), { status: 'failed', read: 0, failed: 2, reason: 'OpenCode 不可用' })
    assert.equal(probes(), before)
  } finally { await core.close(); await f.close() }
})

test('F040 T010：执行器服务不支持 → failed「不支持」', async () => {
  const { core, f } = await facadeWith(undefined)
  try {
    const result = await core.refreshModelEfforts('codex')
    assert.equal(result.status, 'failed')
    assert.match(result.reason ?? '', /不支持重新读取深度/u)
  } finally { await core.close(); await f.close() }
})
