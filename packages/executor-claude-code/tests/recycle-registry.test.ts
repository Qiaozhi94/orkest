/**
 * F014-CODE-016（spec FR-014；静默失效 #19 / #45）——真实 Claude 会话 + 真实注册表：回收退出带 `cause: 'recycled'`。
 *
 * 标记靠「回收动词返回之前 `exited` 已穿过事件泵到达事件中心」成立；替身动词会多等一拍，遮住这件事，所以这里用真实适配器（只有进程是假的）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { fakePersistence, makeRegistry } from '../../executor-shared/tests/support/registry-harness.ts'
import { assistantBlocks, resultFrame, systemInit } from './support/frames.ts'
import { makeAdapter, makeRunner } from './support/harness.ts'

const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 5) })

test('回收：订阅者看到的 exited 带 cause recycled，结论 recycled，会话不释放', async () => {
  const runner = makeRunner()
  const { registry, unregisters } = makeRegistry(makeAdapter(runner) as never, fakePersistence())
  await registry.start({ executorId: 'claude-code', workspace: '/tmp/ws', prompt: '跑一轮', sessionId: 's1' })
  const proc = runner.process
  proc.pushFrame(systemInit())
  proc.pushFrame(assistantBlocks())
  proc.pushFrame(resultFrame())
  await tick()

  const seen: ExecutorEvent[] = []
  void (async () => { for await (const e of registry.events('s1')) seen.push(e) })()
  await tick()

  assert.equal(await registry.recycleSession('s1'), 'recycled')
  await tick()
  const exited = seen.filter(e => e.kind === 'status' && e.state === 'exited') as { cause?: string }[]
  assert.equal(exited.length, 1)
  assert.equal(exited[0]?.cause, 'recycled')
  assert.equal(seen.some(e => e.kind === 'error'), false, '回收不是失败')
  assert.equal(unregisters(), 0, '#19')
  assert.equal(await registry.sessionAlive('s1'), false)
})
