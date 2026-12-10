/**
 * 检视 Round 1 的编排层 finding：并发幂等（002）、续派字段（004）、审批路由（005）、
 * 生命周期回滚（006）。
 *
 * 共同点是**调用顺序**——现有用例都是串行、单会话、"先订阅再手工发事件"，
 * 这些缺陷只在真实调用顺序（并发、多会话、中途失败）下才暴露。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError, stampEvent } from '@qiaozhi/orkest-contracts'

import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

test('F002-CODE-002：并发同一 idempotencyKey 只起一个进程，并返回同一个回执', async () => {
  let release = (): void => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  const adapter = fakeAdapter({ openGate: gate })
  const { registry } = makeRegistry(adapter)

  const request = { executorId: 'codex', workspace: '/tmp/ws', prompt: '跑一轮', idempotencyKey: 'k-1' }
  const both = Promise.all([registry.start(request), registry.start(request)])
  release()
  const [first, second] = await both

  assert.equal(adapter.opened.length, 1, `同一幂等键并发只允许 open 一次，实收 ${String(adapter.opened.length)}`)
  assert.deepEqual(first, second, '两次调用必须拿到同一个受理回执')
})

test('F002-CODE-002：同一幂等键配不同入参时结构化拒绝（不静默复用回执）', async () => {
  const { registry } = makeRegistry()
  await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'A', idempotencyKey: 'k-2' })
  await assert.rejects(
    () => registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'B', idempotencyKey: 'k-2' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError, `必须是结构化错误，实收 ${String(error)}`)
      assert.match(error.message, /幂等键|idempotency/u)
      return true
    },
  )
})

test('F002-CODE-004：continue 不得静默吞掉 model / effort（能力不支持就明说）', async () => {
  const { registry } = makeRegistry()
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })
  await assert.rejects(
    () => registry.continue({ sessionId: accepted.sessionId, prompt: '第二轮', model: 'gpt-5.6-terra' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError, `必须是结构化错误，实收 ${String(error)}`)
      assert.equal(error.code, 'unsupported')
      assert.match(error.message, /按轮|model|模型/u, '拒绝理由必须说清是哪一项不支持')
      return true
    },
  )
})

test('F002-CODE-004：continue 的幂等键与 start 同规格（并发同键只起一轮）', async () => {
  const session = fakeSession()
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })

  const request = { sessionId: accepted.sessionId, prompt: '第二轮', idempotencyKey: 'c-1' }
  const [a, b] = await Promise.all([registry.continue(request), registry.continue(request)])
  assert.deepEqual(a, b, '同一幂等键的续派必须合并成一个回执')
  assert.equal(
    session.prompts.filter(prompt => prompt === '第二轮').length,
    1,
    '同一幂等键并发续派只允许投递一次',
  )
})

test('F002-CODE-005：两个会话报出同一个原生 requestId 时，审批不得应答到错误会话', async () => {
  const first = fakeSession('codex')
  const second = fakeSession('codex')
  const { registry } = makeRegistry(fakeAdapter({ session: first }))
  const a = await registry.start({ executorId: 'codex', workspace: '/tmp/a', prompt: 'A' })
  // 第二个会话：同一个适配器、独立进程，codex 的 requestId 是每进程自增的，必然撞号
  const b = await registry.start({ executorId: 'codex', workspace: '/tmp/b', prompt: 'B', sessionId: 'session-b' })
  registry.adopt('session-b', { id: 'session-b', append: () => undefined }, second)
  void b

  const approval = stampEvent({ kind: 'approval_request', requestId: '1', approvalKind: 'command_execution', detail: null }, 1, 1)
  registry.handleEvent(a.sessionId, approval)
  registry.handleEvent('session-b', approval)

  // 后登记的请求不得顶掉先登记的：两个会话各自应答，各自收到自己的那条
  await registry.approve({ requestId: '1', sessionId: a.sessionId, decision: 'deny' })
  await registry.approve({ requestId: '1', sessionId: 'session-b', decision: 'allow' })

  assert.deepEqual(first.approvals, [{ requestId: '1', decision: 'deny' }], '会话 A 的应答必须落在 A')
  assert.deepEqual(second.approvals, [{ requestId: '1', decision: 'allow' }], '会话 B 的应答必须落在 B')
})

test('F002-CODE-006：start 在 open 失败时回滚持久化句柄（不留悬挂的写句柄）', async () => {
  const persistence = fakePersistence()
  const adapter = fakeAdapter({ openThrows: new ExecutorServiceError({ code: 'process_exit', message: 'CLI 起不来' }) })
  const { registry } = makeRegistry(adapter, persistence)

  await assert.rejects(() => registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' }))
  assert.equal(persistence.creates.length, 1, '前置阶段确实建了句柄')
  assert.equal(persistence.closes, 1, 'open 失败后必须把已建的句柄关掉（否则会话写所有权一直被占）')
})

test('F002-CODE-006：release 注销 agent（dsh 的注销函数必须被调用）', async () => {
  const persistence = fakePersistence()
  const { registry, unregisters } = makeRegistry(fakeAdapter(), persistence)
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })

  await registry.release(accepted.sessionId)
  assert.equal(unregisters(), 1, 'release 必须调用 agents.register 返回的注销函数')
  assert.equal(persistence.flushes, 1)
  assert.equal(persistence.closes, 1)
})

/**
 * F002-CODE-003（检视 Round 1）：控制面原来是 fire-and-forget——`steer` / `stop` 把投递
 * `void` 掉，适配器随后的拒绝只进日志，服务调用方拿到的是「成功」。用户看到「已发送」，
 * 消息其实从没到过 CLI，这与 spec §5「不缓存待投递消息、要么投递要么立即拒绝」正相反。
 */
test('F002-CODE-003：steer 的异步拒绝必须传回调用方（不得先报成功）', async () => {
  const session = fakeSession('codex', {
    steerRejects: new ExecutorServiceError({ code: 'not_deliverable', message: 'CLI 说这一轮不可引导' }),
  })
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })

  await assert.rejects(
    () => registry.steer({ sessionId: accepted.sessionId, message: '补一句' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError, `必须是结构化错误，实收 ${String(error)}`)
      assert.equal(error.code, 'not_deliverable')
      assert.match(error.message, /不可引导/u, '必须保留适配器给的原因')
      return true
    },
  )
  assert.deepEqual(session.steers, [], '被拒绝的消息不得被记成已投递')
})

test('F002-CODE-003：stop 的异步拒绝必须传回调用方', async () => {
  const session = fakeSession('codex', {
    stopRejects: new ExecutorServiceError({ code: 'not_deliverable', message: '没有可停的轮次' }),
  })
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })

  await assert.rejects(
    () => registry.stop({ sessionId: accepted.sessionId }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'not_deliverable')
      return true
    },
  )
})

test('F002-CODE-003：投递成功时 steer / stop 正常返回（成功路径不受影响）', async () => {
  const session = fakeSession()
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })

  await registry.steer({ sessionId: accepted.sessionId, message: '补一句' })
  assert.deepEqual(session.steers, ['补一句'])
  await registry.stop({ sessionId: accepted.sessionId })
})

/**
 * F002-CODE-015（检视 Round 2，来源 fix-regression）：`continue()` 把投递 `void` 掉，
 * 适配器随后拒绝时——服务面早已返回 accepted，公开事件流里也没有任何终态。调用方拿着
 * 一个「已受理」的 executionId 等一个永远不会来的结果。
 *
 * 这是 003 修了 steer/stop 却漏掉 continue 的同族问题（`partial-symmetric-fix`）。
 */
test('F002-CODE-015：续派被适配器拒绝时，服务面必须拒绝而不是回 accepted', async () => {
  const session = fakeSession('codex', {
    continueRejects: new ExecutorServiceError({ code: 'session_busy', message: 'codex 已有在飞轮次' }),
  })
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })

  await assert.rejects(
    () => registry.continue({ sessionId: accepted.sessionId, prompt: '第二轮' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError, `必须是结构化错误，实收 ${String(error)}`)
      assert.equal(error.code, 'session_busy', '必须保留适配器给的分类')
      return true
    },
  )
})

test('F002-CODE-015：续派被拒绝时，公开事件流里必须出现 error 终态', async () => {
  const session = fakeSession('codex', {
    continueRejects: new ExecutorServiceError({ code: 'session_busy', message: 'codex 已有在飞轮次' }),
  })
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })

  const seen: string[] = []
  const iterator = registry.events(accepted.sessionId)[Symbol.asyncIterator]()
  const pump = (async () => {
    for (;;) {
      const next = await iterator.next()
      if (next.done === true) return
      seen.push(next.value.kind)
      if (next.value.kind === 'error') return
    }
  })()

  await registry.continue({ sessionId: accepted.sessionId, prompt: '第二轮' }).catch(() => undefined)
  await Promise.race([pump, new Promise<void>(resolve => { setTimeout(resolve, 200) })])
  await iterator.return?.()

  assert.ok(seen.includes('error'), `事件流必须给出 error 终态，实收：${seen.join(',') || '（空）'}`)
})

test('F002-CODE-015：续派幂等键在被拒绝后不得留下「已受理」记录（可重试）', async () => {
  const session = fakeSession('codex', {
    continueRejects: new ExecutorServiceError({ code: 'session_busy', message: 'codex 已有在飞轮次' }),
  })
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })
  const request = { sessionId: accepted.sessionId, prompt: '第二轮', idempotencyKey: 'c-retry' }

  await assert.rejects(() => registry.continue(request))
  // 失败的操作不得被幂等表记成「已受理」，否则同一个 key 永远拿不到真正的结果
  await assert.rejects(() => registry.continue(request), /已有在飞轮次/u)
})

/**
 * F002-CODE-016（检视 Round 2，来源 fix-regression）：011 让 codex 收到提问后**立即
 * 自动应答**，但事件照旧被广播并登记进待应答表。于是对外看是一条「等你决定」的请求，
 * 实际上已经结算过——消费方渲染成待办卡片，应答时又只能拿到「没有待应答的请求」。
 */
test('F002-CODE-016：已被适配器自动结算的提问不得登记成可应答请求', async () => {
  const { registry } = makeRegistry()
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })

  registry.handleEvent(accepted.sessionId, stampEvent({
    kind: 'input_request',
    requestId: 'q-1',
    prompt: '用哪个分支？',
    answerable: false,
  }, 1, 1))

  await assert.rejects(
    () => registry.approve({ requestId: 'q-1', sessionId: accepted.sessionId, decision: 'allow' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'not_deliverable')
      return true
    },
    '已结算的提问不得表现得可应答',
  )
})

test('F002-CODE-016：仍可应答的提问照常登记（能结算的才进待应答表）', async () => {
  const session = fakeSession()
  const { registry } = makeRegistry(fakeAdapter({ session }))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })

  registry.handleEvent(accepted.sessionId, stampEvent({
    kind: 'input_request',
    requestId: 'q-2',
    prompt: '用哪个分支？',
  }, 1, 1))

  await registry.approve({ requestId: 'q-2', sessionId: accepted.sessionId, decision: 'allow' })
  assert.deepEqual(session.approvals, [{ requestId: 'q-2', decision: 'allow' }])
})

test('F007 FR-011 / IR-003：list() 按适配器是否实现 openSealed 带出 sealed（协调载体只列可封闭的组合）', async () => {
  const plain = fakeAdapter({ descriptor: { id: 'opencode', ownerPackage: 'x', protocolFamily: 'acp', capabilities: {} as never } })
  const sealed = { ...fakeAdapter(), openSealed: async () => fakeSession() }
  const { registry } = makeRegistry(sealed)
  registry.register(plain)
  const listings = await registry.list()
  const byId = Object.fromEntries(listings.map(l => [l.descriptor.id, l.sealed]))
  assert.deepEqual(byId, { codex: true, opencode: false })
})
