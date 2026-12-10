/**
 * F007 T012 / FR-007 / DR-001 / AC-003 —— 所有权记录带 optional `workspace`（所有执行器都写），接管以它为工作目录；
 * 适配器声明 `requiresRecordedWorkspace`（ACP）且记录缺它时，在拉起进程**之前**明确失败（零副作用）；
 * 旧记录（无 workspace）的 Codex / Claude 接管沿用 `process.cwd()`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { AdapterOpenInput, ExecutorAdapter } from '../src/types.ts'
import { newOwnedSession } from '../src/owned-session.ts'
import { descriptor, fakeAdapter, fakePersistence, makeRegistry } from './support/registry-harness.ts'

test('start 落所有权记录时写入 workspace（所有执行器一视同仁）', async () => {
  const { registry, store } = makeRegistry(fakeAdapter(), fakePersistence())
  const accepted = await registry.start({ executorId: 'codex', workspace: '/proj/alpha', prompt: 'p', executionId: 'e1' })
  assert.equal(store.records.get(accepted.sessionId)?.workspace, '/proj/alpha')
})

test('newOwnedSession：给了 workspace 才带这个键（旧记录与未知同形）', () => {
  assert.equal('workspace' in newOwnedSession('s', 'codex', 'local', 1), false)
  assert.equal(newOwnedSession('s', 'codex', 'local', 1, 'thread', '/w').workspace, '/w')
})

test('接管用记录的 workspace；旧记录缺它时沿用 process.cwd()（Codex / Claude 行为不变）', async () => {
  const { registry, adapter } = makeRegistry()
  await registry.openForTakeover({ sessionId: 's1', executorId: 'codex', cliSessionId: 't1', workspace: '/recorded' })
  await registry.openForTakeover({ sessionId: 's2', executorId: 'codex', cliSessionId: 't2' })
  assert.deepEqual((adapter.opened as AdapterOpenInput[]).map(i => i.workspace), ['/recorded', process.cwd()])
})

test('ACP（requiresRecordedWorkspace）缺 workspace：拉起之前明确失败，零副作用', async () => {
  const acp: ExecutorAdapter & { opened: unknown[] } = { ...fakeAdapter({ descriptor: descriptor({ id: 'opencode', protocolFamily: 'acp' }) }), requiresRecordedWorkspace: true }
  const { registry } = makeRegistry(acp as never)
  await assert.rejects(registry.openForTakeover({ sessionId: 's', executorId: 'opencode', cliSessionId: 'ses_1' }), /workspace/u)
  assert.equal(acp.opened.length, 0, '没有拉起进程')
  assert.equal(registry.hostToolsOf('s'), undefined)
  await registry.openForTakeover({ sessionId: 's', executorId: 'opencode', cliSessionId: 'ses_1', workspace: '/w' })
  assert.equal((acp.opened[0] as AdapterOpenInput).workspace, '/w')
})
