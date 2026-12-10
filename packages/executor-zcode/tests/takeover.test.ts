/**
 * F008 FR-007 / AC-003 —— 接管与纵深兜底（适配器侧；共享层能力闸与 Core 换会话见 T024）：
 * - 能力位 `resume` 声明 false（共享层据此拒绝接管、Core 换会话）；
 * - 续派收到 `-32031`（`ZCODE_RUNTIME_MODEL_UNAVAILABLE`，固件 gate-q5-resume-plain.log）：以 `protocol` 结算本轮、原因引 Q-006，
 *   并结束进程（#19 不释放会话；下一次续派由共享层能力闸在复活之前拒绝、Core 换会话）；
 * - 进程已退出后再续派：结构化 `process_exit`，不在本会话里重试。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { DECLARED } from '../src/capabilities.ts'
import { evidenceWire } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'

/** 固件里 `session/send` 的真实错误应答。 */
function runtimeModelError() {
  const reply = evidenceWire('gate-q5-resume-plain.log').find(w => w.direction === 'in' && w.message.error?.code === -32031)
  assert.ok(reply?.message.error !== undefined, '固件里应有 -32031')
  return reply.message.error
}

test('能力位 resume 声明 false（跨进程续派不成立，Q-006 裁决 (a)）', () => {
  assert.equal(DECLARED.resume, false)
})

test('续派收到 -32031（ZCODE_RUNTIME_MODEL_UNAVAILABLE）：protocol 失败、原因引 Q-006，并结束进程', async () => {
  const error = runtimeModelError()
  const h = harness()
  const { proc, session, seen } = await openReady(h)
  proc.handlers.set('session/send', () => ({ error }))
  await session.continue('接着做')
  await seen.waitFor(events => events.some(e => e.kind === 'error'))
  const failure = seen.events.find(e => e.kind === 'error')
  assert.ok(failure?.kind === 'error')
  assert.equal(failure.code, 'protocol')
  assert.match(failure.message, /无法在新进程里继续.*Q-006/u)
  await seen.waitFor(() => proc.exited)
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'exited'))
  assert.deepEqual(seen.kinds().slice(-3), ['error', 'status:idle', 'status:exited'])
  await assert.rejects(session.continue('再来'), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'process_exit')
})

test('-32031 但不是运行时模型不可用（要 provider 请求头）：protocol 失败、写明不支持该 provider 形态，不结束进程', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h)
  proc.handlers.set('session/send', () => ({ error: { code: -32031, message: 'provider headers required', data: { code: 'OTHER' } } }))
  await session.continue('x')
  await seen.waitFor(events => events.some(e => e.kind === 'error'))
  const failure = seen.events.find(e => e.kind === 'error')
  assert.ok(failure?.kind === 'error')
  assert.match(failure.message, /provider 请求头/u)
  assert.equal(proc.exited, false)
  await session.dispose()
})
