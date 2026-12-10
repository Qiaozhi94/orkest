/**
 * T018 / FR-008 / US-004 / AC-007 —— 三类 `item/…/requestApproval` 的转交与应答。
 *
 * 三类请求的**应答形状不同**（这是本任务的核心）：
 * - `item/commandExecution/requestApproval` → `{ decision }`
 * - `item/fileChange/requestApproval`      → `{ decision }`
 * - `item/permissions/requestApproval`     → `{ permissions, scope }`
 *
 * 形状取自 codex-cli 0.154.0 的 `generate-json-schema`
 * （`CommandExecutionRequestApprovalResponse` / `FileChangeRequestApprovalResponse` /
 * `PermissionsRequestApprovalResponse`），不是照抄 spike。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { approvalKindFor } from '../src/mapping.ts'
import { createCodexAdapter } from '../src/index.ts'
import { asRecord, EventCollector, FakeRunner, waitUntil } from './support.ts'

const THREAD = 'th-1'
const TURN = 'turn-1'

/** 起会话并把首轮推到 running。 */
async function openSession(): Promise<{
  runner: FakeRunner
  session: Awaited<ReturnType<ReturnType<typeof createCodexAdapter>['open']>>
  collector: EventCollector
}> {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-approval', workspace: '/tmp/ws', prompt: '写一个文件' })
  const collector = new EventCollector(session)
  const server = runner.last
  server.notify('turn/started', { threadId: THREAD, turn: { id: TURN, status: 'inProgress', items: [] } })
  await collector.waitForState('running')
  return { runner, session, collector }
}

test('T018：三类 requestApproval 的 approvalKind 映射', () => {
  assert.equal(approvalKindFor('item/commandExecution/requestApproval'), 'command_execution')
  assert.equal(approvalKindFor('item/fileChange/requestApproval'), 'file_write')
  assert.equal(approvalKindFor('item/permissions/requestApproval'), 'other')
  assert.equal(approvalKindFor('execCommandApproval'), 'command_execution')
  assert.equal(approvalKindFor('applyPatchApproval'), 'file_write')
  assert.equal(approvalKindFor('从未见过的方法'), 'other')
})

test('T018 / AC-007：命令审批 → approval_request(command_execution) + status awaiting_approval，应答回 { decision }', async () => {
  const { runner, session, collector } = await openSession()
  const server = runner.last

  server.serverRequest(7, 'item/commandExecution/requestApproval', {
    threadId: THREAD,
    turnId: TURN,
    itemId: 'exec-1',
    startedAtMs: Date.now(),
    command: 'printf orkest > /tmp/outside/probe.txt',
    cwd: '/tmp/ws',
    availableDecisions: ['accept', 'acceptForSession', 'cancel'],
  })

  const event = await collector.waitFor(item => item.kind === 'approval_request', 2000, 'approval_request')
  assert.ok(event.kind === 'approval_request')
  assert.equal(event.requestId, '7', 'requestId 必须是 JSON-RPC 的 id（应答要按它路由）')
  assert.equal(event.approvalKind, 'command_execution')
  assert.match(JSON.stringify(event.detail), /printf orkest/u, '审批详情必须带原始请求（可回查）')
  await collector.waitForState('awaiting_approval')

  await session.approve({ requestId: '7', decision: 'allow' })
  await waitUntil(() => server.responses.length > 0, 2000, '审批应答帧')
  assert.deepEqual(server.responses[0], { jsonrpc: '2.0', id: 7, result: { decision: 'accept' } })

  // 应答之后阻塞解除：同一请求不得还能再应答一次。
  await assert.rejects(
    () => session.approve({ requestId: '7', decision: 'deny' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'not_deliverable')
      return true
    },
  )

  await session.dispose()
})

test('T018 / AC-007：命令审批 deny → { decision: "decline" }（scope=session 时 acceptForSession）', async () => {
  const { runner, session, collector } = await openSession()
  const server = runner.last

  server.serverRequest(11, 'item/commandExecution/requestApproval', { threadId: THREAD, turnId: TURN, itemId: 'exec-2', command: 'rm -rf /tmp/x' })
  await collector.waitFor(item => item.kind === 'approval_request')
  await session.approve({ requestId: '11', decision: 'deny', reason: '不许删' })
  await waitUntil(() => server.responses.length > 0)
  assert.deepEqual(server.responses[0], { jsonrpc: '2.0', id: 11, result: { decision: 'decline' } })

  server.serverRequest(12, 'item/commandExecution/requestApproval', { threadId: THREAD, turnId: TURN, itemId: 'exec-3', command: 'ls' })
  await collector.waitFor(item => item.kind === 'approval_request' && item.requestId === '12', 2000, '第二个审批请求')
  await session.approve({ requestId: '12', decision: 'allow', scope: 'session' })
  await waitUntil(() => server.responses.some(frame => frame.id === 12))
  assert.deepEqual(server.responses.find(frame => frame.id === 12), {
    jsonrpc: '2.0',
    id: 12,
    result: { decision: 'acceptForSession' },
  })

  await session.dispose()
})

test('T018 / AC-007：文件改动审批 → approval_request(file_write)，应答回 { decision }', async () => {
  const { runner, session, collector } = await openSession()
  const server = runner.last

  server.serverRequest(21, 'item/fileChange/requestApproval', {
    threadId: THREAD,
    turnId: TURN,
    itemId: 'patch-1',
    reason: '需要写工作区外的文件',
    grantRoot: '/tmp/outside',
  })
  const event = await collector.waitFor(item => item.kind === 'approval_request', 2000, 'approval_request')
  assert.ok(event.kind === 'approval_request')
  assert.equal(event.approvalKind, 'file_write')

  await session.approve({ requestId: '21', decision: 'allow' })
  await waitUntil(() => server.responses.length > 0)
  assert.deepEqual(server.responses[0], { jsonrpc: '2.0', id: 21, result: { decision: 'accept' } })

  await session.dispose()
})

test('T018 / AC-007：权限审批 → approval_request(other)，应答回 { permissions, scope }（形状不同）', async () => {
  const { runner, session, collector } = await openSession()
  const server = runner.last
  const requested = { fileSystem: { read: ['/tmp/outside'] }, network: { enabled: true } }

  server.serverRequest(31, 'item/permissions/requestApproval', {
    threadId: THREAD,
    turnId: TURN,
    itemId: 'perm-1',
    cwd: '/tmp/ws',
    reason: '需要读取工作区外目录',
    permissions: requested,
  })
  const event = await collector.waitFor(item => item.kind === 'approval_request', 2000, 'approval_request')
  assert.ok(event.kind === 'approval_request')
  assert.equal(event.approvalKind, 'other')

  await session.approve({ requestId: '31', decision: 'allow', scope: 'session' })
  await waitUntil(() => server.responses.length > 0)
  const allowed = asRecord(server.responses[0])
  assert.deepEqual(allowed.result, { permissions: requested, scope: 'session' }, '权限审批的应答形状是 { permissions, scope }，不是 { decision }')

  // deny：不授予任何权限（permissions 为空对象），scope 回落 turn。
  server.serverRequest(32, 'item/permissions/requestApproval', { threadId: THREAD, turnId: TURN, itemId: 'perm-2', permissions: requested })
  await collector.waitFor(item => item.kind === 'approval_request' && item.requestId === '32', 2000, '第二个权限审批')
  await session.approve({ requestId: '32', decision: 'deny' })
  await waitUntil(() => server.responses.some(frame => frame.id === 32))
  assert.deepEqual(server.responses.find(frame => frame.id === 32)?.result, { permissions: {}, scope: 'turn' })

  await session.dispose()
})

test('T018：未知 requestId 以 not_deliverable 结构化拒绝', async () => {
  const { session } = await openSession()

  await assert.rejects(
    () => session.approve({ requestId: '不存在', decision: 'allow' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'not_deliverable')
      return true
    },
  )

  await session.dispose()
})

test('T018：适配器声明 approvals=true，而 approvals_active 由本机探测给出且必有原因', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const probe = await adapter.probe()

  assert.equal(adapter.descriptor.capabilities.approvals, true, '协议支持三类 requestApproval')
  assert.equal(probe.capabilities.approvals, true)
  assert.equal(typeof probe.capabilities.approvals_active, 'boolean', 'approvals_active 是探测专属位，必须由探测给出')
  assert.ok((probe.reasons.approvals_active ?? '').length > 0, 'approvals_active 必须带可读原因')
})

/**
 * F002-CODE-011（检视 Round 1）：`item/tool/requestUserInput` 是**会阻塞 CLI 的服务端请求**，
 * 而 v0.1 的服务契约里没有「回答提问」的入口（`ApprovalResponse` 只有 allow/deny）。
 * 原来它只被转成事件、请求本身一直挂着——轮次卡死，且没有任何一方能结算它。
 *
 * v0.1 的正确行为：照常转交事件（用户看得见 agent 问了什么），同时**立即显式拒绝**
 * 这个原生请求，让 CLI 继续跑；真正的「作答」入口随契约扩展在后续 Feature 落地。
 */
test('T018 / F002-CODE-011：提问请求立即显式应答，不留一个无人能结算的挂起请求', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-input', workspace: '/tmp/ws', prompt: '问我一个问题' })
  const collector = new EventCollector(session)
  const server = runner.last

  server.serverRequest(9001, 'item/tool/requestUserInput', {
    questions: [{ id: 'q1', header: '选择', question: '用哪个分支？', options: [{ id: 'main', label: 'main' }] }],
  })

  const asked = await collector.waitFor(event => event.kind === 'input_request', 2000, 'input_request 事件')
  assert.equal(asked.kind === 'input_request' ? asked.prompt.includes('用哪个分支？') : false, true, '问句必须转交给用户')

  await waitUntil(() => server.responses.some(frame => frame.id === 9001), 2000, '对提问请求的应答')
  const answered = server.responses.find(frame => frame.id === 9001)
  assert.ok(answered !== undefined, 'CLI 的提问请求必须被应答，否则轮次一直挂着')
  assert.equal(answered.error, undefined, `应答必须是正常 result，实收 ${JSON.stringify(answered)}`)

  await session.dispose()
})

/**
 * F002-CODE-016（检视 Round 2）：既然提问在收到那一刻就被自动应答了，转交出去的事件
 * 必须**自报已结算**——否则消费方会把它渲染成「等你回答」的待办，用户点了才发现
 * 什么都做不了。
 */
test('T018 / F002-CODE-016：自动结算的提问事件必须标明 answerable=false', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-input-flag', workspace: '/tmp/ws', prompt: '问我' })
  const collector = new EventCollector(session)
  const server = runner.last

  server.serverRequest(9101, 'item/tool/requestUserInput', {
    questions: [{ id: 'q1', question: '用哪个分支？' }],
  })

  const asked = await collector.waitFor(event => event.kind === 'input_request', 2000, 'input_request 事件')
  assert.equal(
    asked.kind === 'input_request' ? asked.answerable : undefined,
    false,
    'v0.1 没有作答入口：事件必须自报「已结算、不可应答」',
  )

  await session.dispose()
})

test('F018-CODE-004：两条审批并行待答——答掉一条仍是 awaiting_approval，不报 running；全部答完才回到 running', async () => {
  const { runner, session, collector } = await openSession()
  const server = runner.last
  for (const [id, item] of [[31, 'exec-a'], [32, 'exec-b']] as const) {
    server.serverRequest(id, 'item/commandExecution/requestApproval', { threadId: THREAD, turnId: TURN, itemId: item, startedAtMs: Date.now(), command: 'true', cwd: '/tmp/ws' })
  }
  await collector.waitFor(item => item.kind === 'approval_request' && item.requestId === '32', 2000, '第二条审批')
  const before = collector.states().length
  await session.approve({ requestId: '31', decision: 'allow' })
  await waitUntil(() => server.responses.length > 0)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(collector.states().slice(before), [], '32 仍在等：不得报 running')
  await session.approve({ requestId: '32', decision: 'deny' })
  await waitUntil(() => collector.states().length > before, 2000, '全部答完后的状态')
  assert.deepEqual(collector.states().slice(before), ['running'])
  await session.dispose()
})

test('F018-CODE-008：停在审批中的一轮被停止后，旧请求退出待答；同会话下一轮答完唯一的新请求即回到 running', async () => {
  const { runner, session, collector } = await openSession()
  const server = runner.last
  server.serverRequest(51, 'item/commandExecution/requestApproval', { threadId: THREAD, turnId: TURN, itemId: 'old', startedAtMs: Date.now(), command: 'true', cwd: '/tmp/ws' })
  await collector.waitFor(item => item.kind === 'approval_request' && item.requestId === '51', 2000, '旧轮审批')
  server.notify('turn/completed', { threadId: THREAD, turn: { id: TURN, status: 'interrupted', items: [] } })
  await collector.waitForState('stopped')
  await session.continue('第二轮')
  const second = server.activeTurnId as string
  server.notify('turn/started', { threadId: THREAD, turn: { id: second, status: 'inProgress', items: [] } })
  server.serverRequest(52, 'item/commandExecution/requestApproval', { threadId: THREAD, turnId: second, itemId: 'new', startedAtMs: Date.now(), command: 'true', cwd: '/tmp/ws' })
  await collector.waitFor(item => item.kind === 'approval_request' && item.requestId === '52', 2000, '新轮审批')
  const before = collector.states().length
  await session.approve({ requestId: '52', decision: 'allow' })
  await waitUntil(() => collector.states().length > before, 2000, '答完新请求后的状态')
  assert.deepEqual(collector.states().slice(before), ['running'])
  await assert.rejects(() => session.approve({ requestId: '51', decision: 'allow' }), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'not_deliverable', '旧轮请求已随轮次结束退出待答')
  await session.dispose()
})
