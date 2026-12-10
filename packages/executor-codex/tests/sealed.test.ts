/**
 * F005 T007 / FR-007 / AC-006 / NFR-003 — Codex 的封闭形态（design §4 映射表「封闭形态」列、DQ-013 / DQ-014 / DQ-020）。
 *
 * 三层缺一不可（spike 第三轮 C6 / C7、第五轮 C9、第六轮 H2 实测）：
 * ① `thread/start.config` 的权限配置白名单（`:minimal` + CLI 安装目录 + 空临时 cwd），**不给 `sandbox`**；
 * ② 按 `config/read` 的实际清单逐个禁用 MCP 服务器 + 功能开关全关（含 hooks）+ `web_search: 'disabled'`，
 *    建好后 `mcpServerStatus/list` 任一服务器仍有工具即拒绝；
 * ③ 运行时出现白名单外 item → `turn/interrupt` + 越界错误事件。
 * 反例：不得出现 `sandbox`（尤其 `read-only`：挡写不挡读，C5）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError, SEALED_VIOLATION_CODE, type HostToolSpec } from '@qiaozhi/orkest-contracts'

import { createCodexAdapter } from '../src/index.ts'
import type { AdapterHostToolCall } from '../src/types.ts'
import { sealedItemViolation } from '../src/sealed-setup.ts'
import { EventCollector, FakeRunner, asRecord, waitUntil, type FakeAppServer } from './support.ts'

const RECOMMEND: HostToolSpec = { name: 'recommend', description: '给出推荐', inputSchema: { type: 'object', additionalProperties: false } }

function sealedServer(options: { leftoverTools?: boolean; malformedStatus?: boolean } = {}) {
  return (server: FakeAppServer): void => {
    server.handlers.set('config/read', () => ({ config: { mcp_servers: { github: { command: 'gh-mcp' }, 'code-review-graph': { command: 'crg' } } } }))
    server.handlers.set('mcpServerStatus/list', () => options.malformedStatus === true ? { servers: [] } : ({
      data: [
        { name: 'github', tools: options.leftoverTools === true ? { search: {} } : {} },
        { name: 'code-review-graph', tools: {} },
      ],
    }))
  }
}

async function openSealed(runner: FakeRunner, calls: AdapterHostToolCall[] = []) {
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.openSealed({
    workspace: '/tmp/orkest-sealed-x', prompt: '给出推荐', hostTools: [RECOMMEND],
    onHostToolCall: async call => { calls.push(call); return { ok: true, text: '已收到' } },
  })
  return { adapter, session }
}

test('① ② 建立顺序与参数：config/read → thread/start（ephemeral、never、无 sandbox、权限白名单、禁用 MCP、功能全关、hooks 关）→ mcpServerStatus/list → turn/start', async () => {
  const runner = new FakeRunner(undefined, sealedServer())
  await openSealed(runner)
  const server = runner.last
  const order = server.methods().filter(m => ['config/read', 'thread/start', 'mcpServerStatus/list', 'turn/start'].includes(m))
  assert.deepEqual(order, ['config/read', 'thread/start', 'mcpServerStatus/list', 'turn/start'])
  assert.equal(runner.spawnSpecs[0]?.cwd, '/tmp/orkest-sealed-x', '进程工作目录是空临时 cwd')

  const params = asRecord(server.lastFrame('thread/start')?.params)
  assert.equal(params.ephemeral, true)
  assert.equal(params.approvalPolicy, 'never')
  assert.equal('sandbox' in params, false, '不给 sandbox：read-only 挡写不挡读（C5），读隔离靠权限配置白名单')
  assert.deepEqual(params.dynamicTools, [{ type: 'function', name: 'recommend', description: '给出推荐', inputSchema: RECOMMEND.inputSchema }])
  // F018 T018：封闭形态的 turn/start 不带审批参数——逐轮覆盖会改掉 thread 固定的 never。
  const turn = asRecord(server.lastFrame('turn/start')?.params)
  assert.equal('approvalPolicy' in turn, false)
  assert.equal('approvalsReviewer' in turn, false)

  const config = asRecord(params.config)
  assert.equal(config.default_permissions, 'orkest_sealed')
  assert.deepEqual(asRecord(asRecord(asRecord(config.permissions).orkest_sealed).filesystem), {
    ':minimal': 'read', '/opt/codex': 'read', '/tmp/orkest-sealed-x': 'read',
  }, '只放行 :minimal、CLI 安装目录与临时 cwd')
  assert.deepEqual(config.mcp_servers, { github: { enabled: false }, 'code-review-graph': { enabled: false } }, '按 config/read 的实际清单逐个禁用')
  assert.equal(config.web_search, 'disabled')
  const features = asRecord(config.features)
  for (const off of ['shell_tool', 'unified_exec', 'multi_agent', 'browser_use', 'computer_use', 'apps', 'plugins', 'hooks']) {
    assert.equal(features[off], false, `features.${off} 必须关`)
  }
})

test('② 核验：thread 建好后任一 MCP 服务器仍有工具 → openSealed 拒绝（结构化错误），进程被回收，不起轮次', async () => {
  const runner = new FakeRunner(undefined, sealedServer({ leftoverTools: true }))
  await assert.rejects(openSealed(runner), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.match(error.message, /github/u)
    return true
  })
  assert.equal(runner.last.methods().includes('turn/start'), false)
  assert.equal(runner.last.terminated || runner.last.stdinEnded, true, '进程被回收')
})

test('③ 运行时白名单外 item（commandExecution）→ turn/interrupt + 越界错误事件；白名单内 item 不触发', async () => {
  const runner = new FakeRunner(undefined, sealedServer())
  const { session } = await openSealed(runner)
  const collector = new EventCollector(session)
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const turnId = server.activeTurnId as string
  server.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  for (const type of ['userMessage', 'reasoning', 'agentMessage', 'dynamicToolCall']) {
    server.notify('item/started', { threadId, turnId, item: { id: `i-${type}`, type } })
  }
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.equal(server.methods().includes('turn/interrupt'), false, '白名单内的 item 不中断')

  server.notify('item/started', { threadId, turnId, item: { id: 'i-cmd', type: 'commandExecution', command: 'cat /secret' } })
  await waitUntil(() => server.methods().includes('turn/interrupt'), 2000, 'turn/interrupt')
  await waitUntil(() => collector.events.some(e => e.kind === 'error' && e.code === SEALED_VIOLATION_CODE), 2000, '越界错误事件')
  const error = collector.events.find(e => e.kind === 'error' && e.code === SEALED_VIOLATION_CODE) as { message: string }
  assert.match(error.message, /commandExecution/u)
})

test('recommend 调用经 item/tool/call 交回调用方', async () => {
  const runner = new FakeRunner(undefined, sealedServer())
  const calls: AdapterHostToolCall[] = []
  const { session } = await openSealed(runner, calls)
  const server = runner.last
  server.serverRequest(77, 'item/tool/call', { threadId: session.sessionRef.sessionId, turnId: 't', callId: 'c', tool: 'recommend', arguments: { action: 'done', reason: 'r' } })
  await waitUntil(() => server.responses.length > 0, 2000, '应答')
  assert.deepEqual(calls, [{ toolName: 'recommend', args: { action: 'done', reason: 'r' }, via: 'callback' }])
})

test('普通 open 不受影响：非封闭会话没有封闭配置（config 只有 cwd 的信任覆盖）/ ephemeral:true / 白名单中断', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e', workspace: '/w', prompt: 'p' })
  const params = asRecord(runner.last.lastFrame('thread/start')?.params)
  assert.deepEqual(params.config, { projects: { '/w': { trust_level: 'trusted' } } }, 'BUG-20261006003 的信任覆盖之外没有封闭配置')
  assert.equal(params.ephemeral, false)
  const threadId = session.sessionRef.sessionId
  runner.last.notify('item/started', { threadId, turnId: 't', item: { id: 'x', type: 'commandExecution', command: 'ls' } })
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.equal(runner.last.methods().includes('turn/interrupt'), false)
})

test('F005-CODE-006：mcpServerStatus/list 应答形状不符（没有 data 数组）→ 核验不了即拒绝，不当成「没有工具」放行', async () => {
  const runner = new FakeRunner(undefined, sealedServer({ malformedStatus: true }))
  await assert.rejects(openSealed(runner), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.match(error.message, /核验/u)
    return true
  })
  assert.equal(runner.last.methods().includes('turn/start'), false)
})

// BUG-20261010002：codex 0.162 无论有没有 MCP 服务器都内置三个资源工具（无开关可关），经 code mode `exec` 调用时产生
// `mcpToolCall{server:'codex'}` item。只放行两个列举工具（第一、二层已保证无可连服务器，列举只得空表）；读取与其它 MCP 调用照旧越界。
test('③ BUG-20261010002：codex 内置资源列举（list_mcp_resources / list_mcp_resource_templates）不越界；read_mcp_resource、其它服务器同名工具仍越界', () => {
  const item = (fields: Record<string, unknown>) => ({ threadId: 'th', turnId: 'tu', item: { id: 'i', type: 'mcpToolCall', arguments: {}, ...fields } })
  for (const method of ['item/started', 'item/completed']) {
    assert.equal(sealedItemViolation(method, item({ server: 'codex', tool: 'list_mcp_resources' })), undefined)
    assert.equal(sealedItemViolation(method, item({ server: 'codex', tool: 'list_mcp_resource_templates' })), undefined)
    assert.equal(sealedItemViolation(method, item({ server: 'codex', tool: 'read_mcp_resource' })), 'mcpToolCall', '读取资源内容不放行')
    assert.equal(sealedItemViolation(method, item({ server: 'github', tool: 'list_mcp_resources' })), 'mcpToolCall', '只认内置伪服务器 codex')
    assert.equal(sealedItemViolation(method, item({ tool: 'list_mcp_resources' })), 'mcpToolCall', '缺 server 不放行')
    assert.equal(sealedItemViolation(method, item({ server: 'codex' })), 'mcpToolCall', '缺 tool 不放行')
  }
})
