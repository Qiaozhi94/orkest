/**
 * F014 T011（spec FR-014 / NFR-006；design §5「空闲回收」第四条）——Claude 会话的回收动词。
 *
 * 锁：`recycle()` 结束进程但**不报失败**——事件流只有 `status: exited`，没有 `error(process_exit)`（以前非自身发起的退出都会被记成
 * 进程失败）；等 `exited` 发出后才返回；经 runner 的终止原语结束进程（#1）；进程已退出时幂等。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { startSession } from './support/harness.ts'

test('recycle：只发 status exited，不发 process_exit 失败；返回时 exited 已发出', async () => {
  const h = await startSession({ prompt: 'x' })
  assert.equal(typeof h.session.recycle, 'function')
  await h.session.recycle!()
  assert.equal(h.process.exited, true, '进程经终止原语结束')
  assert.ok(h.events.some(e => e.kind === 'status' && e.state === 'exited'), '返回时 exited 已发出')
  assert.equal(h.events.some(e => e.kind === 'error'), false, '回收不是失败')
})

test('recycle：进程已退出时幂等，不再发第二个 exited', async () => {
  const h = await startSession({ prompt: 'x' })
  await h.session.recycle!()
  const exits = h.events.filter(e => e.kind === 'status' && e.state === 'exited').length
  await h.session.recycle!()
  assert.equal(h.events.filter(e => e.kind === 'status' && e.state === 'exited').length, exits)
})

test('对照：非回收的意外退出仍报 process_exit', async () => {
  const h = await startSession({ prompt: 'x' })
  h.process.simulateExit(1)
  await h.waitKind('error')
  assert.ok(h.events.some(e => e.kind === 'error' && e.code === 'process_exit'))
})
