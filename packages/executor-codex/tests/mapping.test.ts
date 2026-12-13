/**
 * T016 / FR-002 / FR-004 / AC-001 —— codex app-server 的**帧构造**与**原生帧 → 统一事件**映射。
 *
 * 夹具用的是真实原生帧形状（codex-cli 0.154.0：`codex app-server generate-json-schema` 的
 * 方法 / 参数形状 + F001 入库 fixture `tests/acceptance/f001/fixtures/codex-approval-probe.jsonl`
 * 里观测到的字段），但**夹具是本文件与 `support.ts` 自己写的**，不从 spike 复制文件。
 *
 * 硬断言（少一条就等于没测）：
 * 1. 起会话的帧序是 `initialize` → `initialized` → `thread/start|resume` → `turn/start`；
 *    假 server 在 `initialized` 之前收到任何其它请求会记违规并回 `-32002`。
 * 2. `turn/start.input` 的文本项必须带 `text_elements`（ADR-0009 修订记录 4）。
 * 3. 十种 `ExecutorEvent.kind` **每一种都能出现**，且每个事件都过 `isExecutorEvent` 并带 `elapsedMs`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { EXECUTOR_EVENT_KINDS, isExecutorEvent } from '@qiaozhi/orkest-contracts'

import {
  initializedNotification,
  initializeRequest,
  threadResumeParams,
  threadStartParams,
  turnInterruptParams,
  turnStartParams,
  turnSteerParams,
  userInput,
} from '../src/frames.ts'
import { CodexEventMapper, apply, createCodexAdapter, inject, name } from '../src/index.ts'
import type { CodexAdapter, CodexPluginContext } from '../src/index.ts'
import { asRecord, EventCollector, FakeRunner, waitUntil } from './support.ts'

test('BUG-20261211003：同轮的独立 Codex 文本消息换段，同消息的增量连续拼接', () => {
  const mapper = new CodexEventMapper()
  const emit = (itemId: string, delta: string, turnId = 'turn-1') => mapper.notification('item/agentMessage/delta', { itemId, delta, turnId })
  const completed = (id: string, text: string) => mapper.notification('item/completed', { turnId: 'turn-1', item: { type: 'agentMessage', id, text } })
  assert.deepEqual(emit('step-1', '第 1 步。'), [{ kind: 'text', delta: '第 1 步。' }])
  assert.deepEqual(emit('step-1', '先改审批档。'), [{ kind: 'text', delta: '先改审批档。' }])
  assert.deepEqual(completed('step-1', '第 1 步。先改审批档。'), [])
  assert.deepEqual(emit('step-2', '第 2 步。'), [{ kind: 'text', delta: '\n\n第 2 步。' }])
  assert.deepEqual(completed('step-3', '第 3 步。'), [{ kind: 'text', delta: '\n\n第 3 步。' }])
  assert.deepEqual(emit('step-4', '\n\n第 4 步。'), [{ kind: 'text', delta: '\n\n第 4 步。' }])
  assert.deepEqual(emit('step-1', '下一轮。', 'turn-2'), [{ kind: 'text', delta: '下一轮。' }])
})

test('T016：帧构造——initialize / initialized、thread/start|resume、turn/start 文本项带 text_elements', () => {
  const initialize = initializeRequest(1)
  assert.equal(initialize.jsonrpc, '2.0')
  assert.equal(initialize.id, 1)
  assert.equal(initialize.method, 'initialize')
  const initParams = asRecord(initialize.params)
  assert.equal(asRecord(initParams.clientInfo).name, 'orkest-executor-codex')
  assert.equal(asRecord(initParams.capabilities).experimentalApi, true, 'ADR-0009 修订记录 4：initialize 必须带 capabilities.experimentalApi')

  assert.deepEqual(initializedNotification(), { jsonrpc: '2.0', method: 'initialized' })
  assert.deepEqual(userInput('PONG'), [{ type: 'text', text: 'PONG', text_elements: [] }])

  const start = threadStartParams({ cwd: '/tmp/ws', approvalTier: 'standard', sandbox: 'workspace-write' })
  assert.equal(start.cwd, '/tmp/ws')
  assert.equal(start.approvalPolicy, 'on-request')
  assert.equal(start.approvalsReviewer, 'user')
  assert.equal(start.sandbox, 'workspace-write')
  assert.equal(start.ephemeral, false, '执行器会话必须落盘（重启接管要用 thread/resume）')

  assert.equal(threadResumeParams({ threadId: 'th-9', cwd: '/tmp/ws' }).threadId, 'th-9')
  assert.equal(turnStartParams({ threadId: 'th-9', text: 'PONG', approvalTier: 'standard' }).threadId, 'th-9')
  assert.deepEqual(turnStartParams({ threadId: 'th-9', text: 'PONG', approvalTier: null }).input, [
    { type: 'text', text: 'PONG', text_elements: [] },
  ])
  const steer = turnSteerParams({ threadId: 'th-9', expectedTurnId: 'turn-1', text: 'again' })
  assert.equal(steer.expectedTurnId, 'turn-1')
  assert.deepEqual(steer.input, userInput('again'))
  assert.deepEqual(turnInterruptParams({ threadId: 'th-9', turnId: 'turn-1' }), {
    threadId: 'th-9',
    turnId: 'turn-1',
  })
})

test('T016 / AC-001：起会话的帧序与事件流（starting → ready），首轮已受理但未结束', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner, cliPath: '/opt/codex/bin/codex' })
  const session = await adapter.open({
    executionId: 'exec-1',
    workspace: '/tmp/orkest-ws',
    prompt: 'Reply with exactly: PONG.',
  })
  const collector = new EventCollector(session)
  const server = runner.last

  // BUG-20261006003：起会话前先 config/read 判信任覆盖（伪 app-server 未实现 → 读不出照样覆盖）。
  assert.deepEqual(server.methods(), ['initialize', 'initialized', 'config/read', 'thread/start', 'turn/start'])
  assert.deepEqual(server.violations, [], '握手顺序违规')
  assert.equal(server.spec.argv[0], '/opt/codex/bin/codex', '显式 cliPath 必须优先')
  assert.deepEqual(server.spec.argv.slice(1), ['app-server', '--listen', 'stdio://'])
  assert.equal(server.spec.cwd, '/tmp/orkest-ws')
  assert.deepEqual(server.lastFrame('turn/start')?.params?.input, [
    { type: 'text', text: 'Reply with exactly: PONG.', text_elements: [] },
  ])

  assert.equal(session.executorId, 'codex')
  assert.equal(session.sessionRef.executorId, 'codex')
  assert.equal(session.sessionRef.sessionId, 'th-1', 'sessionRef 必须来自 thread/start 的应答')

  await collector.waitForState('ready')
  const statuses = collector.events.flatMap(event => (event.kind === 'status' ? [event.state] : []))
  assert.deepEqual(statuses, ['starting', 'ready'])
  // 受理即返回：open() 已返回，但轮次还没结束（没有 turn_completed）。
  assert.equal(collector.events.some(event => event.kind === 'turn_completed'), false, 'open() 不得等到轮次结束')
  for (const event of collector.events) {
    assert.ok(isExecutorEvent(event), `事件必须满足统一契约：${JSON.stringify(event)}`)
    assert.ok(Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0, '每个事件都要带 elapsedMs')
  }

  await session.dispose()
  assert.equal(collector.events.some(event => event.kind === 'status' && event.state === 'exited'), true, '释放后事件流给出 exited')
})

test('T016：接管路径（prompt === \'\' + resumeSessionId）只续接会话、不起轮次', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({
    executionId: 'takeover-1',
    workspace: '/tmp/orkest-ws',
    prompt: '',
    resumeSessionId: 'th-resume',
  })
  const collector = new EventCollector(session)
  const server = runner.last

  await collector.waitForState('ready')
  assert.deepEqual(server.methods(), ['initialize', 'initialized', 'config/read', 'thread/resume'])
  assert.equal(server.lastFrame('thread/resume')?.params?.threadId, 'th-resume')
  assert.equal(session.sessionRef.sessionId, 'th-resume')
  assert.equal(collector.events.some(event => event.kind === 'turn_completed'), false)
  assert.deepEqual(collector.states(), ['starting', 'ready'], '只续接不得宣称 running')

  await session.dispose()
})

test('T016 / FR-004：十种 kind 全覆盖，且原生帧按真实形状映射', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({
    executionId: 'exec-kinds',
    workspace: '/tmp/orkest-ws',
    prompt: '跑一次审批探针',
  })
  const collector = new EventCollector(session)
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const turnId = server.activeTurnId
  assert.ok(turnId !== undefined, 'turn/start 的应答必须给出 turn id')

  // 1) 一轮的生命周期 + 文本 / 思考 / 工具调用与结果
  server.notify('item/agentMessage/delta', { threadId, turnId, itemId: 'msg-1', delta: 'PONG' })
  server.notify('item/reasoning/textDelta', { threadId, turnId, itemId: 'rs-1', delta: '先想一下', contentIndex: 0 })
  server.notify('item/started', {
    threadId,
    turnId,
    startedAtMs: Date.now(),
    item: { type: 'commandExecution', id: 'exec-1', command: "/usr/bin/zsh -c 'printf hi'", cwd: '/tmp/orkest-ws' },
  })
  server.notify('item/completed', {
    threadId,
    turnId,
    completedAtMs: Date.now(),
    item: { type: 'commandExecution', id: 'exec-1', status: 'completed', exitCode: 0, aggregatedOutput: 'hi' },
  })
  // 已经流过 delta 的 agentMessage 不得在 completed 时重复发全文
  server.notify('item/completed', {
    threadId,
    turnId,
    completedAtMs: Date.now(),
    item: { type: 'agentMessage', id: 'msg-1', text: 'PONG' },
  })
  // 2) 兜底与用量、错误
  server.notify('thread/status/changed', { threadId, status: { type: 'active', activeFlags: [] } })
  server.notify('thread/tokenUsage/updated', {
    threadId,
    turnId,
    tokenUsage: { last: { inputTokens: 19042, outputTokens: 55, totalTokens: 19097 } },
  })
  server.notify('error', {
    threadId,
    turnId,
    willRetry: false,
    error: { message: '额度已耗尽', codexErrorInfo: 'usageLimitExceeded' },
  })
  // 3) 审批阻塞与应答（服务端请求，客户端必须应答）
  server.serverRequest(7, 'item/commandExecution/requestApproval', {
    threadId,
    turnId,
    itemId: 'exec-2',
    startedAtMs: Date.now(),
    command: 'rm -f /tmp/outside.txt',
    cwd: '/tmp/orkest-ws',
    availableDecisions: ['accept', 'cancel'],
  })
  await collector.waitForState('awaiting_approval')
  await session.approve({ requestId: '7', decision: 'deny' })
  await waitUntil(() => server.responses.some(frame => frame.id === 7), 2000, '审批应答')
  // 4) agent 向用户提问（契约第十种 kind；codex 0.154.0 的 item/tool/requestUserInput）
  server.serverRequest(8, 'item/tool/requestUserInput', {
    threadId,
    turnId,
    itemId: 'q-1',
    isBlocking: true,
    questions: [
      {
        id: 'q1',
        header: '语言',
        question: '用哪种语言实现？',
        options: [{ id: 'ts', label: 'TypeScript' }],
      },
    ],
  })
  await collector.waitFor(event => event.kind === 'input_request', 2000, 'input_request')
  // 5) 轮次终态
  server.notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
  await collector.waitForState('idle')

  const seen = new Set(collector.events.map(event => event.kind))
  // F018 的 tool_input 只给入参晚到的执行器用（OpenCode / zcode），codex 的入参随 tool_use 一次给全，不发它。
  for (const kind of EXECUTOR_EVENT_KINDS.filter(k => k !== 'tool_input')) {
    assert.ok(seen.has(kind), `kind ${kind} 必须能出现；实际收到：${JSON.stringify([...seen])}`)
  }
  for (const event of collector.events) {
    assert.ok(isExecutorEvent(event), `事件必须满足统一契约：${JSON.stringify(event)}`)
    assert.ok(Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0, `事件必须带 elapsedMs：${JSON.stringify(event)}`)
  }

  const texts = collector.events.flatMap(event => (event.kind === 'text' ? [event.delta] : []))
  assert.deepEqual(texts, ['PONG'], 'delta 之后 completed 不得重复发全文')
  const thinking = collector.events.flatMap(event => (event.kind === 'thinking' ? [event.delta] : []))
  assert.deepEqual(thinking, ['先想一下'])
  const toolUse = collector.events.find(event => event.kind === 'tool_use')
  assert.ok(toolUse?.kind === 'tool_use')
  assert.equal(toolUse.callId, 'exec-1')
  assert.equal(toolUse.name, 'exec_command')
  assert.deepEqual(toolUse.input, { command: "/usr/bin/zsh -c 'printf hi'", cwd: '/tmp/orkest-ws' })
  const toolResult = collector.events.find(event => event.kind === 'tool_result')
  assert.ok(toolResult?.kind === 'tool_result')
  assert.equal(toolResult.callId, 'exec-1')
  assert.deepEqual(toolResult.output, { aggregatedOutput: 'hi', exitCode: 0, status: 'completed' })
  const completed = collector.events.find(event => event.kind === 'turn_completed')
  assert.ok(completed?.kind === 'turn_completed')
  assert.deepEqual(completed.usage, { inputTokens: 19042, outputTokens: 55, totalTokens: 19097 })
  const failure = collector.events.find(event => event.kind === 'error')
  assert.ok(failure?.kind === 'error')
  // BUG-20261004008：额度类 codexErrorInfo 归为失败分类 rate_limited（原值不在分类里会被 Core 落成 protocol）
  assert.equal(failure.code, 'rate_limited')
  assert.match(failure.message, /额度已耗尽/u)
  const approval = collector.events.find(event => event.kind === 'approval_request')
  assert.ok(approval?.kind === 'approval_request')
  assert.equal(approval.requestId, '7')
  assert.equal(approval.approvalKind, 'command_execution')
  const inputRequest = collector.events.find(event => event.kind === 'input_request')
  assert.ok(inputRequest?.kind === 'input_request')
  assert.match(inputRequest.prompt, /用哪种语言/u)
  assert.deepEqual(inputRequest.options, [{ id: 'ts', label: 'TypeScript' }])

  await session.dispose()
})

test('T016：插件行 apply() 注册适配器，注销与进程回收挂到 ctx.effect', async () => {
  const runner = new FakeRunner()
  const registered: unknown[] = []
  let disposer: (() => void) | undefined
  const ctx: CodexPluginContext = {
    orkestRunner: runner,
    orkestExecutors: {
      register: (adapter: unknown) => {
        registered.push(adapter)
        return () => { registered.pop() }
      },
    },
    effect: callback => { disposer = callback() },
  }

  apply(ctx, { cliPath: '/opt/codex/bin/codex' })

  assert.equal(name, '@qiaozhi/orkest-executor-codex')
  assert.deepEqual([...inject], ['orkestRunner', 'orkestExecutors'])
  const adapter = registered[0] as { descriptor: { id: string; protocolFamily: string; ownerPackage: string } }
  assert.equal(adapter.descriptor.id, 'codex')
  assert.equal(adapter.descriptor.protocolFamily, 'codex_app_server')
  assert.equal(adapter.descriptor.ownerPackage, '@qiaozhi/orkest-executor-codex')

  const session = await (registered[0] as CodexAdapter).open({
    executionId: 'exec-plugin',
    workspace: '/tmp/ws',
    prompt: 'hi',
  })
  assert.ok(session)
  disposer?.()
  await waitUntil(() => runner.last.terminated, 2000, '注销后回收进程')
  assert.deepEqual(registered, [], '注销函数必须把适配器从注册表摘掉')
})

test('T016 / NFR-001：进程被外部杀死 → 稳定分类 + exited，之后引导追加结构化拒绝', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-killed', workspace: '/tmp/ws', prompt: 'hi' })
  const collector = new EventCollector(session)
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const turnId = server.activeTurnId as string
  server.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  await collector.waitForState('running')

  server.crash(137) // 被 SIGKILL 类的外部杀死

  const failure = await collector.waitFor(event => event.kind === 'error', 2000, '进程退出错误')
  assert.ok(failure.kind === 'error')
  assert.equal(failure.code, 'process_exit', '外部杀死必须映射成稳定分类，而不是未分类异常')
  await collector.waitForState('exited')

  await assert.rejects(
    () => session.steer('死进程上的引导'),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'process_exit')
      return true
    },
    '进程退出后引导追加必须以结构化拒绝失败',
  )
})

test('T016 / FR-004：状态序列如实反映起停（starting → ready → running → … → exited）', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-status', workspace: '/tmp/ws', prompt: 'hi' })
  const collector = new EventCollector(session)
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const turnId = server.activeTurnId as string

  server.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  await collector.waitForState('running')
  server.notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
  await collector.waitForState('idle')
  await session.dispose()
  await waitUntil(() => collector.events.some(event => event.kind === 'status' && event.state === 'exited'), 2000, 'exited')

  assert.deepEqual(collector.states(), ['starting', 'ready', 'running', 'idle', 'exited'])
  assert.equal(server.terminated, true, '释放必须回收进程')
})

test('F005-CODE-011：error 通知带 willRetry = true（CLI 正在自愈重连）→ 不是终态，翻成 raw{error/willRetry}；willRetry = false 才是 error', () => {
  const mapper = new CodexEventMapper()
  // 形状取自 `codex app-server generate-ts`（codex-cli 0.154.0）：ErrorNotification = { error, willRetry, threadId, turnId }
  const retrying = mapper.notification('error', { threadId: 't', turnId: 'u', willRetry: true, error: { message: 'Reconnecting... 2/5', codexErrorInfo: 'responseStreamDisconnected' } })
  assert.deepEqual(retrying.map(e => e.kind), ['raw'])
  assert.equal((retrying[0] as { sourceType: string }).sourceType, 'error/willRetry')
  const final = mapper.notification('error', { threadId: 't', turnId: 'u', willRetry: false, error: { message: '额度已耗尽', codexErrorInfo: 'usageLimitExceeded' } })
  assert.deepEqual(final.map(e => e.kind), ['error'])
})

test('BUG-20261004008：额度类 codexErrorInfo（usageLimitExceeded / rateLimitExceeded）→ error code = rate_limited；其它取值原样（含 sessionBudgetExceeded）', () => {
  const codeOf = (info: unknown) => {
    const out = new CodexEventMapper().notification('error', { threadId: 't', turnId: 'u', willRetry: false, error: { message: 'm', codexErrorInfo: info } })
    return (out[0] as { code: string }).code
  }
  assert.equal(codeOf('usageLimitExceeded'), 'rate_limited')
  assert.equal(codeOf('rateLimitExceeded'), 'rate_limited')
  assert.equal(codeOf('sessionBudgetExceeded'), 'sessionBudgetExceeded')
  assert.equal(codeOf('contextWindowExceeded'), 'contextWindowExceeded')
  assert.equal(codeOf({ httpConnectionFailed: { httpStatusCode: 429 } }), 'httpConnectionFailed')
})
