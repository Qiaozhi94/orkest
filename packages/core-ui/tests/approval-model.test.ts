/**
 * F003 T036 — 审批卡的纯逻辑：参数摘要（codex 平铺 / claude 嵌在 input 里）、工具名、呈现态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { approvalChoicesOf, approvalContextOf, approvalStatusOf, detailSummary, toolNameOf } from '../src/client/approval-model.ts'

test('摘要：平铺的 command / path 直接取；claude 的 can_use_tool 取 input 里的命令或文件路径，不显示原始 JSON', () => {
  assert.equal(detailSummary(JSON.stringify({ command: 'rm -rf build/' })), 'rm -rf build/')
  const claude = { subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash', input: { command: 'rm -f /tmp/x', description: '删掉 x' } }
  assert.equal(detailSummary(JSON.stringify(claude)), 'rm -f /tmp/x')
  assert.equal(detailSummary(JSON.stringify({ tool_name: 'Write', input: { file_path: 'src/a.ts', content: '...' } })), 'src/a.ts')
  assert.equal(detailSummary(undefined), '')
  assert.ok(detailSummary(JSON.stringify({ x: 'y'.repeat(500) })).length <= 201)
})

test('工具名：tool_name / display_name / name，缺省为空', () => {
  assert.equal(toolNameOf(JSON.stringify({ tool_name: 'Bash', display_name: 'Bash' })), 'Bash')
  assert.equal(toolNameOf(JSON.stringify({ name: 'shell' })), 'shell')
  assert.equal(toolNameOf(JSON.stringify({ command: 'ls' })), '')
})

test('呈现态：本页应答过 → 决定；之后有进展 → 已应答；执行结束而无进展 → 已失效；否则待处理', () => {
  const req = { kind: 'approval_request', requestId: 'r1' }
  assert.equal(approvalStatusOf({ items: [req], answered: {}, ended: false }, 0, 'waiting_approval'), 'pending')
  assert.equal(approvalStatusOf({ items: [req], answered: { r1: 'deny' }, ended: false }, 0, 'running'), 'deny')
  assert.equal(approvalStatusOf({ items: [req, { kind: 'text', delta: 'x' }], answered: {}, ended: false }, 0, 'running'), 'answered')
  assert.equal(approvalStatusOf({ items: [req], answered: {}, ended: true }, 0, 'waiting_approval'), 'expired')
  assert.equal(approvalStatusOf({ items: [req], answered: {}, ended: false }, 0, 'completed'), 'expired')
})

test('呈现态：并行工具的进展不算应答——请求之后执行器仍报 awaiting_approval 时保持待处理（OpenCode 一步里 bash 要审批、read 不要）', () => {
  const req = { kind: 'approval_request', requestId: 'permission-2' }
  const waiting = { kind: 'status', state: 'awaiting_approval' }
  const parallel = [req, waiting, { kind: 'tool_use', callId: 'read-1', name: 'read' }, { kind: 'tool_result', callId: 'read-1' }]
  assert.equal(approvalStatusOf({ items: parallel, answered: {}, ended: false }, 0, 'waiting_approval'), 'pending')
  // 执行器此后报回 running（审批已在别处应答）→ 已应答。
  assert.equal(approvalStatusOf({ items: [...parallel, { kind: 'status', state: 'running' }, { kind: 'text', delta: 'x' }], answered: {}, ended: false }, 0, 'running'), 'answered')
})

test('BUG-20260929010：同一轮串行多次审批——前面的卡之后有过 running 即已应答，此刻在等的只有最后一张（刷新后 answered 为空也成立）', () => {
  const waiting = { kind: 'status', state: 'awaiting_approval' }
  const running = { kind: 'status', state: 'running' }
  const r1 = { kind: 'approval_request', requestId: 'r1' }
  const r2 = { kind: 'approval_request', requestId: 'r2' }
  const r3 = { kind: 'approval_request', requestId: 'r3' }
  const items = [r1, waiting, running, { kind: 'tool_use', callId: 'b1', name: 'Bash' }, { kind: 'tool_result', callId: 'b1' },
    r2, waiting, running, { kind: 'tool_use', callId: 'b2', name: 'Bash' }, r3, waiting]
  const live = { items, answered: {}, ended: false }
  assert.deepEqual([0, 5, 9].map(i => approvalStatusOf(live, i, 'waiting_approval')), ['answered', 'answered', 'pending'])
})

const OPENCODE_OPTIONS = JSON.stringify([
  { id: 'once', kind: 'allow_once', label: 'Allow once' },
  { id: 'always', kind: 'allow_always', label: 'Always allow', unavailable: 'OpenCode 不支持总是允许：Orkest 需要记录每一次批准' },
  { id: 'reject', kind: 'reject_once', label: 'Reject' },
])

test('F007 IR-004：没有选项 → 保持现有「允许 / 拒绝」二选（Claude / Codex 不变）', () => {
  assert.deepEqual(approvalChoicesOf(undefined, 'Claude Code'), [
    { key: 'allow', label: '允许', decision: 'allow' },
    { key: 'deny', label: '拒绝', decision: 'deny' },
  ])
  assert.deepEqual(approvalChoicesOf('not json', 'Codex').map(c => c.key), ['allow', 'deny'], '选项读不出按缺省处理')
  assert.deepEqual(approvalChoicesOf('[]', 'Codex').map(c => c.key), ['allow', 'deny'])
})

test('F007 IR-004 / F018 FR-005：按执行器选项渲染——允许一次 / 始终允许（置灰、提示由 Orkest 记住、无决定）/ 拒绝；顺序照执行器', () => {
  const choices = approvalChoicesOf(OPENCODE_OPTIONS, 'OpenCode')
  assert.deepEqual(choices.map(c => c.label), ['允许一次', '始终允许', '拒绝'])
  assert.deepEqual(choices.map(c => c.decision), ['allow', undefined, 'deny'])
  // F018 取代 F007 裁决 #1 的提示：持久允许改由 Orkest 记住（执行器给的旧原因不再原样显示）
  assert.equal(choices[1]?.unavailable, 'OpenCode 的「始终允许」记在 CLI 内部、之后的调用不再经过 Orkest：由 Orkest 记住——用下面的「记住此规则（本项目）」')
  assert.equal(choices[0]?.unavailable, undefined)
  assert.doesNotMatch(choices[1]?.unavailable ?? '', /暂未开放/)
})

test('F007 IR-004：持久授权类选项即使执行器没标置灰也不可点（应答只有单次 allow / deny，点了就是另一回事）', () => {
  const raw = JSON.stringify([{ id: 'a', kind: 'allow_always', label: 'Always allow' }, { id: 'r', kind: 'reject_always', label: 'Always reject' }, { id: 'x', kind: 'weird', label: 'Weird' }])
  const choices = approvalChoicesOf(raw, 'zcode')
  assert.deepEqual(choices.map(c => c.decision), [undefined, undefined, undefined])
  assert.match(choices[0]?.unavailable ?? '', /^zcode 的「始终允许」.*由 Orkest 记住/u)
  assert.equal(choices[1]?.label, '始终拒绝')
  assert.equal(choices[1]?.unavailable, 'zcode 不支持始终拒绝：Orkest 只转交单次的允许 / 拒绝')
  assert.equal(choices[2]?.label, 'Weird', '认不出的种类用执行器给的名字')
})

test('F018 T029：ACP 详情里的会话目录 cwd 不进摘要（压成 JSON 时也去掉），不冒充调用目录', () => {
  const acp = JSON.stringify({ tool_name: 'mcp-thing', input: { cwd: '/home/u/session-dir', foo: 'bar' }, toolCall: { toolCallId: 'c', rawInput: { cwd: '/home/u/session-dir' } } })
  const summary = detailSummary(acp)
  assert.doesNotMatch(summary, /session-dir/)
  assert.match(summary, /"foo":"bar"/)
})

test('F007-CODE-004：ACP 原形状（toolCall.title / rawInput）也能读出工具名与完整命令，不压成截断的 JSON', () => {
  const long = `rm -rf /tmp/orkest-${'x'.repeat(240)}`
  const acp = JSON.stringify({ toolCall: { toolCallId: 'c', title: long, kind: 'execute', rawInput: {} }, options: [] })
  assert.equal(detailSummary(acp), long)
  const withInput = JSON.stringify({ toolCall: { toolCallId: 'c', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } } })
  assert.equal(detailSummary(withInput), 'echo hi')
})

test('F018-CODE-004：并行两张审批，答掉 A 之后 A 的工具照常出事件——B 仍待处理；执行器全部答完才报 running，之后两张都是已应答', () => {
  const waiting = { kind: 'status', state: 'awaiting_approval' }
  const a = { kind: 'approval_request', requestId: 'a' }
  const b = { kind: 'approval_request', requestId: 'b' }
  // Codex 形状：先报 awaiting_approval 再给请求；答 A 后执行器不报 running（B 还在等），A 的命令照常执行
  const items = [waiting, a, waiting, b, { kind: 'tool_use', callId: 'a1', name: 'shell' }, { kind: 'tool_result', callId: 'a1' }, { kind: 'text', delta: 'A 跑完了' }]
  assert.deepEqual([1, 3].map(i => approvalStatusOf({ items, answered: { a: 'allow' }, ended: false }, i, 'waiting_approval')), ['allow', 'pending'])
  // 刷新页面后本页应答记录为空：A、B 都按待处理呈现（不把 B 误收），由卡片信息再向 Core 核对
  assert.equal(approvalStatusOf({ items, answered: {}, ended: false }, 3, 'waiting_approval'), 'pending')
  const done = [...items, { kind: 'status', state: 'running' }]
  assert.deepEqual([1, 3].map(i => approvalStatusOf({ items: done, answered: {}, ended: false }, i, 'running')), ['answered', 'answered'])
})

test('BUG-20261007003：Codex 的审批详情是整条服务端请求 { method, params }——摘要取 params 里的命令，工具名按请求类型给可读名，不显示 JSON-RPC 原文', () => {
  const codexCmd = JSON.stringify({ method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: 't', turnId: 'u', itemId: 'exec-1', command: 'rm -f /tmp/victim', cwd: '/repo' } })
  assert.equal(detailSummary(codexCmd), 'rm -f /tmp/victim')
  assert.equal(toolNameOf(codexCmd), 'Shell')
  const codexPatch = JSON.stringify({ method: 'item/fileChange/requestApproval', params: { threadId: 't', turnId: 'u', itemId: 'p-1', reason: '需要写工作区外的文件', grantRoot: '/tmp/outside' } })
  assert.equal(toolNameOf(codexPatch), '文件修改')
  assert.doesNotMatch(detailSummary(codexPatch), /"method"|threadId/)
  assert.match(detailSummary(codexPatch), /需要写工作区外的文件/)
  // 旧版 codex 的 execCommandApproval：command 是数组
  const legacy = JSON.stringify({ method: 'execCommandApproval', params: { command: ['git', 'push', '--force'], cwd: '/repo' } })
  assert.equal(detailSummary(legacy), 'git push --force')
  assert.equal(toolNameOf(legacy), 'Shell')
})

test('F008 UX-002：zcode 的选项（allow_once / allow_always / deny）——允许一次与拒绝可点，「总是允许」置灰由 Orkest 记住；会话级等其它种类置灰', () => {
  const options = [
    { id: 'allow_once', kind: 'allow_once', label: 'Allow once' },
    { id: 'allow_project', kind: 'allow_always', label: 'Always allow in this project', unavailable: 'zcode 不支持总是允许：Orkest 需要记录每一次批准' },
    { id: 'allow_session', kind: 'allow_session', label: 'Allow for session', unavailable: 'zcode 不支持总是允许：Orkest 需要记录每一次批准' },
    { id: 'deny', kind: 'deny', label: 'Deny' },
  ]
  const choices = approvalChoicesOf(JSON.stringify(options), 'zcode')
  assert.deepEqual(choices.map(c => [c.key, c.label, c.decision ?? null]), [
    ['allow_once', '允许一次', 'allow'], ['allow_project', '始终允许', null], ['allow_session', 'Allow for session', null], ['deny', '拒绝', 'deny'],
  ])
  assert.match(choices[1]?.unavailable ?? '', /由 Orkest 记住/u)
  assert.match(choices[2]?.unavailable ?? '', /zcode 不支持总是允许/u)
})

test('F008 UX-002 / design §6：卡上显示风险等级与子 agent 来源；没有就不显示', () => {
  assert.deepEqual(approvalContextOf(JSON.stringify({ tool_name: 'Write', riskLevel: 'medium' })), { risk: '风险：中' })
  assert.deepEqual(approvalContextOf(JSON.stringify({ tool_name: 'Write', riskLevel: 'high', subagent: 'Write probe file via subagent' })), { risk: '风险：高', subagent: '子 agent：Write probe file via subagent' })
  assert.deepEqual(approvalContextOf(JSON.stringify({ tool_name: 'Bash' })), {})
  assert.deepEqual(approvalContextOf(undefined), {})
})
