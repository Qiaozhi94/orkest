/**
 * F014 T010（spec FR-014 / NFR-003；design §5「空闲回收」第三条；静默失效 #19 / #27）——按会话的串行闸。
 *
 * 锁：
 * - `SessionGate`：同一会话串行、不同会话并行；一个持有者抛错不卡住后来者；
 * - 闸只在外层入口获取（`continue` / `takeover` / 回收用的 `exclusive`），闸内的复活原语不再取闸——不存在嵌套获取；
 * - `continue` 进闸后遇到进程已退出（回收或崩溃），在闸内原地复活、带本次请求的审批档（#27），再续派；不换会话、不起两个进程；
 * - 回收与续派竞态：回收持闸期间到达的续派等闸、闸放开后复活续派，不丢、不报错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SessionGate } from '../src/session-gate.ts'
import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const START = { executorId: 'codex', workspace: '/tmp/ws', prompt: '跑一轮' }
const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })

function revivingAdapter() {
  const sessions = [fakeSession(), fakeSession(), fakeSession()]
  const base = fakeAdapter({ session: sessions[0] })
  const opened: { resumeSessionId?: string; approvalTier?: string }[] = []
  const adapter = {
    ...base,
    async open(input: { resumeSessionId?: string; approvalTier?: string }) {
      opened.push(input)
      const next = sessions[opened.length - 1]
      if (next === undefined) throw new Error('open 次数超出用例预期')
      return next
    },
  }
  return { adapter: adapter as unknown as typeof base, sessions, opened }
}

test('SessionGate：同一会话串行、不同会话并行；持有者抛错不卡住后来者', async () => {
  const gate = new SessionGate()
  const order: string[] = []
  let releaseA!: () => void
  const held = new Promise<void>(resolve => { releaseA = resolve })
  const a = gate.run('s1', async () => { order.push('a:in'); await held; order.push('a:out') })
  const b = gate.run('s1', async () => { order.push('b') })
  const other = gate.run('s2', async () => { order.push('other') })
  await other
  assert.deepEqual(order, ['a:in', 'other'], '同会话的 b 在等，不同会话的不等')
  releaseA()
  await Promise.all([a, b])
  assert.deepEqual(order, ['a:in', 'other', 'a:out', 'b'])
  await assert.rejects(gate.run('s1', async () => { throw new Error('boom') }), /boom/)
  assert.equal(await gate.run('s1', async () => 'after'), 'after', '抛错之后闸照常可用')
})

test('continue 遇到进程已退出 → 闸内原地复活（带本次审批档、按 cliSessionId 续接）再续派，不需要先 takeover', async () => {
  const { adapter, sessions, opened } = revivingAdapter()
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()

  await registry.continue({ sessionId: 's1', prompt: '接着做', approvalTier: 'strict' })
  assert.equal(opened.length, 2)
  assert.equal(opened[1]?.resumeSessionId, 'cli-1', '续接原 CLI 会话')
  assert.equal(opened[1]?.approvalTier, 'strict', '复活带本次请求的审批档（#27：不得按旧记录或缺省档拉起）')
  assert.deepEqual(sessions[1]!.prompts, ['接着做'])
})

test('回收持闸期间到达的续派：等闸；回收结束进程后续派复活续接——不丢、不报错、只多起一个进程', async () => {
  const { adapter, sessions, opened } = revivingAdapter()
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'idle', at: 1, elapsedMs: 0 } as never)
  await tick()

  let finishRecycle!: () => void
  const recycling = registry.exclusive('s1', async () => {
    await new Promise<void>(resolve => { finishRecycle = resolve })
    sessions[0]!.emit({ kind: 'status', state: 'exited', at: 2, elapsedMs: 0 } as never)
    await tick()
  })
  const continued = registry.continue({ sessionId: 's1', prompt: '回收中到达的派工' })
  await tick()
  assert.deepEqual(sessions[0]!.prompts, [], '回收持闸时续派不得落到正在退出的进程上')
  finishRecycle()
  await Promise.all([recycling, continued])
  assert.equal(opened.length, 2, '只多起一个进程')
  assert.deepEqual(sessions[1]!.prompts, ['回收中到达的派工'])
})

test('takeover 与 continue 并发：同一把闸，复活只发生一次', async () => {
  const { adapter, sessions, opened } = revivingAdapter()
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  await Promise.all([registry.takeover('s1'), registry.continue({ sessionId: 's1', prompt: 'x' })])
  assert.equal(opened.length, 2)
  assert.deepEqual(sessions[1]!.prompts, ['x'])
})
