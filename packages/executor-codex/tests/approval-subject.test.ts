/**
 * F018 T018（IR-001 / AC-006 / AC-007）：Codex 审批请求的归一化调用摘要 `subject`，与工具结果的统一终态 `status`。
 *
 * `subject`（design §4 Executor Contract 的 Codex 行）：
 * - `tool` 取审批请求类型（`commandExecution` / `fileChange` / `permissions`，旧名映射到同一类型）；
 * - `call_id` 取 `itemId`（与 `tool_use.callId` 同值，留痕据此关联；旧名请求取 `callId`）；
 * - 命令取原文，剥掉 Codex 自己加的 `<shell> -lc '…'` 包装（T033 冒烟：不剥则红线与规则永不命中）；剥不干净保留原文；
 *   数组形态按 shell 规则拼回；补丁取文件列表（v2 请求不带改动，取同一 item 的 `item/started`）；
 * - `cwd` 取请求自带的值、`cwd_source: 'reported'`；请求没带 cwd 时 `unknown`，不拿工作区冒充。
 *
 * `status`（design §4「结果状态保真」第 1 条：Codex 取 item 终态）：失败 / 被拒 → `failed`，取消 → `cancelled`，
 * 完成 → `completed`；`commandExecution` 退出码非零按 `failed`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import { CodexEventMapper } from '../src/mapping.ts'

const T = { threadId: 'th-1', turnId: 'turn-1' }

function subjectOf(drafts: readonly ExecutorEventDraft[]): unknown {
  const draft = drafts[0]
  assert.ok(draft?.kind === 'approval_request', `应为 approval_request：${JSON.stringify(drafts)}`)
  return draft.subject
}

function statusOf(drafts: readonly ExecutorEventDraft[]): unknown {
  const draft = drafts[0]
  assert.ok(draft?.kind === 'tool_result', `应为 tool_result：${JSON.stringify(drafts)}`)
  return draft.status
}

test('命令审批：tool = commandExecution，call_id = itemId，命令为剥掉 shell 包装后的脚本，cwd 为请求自带（reported）', () => {
  const mapper = new CodexEventMapper()
  const drafts = mapper.serverRequest('7', 'item/commandExecution/requestApproval', {
    ...T,
    itemId: 'exec-1',
    command: "/usr/bin/zsh -lc 'rm victim1.txt'",
    cwd: '/tmp/ws/sub',
    commandActions: [{ type: 'unknown', command: 'rm victim1.txt' }],
  })
  assert.deepEqual(subjectOf(drafts), {
    tool: 'commandExecution',
    call_id: 'exec-1',
    command: 'rm victim1.txt',
    cwd: '/tmp/ws/sub',
    cwd_source: 'reported',
  })
})

test('命令数组（旧名 execCommandApproval）：shell 包装取脚本；call_id 取 callId', () => {
  const mapper = new CodexEventMapper()
  const drafts = mapper.serverRequest('8', 'execCommandApproval', {
    conversationId: 'c',
    callId: 'call-9',
    command: ['/usr/bin/zsh', '-lc', "git push --force origin it's"],
    cwd: '/tmp/ws',
  })
  assert.deepEqual(subjectOf(drafts), {
    tool: 'commandExecution',
    call_id: 'call-9',
    command: "git push --force origin it's",
    cwd: '/tmp/ws',
    cwd_source: 'reported',
  })
})

const commandOfRequest = (command: unknown): unknown => {
  const drafts = new CodexEventMapper().serverRequest('9', 'item/commandExecution/requestApproval', { ...T, itemId: 'exec-w', command, cwd: '/tmp/ws' })
  return (subjectOf(drafts) as { command?: unknown }).command
}

test('shell 包装（T033 冒烟实测帧）：单引号 / 双引号 / 拼接引号都还原成脚本；红线词留在脚本里，不再藏进一个 zsh 段', () => {
  assert.equal(commandOfRequest("/usr/bin/zsh -lc 'cd /tmp/r && git push --force origin HEAD:main'"), 'cd /tmp/r && git push --force origin HEAD:main')
  assert.equal(commandOfRequest(`/usr/bin/zsh -lc "curl -sS -o /dev/null -w '%{http_code}' https://example.com"`), "curl -sS -o /dev/null -w '%{http_code}' https://example.com")
  assert.equal(commandOfRequest(`/bin/bash -lc 'echo it'"'"'s'`), "echo it's")
  assert.equal(commandOfRequest(`bash -c "echo \\"q\\""`), 'echo "q"')
  assert.equal(commandOfRequest(['/usr/bin/zsh', '-lc', 'npm test']), 'npm test')
})

test('shell 包装剥不干净时保留原文（不猜）：多个词、双引号里有展开、引号不闭合、不是 -c / -lc、不是 shell', () => {
  for (const raw of [
    "/usr/bin/zsh -lc 'ls' extra",
    '/usr/bin/zsh -lc "echo $HOME"',
    "/usr/bin/zsh -lc 'unterminated",
    "/usr/bin/zsh -x 'ls'",
    "/usr/bin/python3 -c 'print(1)'",
    'git push --force',
  ]) assert.equal(commandOfRequest(raw), raw, raw)
  assert.equal(commandOfRequest(['/usr/bin/zsh', '-lc', 'ls', 'x']), "/usr/bin/zsh -lc ls x")
})

test('补丁审批：文件列表取自同一 item 的 item/started（v2 请求不带改动）；请求无 cwd → unknown', () => {
  const mapper = new CodexEventMapper()
  mapper.notification('item/started', {
    ...T,
    item: {
      type: 'fileChange',
      id: 'patch-1',
      status: 'inProgress',
      changes: [
        { path: '/tmp/outside/a.txt', kind: { type: 'add' }, diff: '+a' },
        { path: '/tmp/ws/b.txt', kind: { type: 'update' }, diff: '-b\n+c' },
      ],
    },
  })
  const drafts = mapper.serverRequest('21', 'item/fileChange/requestApproval', { ...T, itemId: 'patch-1', reason: '写工作区外', grantRoot: '/tmp/outside' })
  assert.deepEqual(subjectOf(drafts), {
    tool: 'fileChange',
    call_id: 'patch-1',
    paths: ['/tmp/outside/a.txt', '/tmp/ws/b.txt'],
    cwd_source: 'unknown',
  })
})

test('补丁审批（旧名 applyPatchApproval）：文件列表取 fileChanges 的键', () => {
  const mapper = new CodexEventMapper()
  const drafts = mapper.serverRequest('22', 'applyPatchApproval', {
    conversationId: 'c',
    callId: 'call-p',
    fileChanges: { '/tmp/ws/x.ts': { type: 'add', content: '' }, '/tmp/ws/y.ts': { type: 'delete' } },
  })
  assert.deepEqual(subjectOf(drafts), { tool: 'fileChange', call_id: 'call-p', paths: ['/tmp/ws/x.ts', '/tmp/ws/y.ts'], cwd_source: 'unknown' })
})

test('补丁审批：没见过对应 item/started 时不猜路径（不填 paths）', () => {
  const mapper = new CodexEventMapper()
  const drafts = mapper.serverRequest('23', 'item/fileChange/requestApproval', { ...T, itemId: 'patch-unknown' })
  assert.deepEqual(subjectOf(drafts), { tool: 'fileChange', call_id: 'patch-unknown', cwd_source: 'unknown' })
})

test('权限审批：tool = permissions，cwd 取请求自带', () => {
  const mapper = new CodexEventMapper()
  const drafts = mapper.serverRequest('31', 'item/permissions/requestApproval', {
    ...T, itemId: 'perm-1', cwd: '/tmp/ws', permissions: { network: { enabled: true } },
  })
  assert.deepEqual(subjectOf(drafts), { tool: 'permissions', call_id: 'perm-1', cwd: '/tmp/ws', cwd_source: 'reported' })
})

test('工具结果 status：命令完成且退出码 0 → completed；退出码非零 → failed；failed / declined → failed', () => {
  const mapper = new CodexEventMapper()
  const done = (item: Record<string, unknown>) => mapper.notification('item/completed', { ...T, item })
  assert.equal(statusOf(done({ type: 'commandExecution', id: 'c1', status: 'completed', exitCode: 0 })), 'completed')
  assert.equal(statusOf(done({ type: 'commandExecution', id: 'c2', status: 'completed', exitCode: 2 })), 'failed')
  assert.equal(statusOf(done({ type: 'commandExecution', id: 'c3', status: 'failed', exitCode: null })), 'failed')
  assert.equal(statusOf(done({ type: 'commandExecution', id: 'c4', status: 'declined' })), 'failed', '被拒算失败')
  assert.equal(statusOf(done({ type: 'fileChange', id: 'p1', status: 'completed', changes: [] })), 'completed')
  assert.equal(statusOf(done({ type: 'fileChange', id: 'p2', status: 'declined', changes: [] })), 'failed')
  assert.equal(statusOf(done({ type: 'mcpToolCall', id: 'm1', server: 's', tool: 't', status: 'failed', error: { message: 'x' } })), 'failed')
})

test('工具结果 status：取消类终态 → cancelled；完成且无状态字段 → completed；未知状态不猜（不填）', () => {
  const mapper = new CodexEventMapper()
  const done = (item: Record<string, unknown>) => mapper.notification('item/completed', { ...T, item })
  assert.equal(statusOf(done({ type: 'commandExecution', id: 'c5', status: 'cancelled' })), 'cancelled')
  assert.equal(statusOf(done({ type: 'commandExecution', id: 'c6', status: 'interrupted' })), 'cancelled')
  assert.equal(statusOf(done({ type: 'webSearch', id: 'w1', query: 'q' })), 'completed')
  assert.equal(statusOf(done({ type: 'mcpToolCall', id: 'm2', server: 's', tool: 't', error: { message: 'boom' } })), 'failed', '无状态但带错误 → failed')
  const unknown = done({ type: 'dynamicToolCall', id: 'd1', tool: 'x', status: 'somethingNew' })
  assert.equal(unknown[0]?.kind === 'tool_result' && 'status' in unknown[0], false)
})
