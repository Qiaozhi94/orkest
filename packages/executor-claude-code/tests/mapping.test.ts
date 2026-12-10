/**
 * T020 / FR-003 / FR-004 / AC-002 —— claude 适配器的启动参数与帧 → `ExecutorEvent` 映射。
 *
 * 全部离线：帧样本是真实形状（见 `support/frames.ts` 的来源注释），进程由假 runner 提供。
 * 最关键的一条是**启动参数锁定**——漏 `--permission-prompt-tool stdio` 时 CLI 会静默自动拒绝
 * 工具调用且不报错（ADR-0009 检视 E-03），只能靠断言抓。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isExecutorEvent } from '@qiaozhi/orkest-contracts'

import { REQUIRED_CLAUDE_FLAGS, REQUIRED_PERMISSION_FLAGS } from '../src/index.ts'
import { mapClaudeFrame } from '../src/mapping.ts'
import type { ClaudeFrame } from '../src/types.ts'
import { assertContainsSequence, makeAdapter, makeRunner, startSession } from './support/harness.ts'
import { assistantBlocks, resultFrame, streamEventDelta, toolResultFrame } from './support/frames.ts'

test('启动参数含全部必需 flag（重点是 --permission-mode default --permission-prompt-tool stdio）', async () => {
  const h = await startSession({ prompt: '只回答 PONG' })

  assert.equal(h.argv[0], '/usr/local/bin/claude')
  assertContainsSequence(h.argv, REQUIRED_CLAUDE_FLAGS)
  assertContainsSequence(h.argv, REQUIRED_PERMISSION_FLAGS)
  assertContainsSequence(h.argv, ['-p'])
  assertContainsSequence(h.argv, ['--output-format', 'stream-json'])
  assertContainsSequence(h.argv, ['--input-format', 'stream-json'])
  assertContainsSequence(h.argv, ['--verbose'])
  assertContainsSequence(h.argv, ['--permission-mode', 'default'])
  assertContainsSequence(h.argv, ['--permission-prompt-tool', 'stdio'])

  // 负例（把这条断言本身验红）：去掉 `--permission-prompt-tool stdio` 后，同一个断言必须失败。
  const index = h.argv.indexOf('--permission-prompt-tool')
  const stripped = [...h.argv.slice(0, index), ...h.argv.slice(index + 2)]
  assert.throws(
    () => assertContainsSequence(stripped, REQUIRED_PERMISSION_FLAGS),
    /未找到相邻参数序列/,
    '缺 --permission-prompt-tool stdio 的启动参数必须过不了这条断言',
  )
})

test('--resume 续接既有会话，且 prompt 为空时只续接、不起轮次', async () => {
  const runner = makeRunner()
  const adapter = makeAdapter(runner)
  const session = await adapter.open({
    executionId: 'exec-resume',
    workspace: '/tmp/orkest-claude-work',
    prompt: '',
    resumeSessionId: 'cc4e40d5-eaf5-44c6-895a-50c5da82e49a',
  })
  const spawn = runner.spawnSpecs[0]
  assert.ok(spawn)
  assertContainsSequence(spawn.argv, ['--resume', 'cc4e40d5-eaf5-44c6-895a-50c5da82e49a'])
  // 续接目标在收到任何帧之前就应可见（接管要以它为准）。
  assert.equal(session.sessionRef.sessionId, 'cc4e40d5-eaf5-44c6-895a-50c5da82e49a')

  const h = await startSession({
    prompt: '',
    resumeSessionId: 'cc4e40d5-eaf5-44c6-895a-50c5da82e49a',
    sessionId: 'cc4e40d5-eaf5-44c6-895a-50c5da82e49a',
  })
  await h.waitFor(event => event.kind === 'status' && event.state === 'ready')
  assert.deepEqual(h.userTexts(), [], '空 prompt + resume 不得写 user 帧')
  assert.ok(!h.hasKind('turn_completed'), '只续接的会话不得产生轮次终态')
})

test('--model 有给时随启动参数下发；未给时不出现', async () => {
  const withModel = await startSession({ prompt: 'x', model: 'claude-sonnet-4-5' })
  assertContainsSequence(withModel.argv, ['--model', 'claude-sonnet-4-5'])

  const withoutModel = await startSession({ prompt: 'x' })
  assert.ok(!withoutModel.argv.includes('--model'), `未给 model 时不得拼接 --model：${withoutModel.argv.join(' ')}`)
})

test('assistant content block 与 tool_result 帧映射为 text / thinking / tool_use / tool_result', async () => {
  const h = await startSession({ prompt: '只回答 PONG' })
  await h.push(assistantBlocks())
  await h.push(toolResultFrame())
  await h.push(resultFrame())

  const text = await h.waitKind('text')
  assert.equal(text.kind === 'text' ? text.delta : undefined, 'PONG')

  const thinking = await h.waitKind('thinking')
  assert.equal(thinking.kind === 'thinking' ? thinking.delta : undefined, '先看目录结构')

  const toolUse = await h.waitKind('tool_use')
  assert.equal(toolUse.kind === 'tool_use' ? toolUse.name : undefined, 'Bash')
  assert.equal(toolUse.kind === 'tool_use' ? toolUse.callId : undefined, 'toolu_013GDouQ52A1CNS7hezVD2Lc')
  assert.deepEqual(toolUse.kind === 'tool_use' ? toolUse.input : undefined, { command: 'echo hi' })

  const toolResult = await h.waitKind('tool_result')
  assert.equal(toolResult.kind === 'tool_result' ? toolResult.callId : undefined, 'toolu_013GDouQ52A1CNS7hezVD2Lc')
  assert.deepEqual(toolResult.kind === 'tool_result' ? toolResult.output : undefined, { content: 'hi', isError: false })

  // 轮次结束用 CLI 给的 usage，不自己造数。
  const completed = await h.waitKind('turn_completed')
  assert.equal(completed.kind === 'turn_completed' ? completed.usage?.totalTokens : undefined, 10 + 59 + 20_000 + 1000)
})

test('状态事件序列：starting → ready → running → idle（轮次正常结束）', async () => {
  const h = await startSession({ prompt: '只回答 PONG' })
  await h.push(assistantBlocks())
  await h.push(resultFrame())
  await h.waitKind('turn_completed')

  const states = h.events.filter(event => event.kind === 'status').map(event => event.state)
  assert.deepEqual(states.slice(0, 4), ['starting', 'ready', 'running', 'idle'])
})

test('每个事件都过 isExecutorEvent，且 at / elapsedMs 同源于本次执行的受理时刻', async () => {
  const h = await startSession({ prompt: '只回答 PONG' })
  await h.push(assistantBlocks())
  await h.push(resultFrame())
  await h.waitKind('turn_completed')

  assert.ok(h.events.length > 0)
  for (const event of h.events) {
    assert.ok(isExecutorEvent(event), `不是统一事件：${JSON.stringify(event)}`)
    assert.equal(typeof event.elapsedMs, 'number')
    assert.ok(event.elapsedMs >= 0, `elapsedMs 不得为负：${event.elapsedMs}`)
  }
  const anchors = new Set(h.events.map(event => event.at - event.elapsedMs))
  assert.equal(anchors.size, 1, `elapsedMs 必须从同一个受理时刻起算，实际有 ${anchors.size} 个基准`)
})

test('env 只经 spawn 注入（options.env 与 input.env 合并，不进 argv、不落盘）', async () => {
  const runner = makeRunner()
  const adapter = makeAdapter(runner, { env: { ORKEST_TEST_KEY: 'from-options' } })
  await adapter.open({
    executionId: 'exec-env',
    workspace: '/tmp/orkest-claude-work',
    prompt: 'x',
    env: { ANTHROPIC_API_KEY: 'from-input' },
  })
  const spawn = runner.spawnSpecs[0]
  assert.ok(spawn)
  // 跨会话隔离项与 F018 的 cwd 开关恒在（ADR-0012、F018 T017），见 isolation.test.ts。
  assert.deepEqual(spawn.env, { ORKEST_TEST_KEY: 'from-options', ANTHROPIC_API_KEY: 'from-input', CLAUDE_CODE_HARBOR_KITE: '0', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1' })
  assert.ok(
    !spawn.argv.some(token => token.includes('from-input') || token.includes('from-options')),
    `API key 不得出现在 argv：${spawn.argv.join(' ')}`,
  )
})

test('stream_event 的 content_block_delta 也映射为 text（本适配器未开 --include-partial-messages，属防御性映射）', async () => {
  const h = await startSession({ prompt: 'x' })
  await h.push(streamEventDelta('PO'))
  const text = await h.waitKind('text')
  assert.equal(text.kind === 'text' ? text.delta : undefined, 'PO')
})

/**
 * F002-CODE-008（检视 Round 1）：`result` 帧带 `is_error` 时，映射先发 `turn_completed`
 * 再发 `error`。共享层的 `SessionEventMapper` 在 `turn_completed` 那一刻就把轮关成
 * `reason=completed`，随后的 error 落在已闭合的轮上被丢弃——**失败轮在 dsh 日志里
 * 被永久记成正常完成**，事后没有任何地方能看出这一轮其实失败了。
 */
test('F002-CODE-008：is_error 的 result 只给错误终态，不得先记一个「正常完成」', () => {
  const drafts = mapClaudeFrame({
    ...resultFrame(),
    is_error: true,
    subtype: 'error_during_execution',
    result: 'API Error: 403 Request not allowed',
  } as never)

  const terminals = drafts.filter(draft => draft.kind === 'turn_completed' || draft.kind === 'error')
  assert.equal(terminals.length, 1, `失败轮只允许一个终态，实收：${terminals.map(t => t.kind).join(',')}`)
  assert.equal(terminals[0]?.kind, 'error', '失败轮的终态必须是 error')
  const error = terminals[0] as { kind: 'error'; code: string; message: string }
  assert.equal(error.code, 'error_during_execution', '错误码保留原始 subtype / terminal_reason')
  assert.match(error.message, /403/u, '错误文本保留 CLI 原文')

  // 正常 result 不受影响：仍然是唯一的 turn_completed（带 usage）
  const ok = mapClaudeFrame(resultFrame() as never)
  const okTerminals = ok.filter(draft => draft.kind === 'turn_completed' || draft.kind === 'error')
  assert.equal(okTerminals.length, 1)
  assert.equal(okTerminals[0]?.kind, 'turn_completed')
})

/**
 * BUG-20261004008：被额度挡下的轮次。帧序列取自 F001 探针的真实录制
 * （`spikes/first-response/out/events/claude-code-cold-start-0.jsonl`：`rate_limit_event{status:rejected}` → 合成文本 →
 * `result{is_error, terminal_reason:api_error}`），2026-10-04 日用 profile 的 F014 收口派工同此形状。
 */
const LIMIT_TEXT = "You've hit your session limit · resets 10:20pm (Asia/Shanghai)"
const rateLimitEvent = (status: string) => ({
  type: 'rate_limit_event',
  rate_limit_info: { status, resetsAt: 1789825200, rateLimitType: 'five_hour', overageStatus: 'rejected', overageDisabledReason: 'out_of_credits', isUsingOverage: false },
  uuid: '170b8105-ee99-47ba-9925-37c4769dd5b3',
  session_id: 'd3ec0a43-24c3-4a03-99c0-711793046f6f',
})
const limitResult = (text: string) => ({ ...resultFrame(), is_error: true, terminal_reason: 'api_error', result: text })

test('BUG-20261004008：is_error 结果——本轮有 rejected 限额事件或 CLI 额度原文 → rate_limited；其它 api_error 不误判；message 保留原文', () => {
  const codeOf = (frame: unknown, ctx = {}) => (mapClaudeFrame(frame as never, ctx).find(d => d.kind === 'error') as { code: string; message: string })
  const structured = codeOf(limitResult('API Error'), { rateLimitRejected: true })
  assert.equal(structured.code, 'rate_limited', '结构化事件优先：原文不像额度也认')
  const byText = codeOf(limitResult(LIMIT_TEXT))
  assert.equal(byText.code, 'rate_limited', '事件缺席时认 CLI 原文')
  assert.equal(byText.message, LIMIT_TEXT, '原文（含重置时刻）原样保留')
  for (const t of ["You've hit your limit · resets 3am", "You've hit your monthly spend limit", "You've hit your usage limit"]) assert.equal(codeOf(limitResult(t)).code, 'rate_limited', t)
  assert.equal(codeOf(limitResult('API Error: 403 Request not allowed')).code, 'api_error', '非额度的 api_error 保持原码')
  assert.equal(codeOf(limitResult('context limit reached for this model')).code, 'api_error', '不是「hit your … limit」就不认')
})

test('BUG-20261004008：会话层——rejected 限额事件之后的失败轮发 rate_limited；下一轮状态清零、不连带误判', async () => {
  const h = await startSession({ prompt: 'go' })
  await h.push(rateLimitEvent('rejected'))
  await h.push({ type: 'assistant', session_id: 'd3ec0a43-24c3-4a03-99c0-711793046f6f', message: { id: 'msg_synthetic', type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: LIMIT_TEXT }] } })
  await h.push(limitResult(LIMIT_TEXT.replace('session limit', 'xx')))
  const first = await h.waitFor(e => e.kind === 'error') as { code: string }
  assert.equal(first.code, 'rate_limited', '文本被改掉也照样认：判据是本轮的结构化事件')
  assert.ok(h.events.some(e => e.kind === 'raw' && (e as { sourceType: string }).sourceType === 'rate_limit_event'), '限额事件本身仍透传为 raw')
  const before = h.events.length
  await h.push(rateLimitEvent('allowed_warning'))
  await h.push(limitResult('API Error: 500 overloaded'))
  const second = await h.waitFor(e => e.kind === 'error' && h.events.indexOf(e) >= before) as { code: string }
  assert.equal(second.code, 'api_error', 'allowed_warning 不算挡下；上一轮的 rejected 不带进本轮')
})

// ---- F018 T017：审批请求的调用摘要（IR-001，design §4 Claude 行）与工具结果状态（「结果状态保真」第 1 条） ----

const WORKSPACE = '/tmp/orkest-claude-work'

/** 一帧 `can_use_tool`（形状同 T005 探针 `claude-maintain.jsonl`）。 */
function canUseTool(toolName: string, input: unknown, toolUseId: string | null = 'toolu_0125CGkbkYhNWZ5cHouTQjNr'): ClaudeFrame {
  return { type: 'control_request', request_id: 'req-s', request: { subtype: 'can_use_tool', tool_name: toolName, input, ...(toolUseId === null ? {} : { tool_use_id: toolUseId }) } }
}

function subjectOf(frame: ClaudeFrame, workspace: string | null = WORKSPACE): unknown {
  const [draft] = mapClaudeFrame(frame, workspace === null ? {} : { workspace })
  assert.equal(draft?.kind, 'approval_request')
  return draft?.kind === 'approval_request' ? draft.subject : undefined
}

test('F018 T017：Bash → subject 带命令原文、tool_use_id 作 call_id、cwd = 工作区（per_command）', () => {
  assert.deepEqual(subjectOf(canUseTool('Bash', { command: 'rm -f x', description: '删除' })), {
    tool: 'Bash', call_id: 'toolu_0125CGkbkYhNWZ5cHouTQjNr', command: 'rm -f x', cwd: WORKSPACE, cwd_source: 'per_command',
  })
})

test('F018 T017：Edit / Write 的 file_path → paths', () => {
  assert.deepEqual(subjectOf(canUseTool('Write', { file_path: '/tmp/orkest-claude-work/proof.txt', content: 'HELLO' })), {
    tool: 'Write', call_id: 'toolu_0125CGkbkYhNWZ5cHouTQjNr', paths: ['/tmp/orkest-claude-work/proof.txt'], cwd: WORKSPACE, cwd_source: 'per_command',
  })
  const edit = subjectOf(canUseTool('Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' })) as { paths?: readonly string[] }
  assert.deepEqual(edit.paths, ['src/a.ts'], '相对路径原样给出，由 Core 按 cwd 解析')
})

test('F018 T017：WebFetch 的 url 取主机名作 domain；url 解析不了就不填（不猜）', () => {
  const fetch = subjectOf(canUseTool('WebFetch', { url: 'https://docs.example.com:8443/a/b?q=1', prompt: '总结' })) as { domain?: string; command?: string }
  assert.equal(fetch.domain, 'docs.example.com')
  assert.equal(fetch.command, undefined)
  const broken = subjectOf(canUseTool('WebFetch', { url: 'not a url' })) as Record<string, unknown>
  assert.equal('domain' in broken, false)
})

test('F018 T017：取不到的字段不填——缺 tool_use_id 无 call_id；入参形状不符无 command / paths；其他工具只有 tool 与 cwd', () => {
  const noId = subjectOf(canUseTool('Bash', { command: 'ls' }, null)) as Record<string, unknown>
  assert.equal('call_id' in noId, false)
  const badInput = subjectOf(canUseTool('Bash', { command: 42 })) as Record<string, unknown>
  assert.equal('command' in badInput, false)
  const noPath = subjectOf(canUseTool('Write', 'oops')) as Record<string, unknown>
  assert.equal('paths' in noPath, false)
  assert.deepEqual(subjectOf(canUseTool('Glob', { pattern: '**/*.ts' })), {
    tool: 'Glob', call_id: 'toolu_0125CGkbkYhNWZ5cHouTQjNr', cwd: WORKSPACE, cwd_source: 'per_command',
  })
})

test('F018 T017：映射上下文没有工作区 → cwd_source = unknown，不填 cwd', () => {
  const subject = subjectOf(canUseTool('Bash', { command: 'pwd' }), null) as Record<string, unknown>
  assert.equal(subject['cwd_source'], 'unknown')
  assert.equal('cwd' in subject, false)
})

test('F018 T017：open() 的工作区进到 approval_request.subject.cwd', async () => {
  const h = await startSession({ prompt: '删一个文件' })
  await h.push(canUseTool('Bash', { command: 'rm -f x' }))
  const approval = await h.waitKind('approval_request')
  assert.deepEqual(approval.kind === 'approval_request' ? approval.subject : undefined, {
    tool: 'Bash', call_id: 'toolu_0125CGkbkYhNWZ5cHouTQjNr', command: 'rm -f x', cwd: WORKSPACE, cwd_source: 'per_command',
  })
})

test('F018 T017：tool_result 的 is_error 规范到顶层 status（真 → failed，否则 completed），output.isError 保留', () => {
  const failed = mapClaudeFrame({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Exit code 1', is_error: true }] } })
  assert.deepEqual(failed, [{ kind: 'tool_result', callId: 't1', output: { content: 'Exit code 1', isError: true }, status: 'failed' }])
  const ok = mapClaudeFrame({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'hi', is_error: false }] } })
  assert.equal(ok[0]?.kind === 'tool_result' ? ok[0].status : undefined, 'completed')
  const absent = mapClaudeFrame({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: 'hi' }] } })
  assert.equal(absent[0]?.kind === 'tool_result' ? absent[0].status : undefined, 'completed')
})

/**
 * F014 T007（spec FR-008；design §4「失败的 resetsAt」）：额度失败带结构化的重置时刻与限额范围。
 * 优先取本轮 `rate_limit_event`（`status = rejected`）的 `resetsAt`（秒）与 `rateLimitType`；没有该帧时解析结果原文的
 * 「resets <钟点> (<IANA 时区>)」；都没有就不给，不估算。
 */
test('F014 T007：rejected 限额事件 → error 带 resetsAt（秒→毫秒）；five_hour / seven_day 为账户级 limitScope', () => {
  const errorOf = (frame: unknown, ctx = {}) => mapClaudeFrame(frame as never, ctx).find(d => d.kind === 'error') as { resetsAt?: number; limitScope?: string }
  const account = errorOf(limitResult('API Error'), { rateLimitRejected: true, rateLimitResetsAt: 1789825200, rateLimitType: 'five_hour' })
  assert.equal(account.resetsAt, 1789825200 * 1000)
  assert.equal(account.limitScope, 'account')
  const weekly = errorOf(limitResult('API Error'), { rateLimitRejected: true, rateLimitResetsAt: 1789825200, rateLimitType: 'seven_day' })
  assert.equal(weekly.limitScope, 'account')
  const model = errorOf(limitResult('API Error'), { rateLimitRejected: true, rateLimitResetsAt: 1789825200, rateLimitType: 'seven_day_opus' })
  assert.equal(model.resetsAt, 1789825200 * 1000)
  assert.equal(model.limitScope, undefined, '非账户级窗口不标 account（缺省 = 只关乎本次组合）')
})

test('F014 T007：没有限额事件时解析原文的「resets <钟点> (<时区>)」；没有时区取本机；认不出不给', () => {
  const now = Date.parse('2026-10-31T10:00:00.000Z')
  const errorOf = (text: string) => mapClaudeFrame(limitResult(text) as never, { now: () => now }).find(d => d.kind === 'error') as { code: string; resetsAt?: number; limitScope?: string }
  assert.equal(errorOf(LIMIT_TEXT).resetsAt, Date.parse('2026-10-31T14:20:00.000Z'), '上海 22:20')
  assert.equal(errorOf(LIMIT_TEXT).limitScope, undefined, '只有原文时不知道限额类型')
  const local = errorOf("You've hit your limit · resets 3am").resetsAt
  assert.ok(local !== undefined && local > now && local - now <= 24 * 3_600_000, '无时区 → 本机时区下一个 03:00')
  assert.equal(errorOf("You've hit your monthly spend limit").resetsAt, undefined, '原文没有重置时刻就不给')
  assert.equal(errorOf("You've hit your limit · resets soon").resetsAt, undefined, '认不出的钟点不估算')
})

test('F014 T007：会话层把 rejected 事件的 resetsAt / rateLimitType 带进本轮失败，下一轮清零', async () => {
  const h = await startSession({ prompt: 'go' })
  await h.push(rateLimitEvent('rejected'))
  await h.push(limitResult(LIMIT_TEXT))
  const first = await h.waitFor(e => e.kind === 'error') as { code: string; resetsAt?: number; limitScope?: string }
  assert.equal(first.code, 'rate_limited')
  assert.equal(first.resetsAt, 1789825200 * 1000)
  assert.equal(first.limitScope, 'account')
})
