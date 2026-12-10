/**
 * F014 T011（spec FR-014；design §5「空闲回收」第四条）——Codex 会话的回收动词复用 `dispose`：不报失败、事件流以 `exited` 收尾。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createCodexAdapter } from '../src/index.ts'
import { EventCollector, FakeRunner } from './support.ts'

test('recycle：结束进程，只发 status exited、不发 error；返回时 exited 已发出', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-recycle', workspace: '/tmp/ws', prompt: '第一轮' })
  const collector = new EventCollector(session)
  assert.equal(typeof session.recycle, 'function')
  await session.recycle!()
  assert.ok(collector.events.some(e => e.kind === 'status' && e.state === 'exited'))
  assert.equal(collector.events.some(e => e.kind === 'error'), false, '回收不是失败')
  assert.equal(runner.last.terminated, true)
})
