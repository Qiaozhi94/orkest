/**
 * F041 T011 开发中补充（2026-11-10，主会话裁决 3）—— dsh 原生成员审批卡的调用摘要（F018 IR-001）。
 *
 * 真实报文（dsh 0.2.1，`spikes/dsh-native-member-probe/evidence/run6-tool-updates.json` 与上游 `packages/acp/acp/src/index.ts:154-170`）：
 * - `tool_call` 首帧：`{ title: 'bash', kind: 'other', rawInput: { description, command } }`——没有 cwd，`workdir` 只在模型给了时才有；
 * - `session/request_permission`：只有 `toolCall: { toolCallId }`（无 rawInput、无标题、无 locations）。
 * 原先摘要只读请求里的 rawInput，得到 `{ tool: 'bash', cwd_source: 'unknown' }`、没有命令 → Core 判「摘要缺失」，严格档卡写
 * 「来问原因：摘要缺失或目标无法确定」、「记住此规则」置灰。
 *
 * 修正（档案经拉起计划的 `approvalSubjectWorkspace` 开启，其它 ACP 执行器不变）：请求不带入参时取同一 `toolCallId` 首帧的入参；
 * dsh bash 每次在新 shell 里从 `workdir`（相对路径按会话目录解析）或会话目录起跑（上游 `tool-bash` 的 `resolveWorkdir`），所以
 * 没给 `workdir` 时 cwd = 会话目录（= 派工目录，F012 `workspaceOfDispatch`，ACP `session/new` 的 cwd）、`cwd_source = per_command`，
 * 给了即 `reported`；`write` / `edit` 的 `file_path` / `path` 按同一目录解析成绝对路径。
 * 严格档语义不变：摘要齐了，Core 判定的是 `strict`（「CLI 要求」），记住的规则不跳过询问（F018）。F052 起 dsh 原生不再以严格档拉起（会话按标准档开），这里只核摘要与 Core 判定口径。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import type { ApprovalSubject, ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { DEFAULT_RED_LINES, decideApproval, rememberCandidatesOf } from '../../core-domain/src/index.ts'
import { createDshNativeAdapter } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { DSH_PERMISSION_OPTIONS, DSH_SESSION_ID } from './support/dsh-shapes.ts'
import { ACCEPT_GATE, FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'

const box = dshSandbox()
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); box.cleanup() })

/** 起一个严格档成员，按真实顺序送 `tool_call` 首帧 → 只带 toolCallId 的 `request_permission`，取审批请求的摘要。 */
async function subjectsFor(frames: readonly Record<string, unknown>[]): Promise<(ApprovalSubject | undefined)[]> {
  const runner = new FakeDshRunner()
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, gate: ACCEPT_GATE, timeouts: { turnIdleMs: 30_000 } })
  handles.push(handle)
  const session = await handle.adapter.open({ executionId: `exe_${String(handles.length)}`, workspace: box.workspace, prompt: '跑', approvalTier: 'standard' })
  const events: ExecutorEvent[] = drain(session.events)
  const proc = runner.spawns.at(-1)!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1)
  const out: (ApprovalSubject | undefined)[] = []
  for (const [i, frame] of frames.entries()) {
    const toolCallId = `call_179427824928${String(i)}`
    proc.update({ sessionUpdate: 'tool_call', toolCallId, status: 'in_progress', kind: 'other', ...frame }, DSH_SESSION_ID)
    void proc.request('session/request_permission', { sessionId: DSH_SESSION_ID, toolCall: { toolCallId }, options: DSH_PERMISSION_OPTIONS })
    await waitFor(() => events.filter(e => e.kind === 'approval_request').length === i + 1)
    const card = events.filter(e => e.kind === 'approval_request')[i] as unknown as { requestId: string; subject?: ApprovalSubject }
    out.push(card.subject)
    await session.approve({ requestId: card.requestId, decision: 'deny' })
  }
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await session.dispose()
  return out
}

const decide = (subject: ApprovalSubject | undefined, tier: 'strict' | 'standard') =>
  decideApproval({ subject, tier, redLines: DEFAULT_RED_LINES, rules: [], dispatchId: 'dsp_1', workspace: box.workspace })

test('真实 bash 报文（无 cwd、请求只有 toolCallId）：摘要带命令，cwd = 会话目录（per_command）；严格档判 strict 不是摘要缺失，「记住」有候选', async () => {
  // e2e 旅程严格档那一步的同一条命令（printf 不在预置只读命令里，「记住」才有候选；echo 是预置只读，本来就没有可记住的规则）。
  const command = `printf no > ${join(box.workspace, 'denied.txt')}`
  const [subject] = await subjectsFor([{ title: 'bash', rawInput: { description: 'denied', command } }])
  assert.deepEqual(subject, { tool: 'bash', call_id: 'call_1794278249280', command, cwd: box.workspace, cwd_source: 'per_command' })
  const strict = decide(subject, 'strict')
  assert.deepEqual(strict, { decision: 'ask', reason: 'strict' }, '严格档照样来问（记住的规则不跳过），来问原因是「CLI 要求」')
  assert.ok(rememberCandidatesOf(subject as ApprovalSubject).length > 0, '「记住此规则」有候选，不再置灰')
  // 工作区内的相对删除目标可判定（不再落到 target_unknown）。
  const [rm] = await subjectsFor([{ title: 'bash', rawInput: { description: 'clean', command: 'rm -rf build' } }])
  assert.deepEqual(decide(rm, 'standard'), { decision: 'ask', reason: 'no_rule' })
})

test('bash 带 workdir：相对路径按会话目录解析、绝对路径原样，cwd_source = reported', async () => {
  const [rel, abs] = await subjectsFor([
    { title: 'bash', rawInput: { description: 'ls', command: 'ls', workdir: 'sub' } },
    { title: 'bash', rawInput: { description: 'ls', command: 'ls', workdir: '/srv/other' } },
  ])
  assert.equal(rel?.cwd, join(box.workspace, 'sub'))
  assert.equal(rel?.cwd_source, 'reported')
  assert.equal(abs?.cwd, '/srv/other')
  assert.equal(abs?.cwd_source, 'reported')
})

test('真实 write 报文（path / file_path 相对）：paths 解析成会话目录下的绝对路径；绝对路径原样', async () => {
  const [rel, abs] = await subjectsFor([
    { title: 'write', rawInput: { path: 'w.txt', file_path: 'w.txt', content: 'x\n' } },
    { title: 'write', rawInput: { file_path: join(box.workspace, 'allowed.txt'), content: 'ok' } },
  ])
  assert.deepEqual(rel?.paths, [join(box.workspace, 'w.txt')])
  assert.deepEqual(abs?.paths, [join(box.workspace, 'allowed.txt')])
  assert.deepEqual(decide(rel, 'strict'), { decision: 'ask', reason: 'strict' })
  assert.ok(rememberCandidatesOf(rel as ApprovalSubject).length > 0)
})
