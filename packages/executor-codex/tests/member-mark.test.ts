/**
 * F014 T014（design §5「pid 与内存读数」标记注入通道）——成员标记进 codex app-server 的进程环境；新起与续接都带。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createCodexAdapter } from '../src/index.ts'
import { FakeRunner } from './support.ts'

test('新起与续接：成员标记进 app-server 进程 env', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const a = await adapter.open({ executionId: 'e1', workspace: '/tmp/ws', prompt: '第一轮', env: { ORKEST_MEMBER_MARK: 'm1' } })
  const b = await adapter.open({ executionId: 'e2', workspace: '/tmp/ws', prompt: '', resumeSessionId: a.sessionRef.sessionId, env: { ORKEST_MEMBER_MARK: 'm2' } })
  const marks = runner.spawnSpecs.filter(s => s.argv.includes('app-server')).map(s => s.env?.['ORKEST_MEMBER_MARK'])
  assert.deepEqual(marks.slice(-2), ['m1', 'm2'])
  await a.dispose()
  await b.dispose()
})
