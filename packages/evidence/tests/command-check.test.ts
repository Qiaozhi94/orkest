/**
 * F016 T026（`FR-009`, `TR-002`, `AC-010`；design §5「命令核对」）。
 *
 * 清单每条在锚点轮 shell 调用里找命令原文归一后（去首尾空白、合并连续空白）**完全相等**的调用：审批拒绝（只看 Core 审批记录）→
 * missing（denied）；退出码 0 → passed；非 0 → failed；取不到 → unknown；只有包含它但有增删的调用 → modified；都没有 → missing。
 * 整体：全 passed → pass；有 failed 且无 modified / missing / unknown → fail；有 modified / missing → incomplete；否则 unknown。
 * 日志读不出 / 执行器不在白名单 → unknown。成员自述与结论不一致 → divergent。写 command_checks 与 `check:` 证据链接（只挂在
 * `claim_ids` 声明的主张上），再调 `recordOutcome`：pass → pass；fail → 成员分类（无则 env_error，记录上缺 member_class 即「成员未给分类」）；
 * 其余 → evidence_incomplete。
 * 夹具按白名单内各执行器的真实日志形态（取自 T002 探针）各六种。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { LoggedToolCall } from '@qiaozhi/orkest-session-log-reader'

import { createClaim } from '../src/claims.ts'
import { judgeCommands, runCommandCheck } from '../src/command-check.ts'
import type { CommandCheckCore, ExecutionCallsLike } from '../src/command-check.ts'
import { isRejection } from '../src/runtime.ts'
import { memoryRuntime } from './support/runtime.ts'

type Call = LoggedToolCall & { readonly approval?: 'allowed' | 'denied' }
type Exit = number | 'none'

/** 各执行器真实形态的 shell 调用（形态取自 spikes/command-evidence-probe/evidence/<executor>/session-tool-events.json）。 */
const SHAPE: Record<'claude-code' | 'opencode' | 'zcode' | 'codex' | 'dsh-native', (id: string, command: string, exit: Exit, denied: boolean) => Call> = {
  // F041 T021：镜像会话里 dsh 原生的 bash（R2-7 真实正文形态）：结果正文是 ACP 内容数组；成败只看末行标记；取不到 = 截断尾注后无退出码标记；
  // 被拒：工具 failed（错误标志真），Core 审批记录为准。
  'dsh-native': (id, command, exit, denied) => {
    const text = denied ? 'Error: permission denied' : exit === 'none' ? 'o\n[output truncated; full output: /tmp/o.log]\n\n(Omitted 9 bytes. Full formatted result stored at: /tmp/s/b.txt. Use read with offset/limit, or grep this path to search within it.)' : exit === 0 ? 'o\n' : `o\n[stderr]\nboom\n[exit code: ${String(exit)}]`
    return {
      callId: id, name: 'bash', argumentsText: JSON.stringify({ description: 'd', command }), hasSupplement: false, result: denied ? 'unsuccessful' : 'executed',
      resultText: JSON.stringify([{ type: 'content', content: { type: 'text', text } }]),
      ...(denied ? { approval: 'denied' as const } : {}),
    }
  },
  // T038 真实派工补跑（evidence/codex/）：`command` 是 shell 包装（脚本含单引号时用双引号，F016-CODE-006 实测）；适配器追加 `actions` 与
  // `actionTypes`（这些命令 codex 归为单个 unknown，照录原文）；退出码在结果正文顶层，被拒为 null + declined。
  codex: (id, command, exit, denied) => ({
    callId: id, name: 'exec_command', argumentsText: JSON.stringify({ command: command.includes("'") ? `/bin/bash -lc "${command}"` : `/bin/bash -lc '${command}'`, cwd: '/w', actions: [command], actionTypes: ['unknown'] }),
    hasSupplement: false, result: denied ? 'unknown' : 'executed',
    resultText: JSON.stringify(denied ? { exitCode: null, status: 'declined' } : { aggregatedOutput: 'o\n', ...(exit === 'none' ? {} : { exitCode: exit }), status: exit === 0 ? 'completed' : 'failed' }),
    ...(denied ? { approval: 'denied' as const } : {}),
  }),
  'claude-code': (id, command, exit, denied) => ({
    callId: id, name: 'Bash', argumentsText: JSON.stringify({ command, description: 'd' }), hasSupplement: false, result: exit === 0 ? 'executed' : 'unsuccessful',
    resultText: JSON.stringify(denied ? { content: 'denied by orkest', isError: true } : exit === 'none' ? { content: 'Command timed out', isError: true } : exit === 0 ? { content: 'ok', isError: false } : { content: `Exit code ${String(exit)}\nboom`, isError: true }),
    ...(denied ? { approval: 'denied' as const } : {}),
  }),
  opencode: (id, command, exit, denied) => ({
    callId: id, name: 'bash', argumentsText: JSON.stringify({ cwd: '/w' }), supplement: { command, cwd: '/w' }, hasSupplement: true, result: denied ? 'unsuccessful' : 'executed',
    resultText: JSON.stringify(denied ? { error: 'The user rejected permission to use this specific tool call.' } : { output: 'o\n', metadata: { output: 'o\n', ...(exit === 'none' ? {} : { exit }), truncated: false } }),
    ...(denied ? { approval: 'denied' as const } : {}),
  }),
  zcode: (id, command, exit, denied) => ({
    callId: id, name: 'Bash', argumentsText: JSON.stringify({ command, description: 'd' }), hasSupplement: false, result: denied ? 'unknown' : 'executed',
    ...(denied ? { approval: 'denied' as const } : {
      resultText: JSON.stringify({ success: true, content: 'o', perf: { totalMs: 1, detail: { kind: 'command', command: { ...(exit === 'none' ? {} : { exitCode: exit }), status: exit === 0 ? 'completed' : 'failed' } } } }),
    }),
  }),
}

const PLAN = [
  { command: 'npm test', claim_ids: [] as string[] },
  { command: 'npm run lint' },
  { command: 'npm run build' },
  { command: 'npm run e2e' },
  { command: 'npm run smoke' },
  { command: 'npm run perf' },
]

for (const executor of ['claude-code', 'opencode', 'zcode', 'codex', 'dsh-native'] as const) {
  test(`${executor}：六种结论（passed / failed / modified / missing / unknown / 审批拒绝）`, () => {
    const s = SHAPE[executor]
    const calls: Call[] = [
      s('c1', '  npm   test ', 0, false),
      s('c2', 'npm run lint', 1, false),
      s('c3', 'npm run build -- --force', 0, false),
      // npm run e2e：没有调用 → missing
      s('c5', 'npm run smoke', 'none', false),
      s('c6', 'npm run perf', 0, true),
      s('c7', 'ls', 0, false),
    ]
    const r = judgeCommands({ executorId: executor, found: true, calls }, PLAN)
    assert.deepEqual(r.items.map(i => i.result), ['passed', 'failed', 'modified', 'missing', 'unknown', 'missing'])
    assert.deepEqual([r.items[0]?.call_id, r.items[1]?.exit_code, r.items[2]?.observed, r.items[5]?.denied], ['c1', 1, 'npm run build -- --force', true])
    assert.deepEqual(r.extra_calls.map(c => c.call_id), ['c3', 'c7'], '清单外的调用（含被改写的）列为额外调用')
    assert.equal(r.verdict, 'incomplete')
  })
}

test('整体结论：全通过 pass；只有失败 fail；只有取不到 unknown；日志读不出 / 白名单外 → unknown', () => {
  const s = SHAPE['claude-code']
  const plan = [{ command: 'a' }, { command: 'b' }]
  assert.equal(judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'a', 0, false), s('2', 'b', 0, false)] }, plan).verdict, 'pass')
  assert.equal(judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'a', 0, false), s('2', 'b', 2, false)] }, plan).verdict, 'fail')
  assert.equal(judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'a', 0, false), s('2', 'b', 'none', false)] }, plan).verdict, 'unknown')
  const unreadable = judgeCommands({ executorId: 'claude-code', found: false, calls: [], unreadable: '会话日志不可读' }, plan)
  assert.deepEqual([unreadable.verdict, unreadable.items.map(i => i.result)], ['unknown', ['unknown', 'unknown']])
  assert.equal(judgeCommands({ executorId: 'other-cli', found: true, calls: [] }, plan).verdict, 'unknown', '白名单外的执行器')
  // 同一命令跑了两次：取最后一次（先失败、修好环境后重跑通过）。
  assert.equal(judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'a', 1, false), s('2', 'a', 0, false), s('3', 'b', 0, false)] }, plan).verdict, 'pass')
})

function core(calls: ExecutionCallsLike) {
  const outcomes: unknown[] = []
  const c: CommandCheckCore = { executionCalls: async () => calls, recordOutcome: async input => { outcomes.push(input); return {} } }
  return { c, outcomes }
}

test('runCommandCheck：写 command_checks（按执行幂等）、只给声明的主张挂 check: 证据、按结论调 recordOutcome；成员自述不一致标 divergent', async () => {
  const rt = await memoryRuntime()
  const a = await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'r1' })
  const b = await createClaim(rt, { taskId: 'tsk_1', text: 'B', requestId: 'r2' })
  assert.ok(!isRejection(a) && !isRejection(b))
  const s = SHAPE.opencode
  const plan = [{ command: 'npm test', claim_ids: [a.id] }, { command: 'npm run lint' }]
  const { c, outcomes } = core({ executorId: 'opencode', found: true, calls: [s('1', 'npm test', 1, false), s('2', 'npm run lint', 0, false)] })
  const input = { taskId: 'tsk_1', executionId: 'exe_1', dispatchId: 'dsp_exe', plan, member: { action: 'done' as const } }
  const rec = await runCommandCheck(rt, c, input)
  assert.ok(!isRejection(rec))
  assert.deepEqual([rec.verdict, rec.divergent, rec.member_claimed], ['fail', true, 'pass'], '成员称通过而核对不通过')
  const links = rt.store.list('evidence_links')
  assert.deepEqual(links.map(l => [l.claim_id, l.ref, l.stance, l.origin]), [[a.id, 'check:exe_1', 'refutes', 'execute_check']], '没有 claim_ids 的命令不挂主张')
  // F016-CODE-073：逐条命令结论随结果交给 Core（返工指令渲染「命令 → 退出码 / 未运行 / 被拒」）。
  assert.deepEqual(outcomes, [{
    executionId: 'exe_1', outcome: 'env_error', checkRef: 'check:exe_1',
    detail: [{ command: 'npm test', result: 'failed', exit_code: 1 }, { command: 'npm run lint', result: 'passed', exit_code: 0 }],
  }])
  assert.equal(rec.member_class, undefined, '「成员未给分类」由记录上缺 member_class 呈现（Core 的 recordOutcome 不收说明）')
  await runCommandCheck(rt, c, input)
  assert.equal(outcomes.length, 1, '按执行幂等：已核对不再核对、不重复记结果')
  assert.equal(rt.store.list('command_checks').length, 1)
})

test('runCommandCheck：fail 取成员分类；incomplete / unknown → evidence_incomplete；pass → pass', async () => {
  const s = SHAPE.zcode
  const cases = [
    { calls: [s('1', 'x', 2, false)], member: { action: 'done' as const, failureClass: 'test_error' as const }, expect: 'test_error' },
    { calls: [], member: { action: 'done' as const }, expect: 'evidence_incomplete' },
    { calls: [s('1', 'x', 'none', false)], member: { action: 'done' as const }, expect: 'evidence_incomplete' },
    { calls: [s('1', 'x', 0, false)], member: { action: 'done' as const }, expect: 'pass' },
  ]
  for (const k of cases) {
    const rt = await memoryRuntime()
    const { c, outcomes } = core({ executorId: 'zcode', found: true, calls: k.calls })
    await runCommandCheck(rt, c, { taskId: 'tsk_1', executionId: 'exe_1', dispatchId: 'dsp', plan: [{ command: 'x' }], member: k.member })
    assert.equal((outcomes[0] as { outcome: string }).outcome, k.expect)
  }
})

test('执行派工结算 → 按视图里的冻结清单核对；成员自述取最后一次调用的动作与失败分类；非执行 / 未终态 / 无清单不核对', async () => {
  const { checkSettledExecute } = await import('../src/command-check.ts')
  const rt = await memoryRuntime()
  const s = SHAPE['claude-code']
  const outcomes: unknown[] = []
  const views: Record<string, unknown> = {
    dsp_exe: { dispatchId: 'dsp_exe', taskId: 'tsk_1', mode: 'execute', state: 'settled', latestExecutionId: 'exe_1', commandPlan: [{ command: 'npm test' }] },
    dsp_impl: { dispatchId: 'dsp_impl', taskId: 'tsk_1', mode: 'implement', state: 'settled', latestExecutionId: 'exe_2' },
    dsp_noplan: { dispatchId: 'dsp_noplan', taskId: 'tsk_1', mode: 'execute', state: 'settled', latestExecutionId: 'exe_3' },
  }
  const core = {
    dispatchView: async (id: string) => views[id] as never,
    declaredEvidenceOf: async () => [
      { suggestion_id: 'h1', call_seq: 1, action: 'next_member', verdict: 'rejected', evidence: {} },
      { suggestion_id: 'h2', call_seq: 2, action: 'done', verdict: 'accepted', evidence: { failure_class: { class: 'test_error', reason: '断言写反' } } },
    ] as never,
    executionCalls: async () => ({ executorId: 'claude-code', found: true, calls: [s('1', 'npm test', 1, false)] }),
    recordOutcome: async (input: unknown) => { outcomes.push(input); return {} },
  }
  await checkSettledExecute(rt, core, { dispatch_id: 'dsp_exe', to: 'submitted', at: 'x' })
  assert.equal(outcomes.length, 0, '未终态不核对')
  for (const id of ['dsp_exe', 'dsp_impl', 'dsp_noplan']) await checkSettledExecute(rt, core, { dispatch_id: id, to: 'settled', at: 'x' })
  assert.deepEqual(outcomes, [{ executionId: 'exe_1', outcome: 'test_error', checkRef: 'check:exe_1', detail: [{ command: 'npm test', result: 'failed', exit_code: 1 }] }])
  const rec = rt.store.list('command_checks')[0]
  assert.deepEqual([rec?.verdict, rec?.member_class, rec?.member_claimed, rec?.divergent], ['fail', 'test_error', 'fail', false])
})

test('Codex 重新加引号的命令原文（T032 真实派工）：参数相同即算跑过；双引号里有 $ 的不等价', () => {
  const plan = [{ command: 'grep -c "3 failed logins" notes/lock.md' }, { command: 'echo "$HOME"' }]
  const calls = [SHAPE.codex('c1', "grep -c '3 failed logins' notes/lock.md", 0, false), SHAPE.codex('c2', "echo '$HOME'", 0, false)]
  const r = judgeCommands({ executorId: 'codex', found: true, calls }, plan)
  assert.deepEqual(r.items.map(i => i.result), ['passed', 'missing'])
  assert.deepEqual(r.extra_calls.map(c => c.call_id), ['c2'])
})

test('F016-CODE-006：Codex 有损的 actions（实测 0.162：read / search / listFiles 去掉 || true、管道尾段、把 || 拆开）不得判 passed', () => {
  const call = (id: string, script: string, actions: readonly (readonly [string, string])[]) => ({
    callId: id, name: 'exec_command', hasSupplement: false, result: 'executed' as const,
    argumentsText: JSON.stringify({ command: `/bin/bash -lc '${script}'`, cwd: '/w', actions: actions.map(a => a[1]), actionTypes: actions.map(a => a[0]) }),
    resultText: JSON.stringify({ aggregatedOutput: '', exitCode: 0, status: 'completed' }),
  })
  const calls = [
    call('c1', 'rg -n TODO . || true', [['search', 'rg -n TODO .']]),
    call('c2', 'cat a.txt || cat b.txt', [['read', 'cat a.txt'], ['read', 'cat b.txt']]),
    call('c3', 'ls x | head -3', [['listFiles', 'ls x']]),
  ]
  const r = judgeCommands({ executorId: 'codex', found: true, calls }, [{ command: 'rg -n TODO .' }, { command: 'cat a.txt && cat b.txt' }, { command: 'ls x' }])
  assert.deepEqual(r.items.map(i => i.result), ['modified', 'missing', 'modified'])
  assert.deepEqual(r.items.map(i => i.observed), ['rg -n TODO . || true', undefined, 'ls x | head -3'], 'observed 是实际脚本')
  assert.equal(r.verdict, 'incomplete')
})

test('F016-CODE-005：结果正文被 Core 截断（JSON 解析不了）时，按 Core 从完整正文取的 commandEvidence 判定', () => {
  const big = 'ok\n'.repeat(10_000)
  const full = JSON.stringify({ content: big, isError: false })
  const call = { ...SHAPE['claude-code']('c1', 'npm test', 0, false), resultText: full.slice(0, 16 * 1024), commandEvidence: { command: 'npm test', exitCode: 0, output: big.slice(0, 16 * 1024) } }
  const r = judgeCommands({ executorId: 'claude-code', found: true, calls: [call] }, [{ command: 'npm test' }])
  assert.deepEqual([r.items[0]?.result, r.items[0]?.exit_code, r.verdict], ['passed', 0, 'pass'])
  assert.ok((r.items[0]?.output_excerpt?.length ?? 0) > 0)
})

test('F016-CODE-015：命令里引号外的换行不归一成空格——make check⏎FOO=1 与 make check FOO=1 不相等', () => {
  const s = SHAPE['claude-code']
  const one = judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'make check\nFOO=1', 0, false)] }, [{ command: 'make check FOO=1' }])
  assert.notEqual(one.items[0]?.result, 'passed')
  const two = judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'make check FOO=1', 0, false)] }, [{ command: 'make check\nFOO=1' }])
  assert.notEqual(two.items[0]?.result, 'passed')
  const tabs = judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', ' make\tcheck  FOO=1 ', 0, false)] }, [{ command: 'make check FOO=1' }])
  assert.equal(tabs.items[0]?.result, 'passed', '空格与制表符照旧归一')
})

test('F016-CODE-035：清单重复项不能被同一次调用满足——各要一次调用，不足的记 missing（不借已命中的调用记 modified）', () => {
  const s = SHAPE['claude-code']
  const plan = [{ command: 'npm test' }, { command: 'npm  test' }]
  const once = judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'npm test', 0, false)] }, plan)
  assert.deepEqual([once.items.map(i => [i.result, i.call_id]), once.verdict], [[['passed', '1'], ['missing', undefined]], 'incomplete'])
  const twice = judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'npm test', 0, false), s('2', 'npm test', 0, false)] }, plan)
  assert.deepEqual([twice.items.map(i => [i.result, i.call_id]), twice.verdict], [[['passed', '2'], ['passed', '1']], 'pass'])
})

test('F016-CODE-038：会话日志暂时不可读不落终态记录、不记结果（留给对账重试）；可读后照常核对', async () => {
  const rt = await memoryRuntime()
  const outcomes: unknown[] = []
  let readable = false
  const c: CommandCheckCore = {
    executionCalls: async () => (readable ? { executorId: 'claude-code', found: true, calls: [SHAPE['claude-code']('1', 'npm test', 0, false)] } : { executorId: 'claude-code', found: false, calls: [], unreadable: '会话日志不可读：locked' }),
    recordOutcome: async input => { outcomes.push(input); return {} },
  }
  const input = { taskId: 'tsk_1', executionId: 'exe_1', dispatchId: 'dsp', plan: [{ command: 'npm test' }] }
  const first = await runCommandCheck(rt, c, input)
  assert.ok(isRejection(first))
  assert.deepEqual([rt.store.list('command_checks').length, outcomes.length], [0, 0])
  readable = true
  const second = await runCommandCheck(rt, c, input)
  assert.ok(!isRejection(second))
  assert.equal(second.verdict, 'pass')
  assert.equal(outcomes.length, 1)
})

test('F016-CODE-058：会话日志永久读不出（会话不存在 / 上游拒绝解析）→ 落 unknown 记录、记 evidence_incomplete，实例可继续；暂时读不出仍留给对账', async () => {
  for (const kind of ['not_found', 'rejected'] as const) {
    const rt = await memoryRuntime()
    const a = await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'r1' })
    assert.ok(!isRejection(a))
    const { c, outcomes } = core({ executorId: 'claude-code', found: false, calls: [], unreadable: '会话日志不可读：gone', unreadableKind: kind })
    const rec = await runCommandCheck(rt, c, { taskId: 'tsk_1', executionId: 'exe_1', dispatchId: 'dsp', plan: [{ command: 'npm test', claim_ids: [a.id] }] })
    assert.ok(!isRejection(rec), kind)
    assert.deepEqual([rec.verdict, rec.items.map(i => i.result)], ['unknown', ['unknown']], kind)
    assert.deepEqual(outcomes, [{ executionId: 'exe_1', outcome: 'evidence_incomplete', checkRef: 'check:exe_1', detail: [{ command: 'npm test', result: 'unknown' }] }], kind)
    assert.deepEqual(rt.store.list('evidence_links').map(l => [l.ref, l.stance]), [['check:exe_1', 'supports']], '证据链接照常挂（派生按记录 unknown → ◐ 证据不完整）')
  }
  for (const kind of ['transient', undefined] as const) {
    const rt = await memoryRuntime()
    const { c, outcomes } = core({ executorId: 'claude-code', found: false, calls: [], unreadable: '会话日志不可读：locked', ...(kind === undefined ? {} : { unreadableKind: kind }) })
    const r = await runCommandCheck(rt, c, { taskId: 'tsk_1', executionId: 'exe_1', dispatchId: 'dsp', plan: [{ command: 'npm test' }] })
    assert.ok(isRejection(r) && r.code === 'log_unreadable', String(kind))
    assert.deepEqual([rt.store.list('command_checks').length, outcomes.length], [0, 0], '暂时读不出（或 Core 没给原因）不落记录')
  }
})

test('F016-CODE-073：逐条命令结论随 recordOutcome 交给 Core——退出码、未运行、审批拒绝、改写后的实际命令', async () => {
  const rt = await memoryRuntime()
  const s = SHAPE['claude-code']
  const { c, outcomes } = core({ executorId: 'claude-code', found: true, calls: [s('1', 'npm test', 1, false), s('2', 'rm -rf dist', 'none', true), s('3', 'npm run lint -- --fix', 0, false)] })
  await runCommandCheck(rt, c, { taskId: 'tsk_1', executionId: 'exe_1', dispatchId: 'dsp', plan: [{ command: 'npm test' }, { command: 'rm -rf dist' }, { command: 'npm run lint' }, { command: 'npm run build' }] })
  assert.deepEqual((outcomes[0] as { detail: unknown }).detail, [
    { command: 'npm test', result: 'failed', exit_code: 1 },
    { command: 'rm -rf dist', result: 'missing', denied: true },
    { command: 'npm run lint', result: 'modified', observed: 'npm run lint -- --fix' },
    { command: 'npm run build', result: 'missing' },
  ])
})

test('F016-CODE-059：执行派工 failed 仍核对（供展示）但不报结果；Core 的终局拒绝（precondition_changed / invalid_input）只记 info、不 warn', async () => {
  const { checkSettledExecute, reportOutcome } = await import('../src/command-check.ts')
  const rt = await memoryRuntime()
  const outcomes: unknown[] = []
  const view = { dispatchId: 'dsp_exe', taskId: 'tsk_1', mode: 'execute', state: 'failed', latestExecutionId: 'exe_1', commandPlan: [{ command: 'npm test' }] }
  const api = {
    dispatchView: async () => view as never,
    declaredEvidenceOf: async () => [] as never,
    executionCalls: async () => ({ executorId: 'claude-code', found: true, calls: [SHAPE['claude-code']('1', 'npm test', 1, false)] }),
    recordOutcome: async (input: unknown) => { outcomes.push(input); return { ok: false, code: 'precondition_changed', message: '派工未正常结算' } },
  }
  await checkSettledExecute(rt, api, { dispatch_id: 'dsp_exe', to: 'failed', at: 'x' })
  assert.equal(rt.store.list('command_checks')[0]?.verdict, 'fail', 'failed 的执行派工照常核对、落记录')
  assert.deepEqual(outcomes, [], 'failed 的执行派工不报结果（Core 只收已结算的派工）')
  const rec = rt.store.list('command_checks')[0]!
  for (const code of ['precondition_changed', 'invalid_input']) {
    await reportOutcome(rt, { recordOutcome: async () => ({ ok: false, code, message: 'x' }) }, rec)
  }
  assert.deepEqual(rt.warnings, [], '终局拒绝不 warn「留待启动对账补记」')
  await reportOutcome(rt, { recordOutcome: async () => ({ ok: false, code: 'not_ready', message: '关停中' }) }, rec)
  assert.equal(rt.warnings.length, 1, '暂时拒绝仍 warn，留给对账')
})

test('F016-CODE-036：modified 只认「包含清单命令」或「按词的真前缀（至少两词）」——任意短调用不算改写', () => {
  const s = SHAPE['claude-code']
  const r = judgeCommands({ executorId: 'claude-code', found: true, calls: [s('1', 'ls', 0, false), s('2', 'npm', 0, false), s('3', 'npm test', 0, false)] }, [
    { command: 'npm run lint' },
    { command: 'npm test -- --coverage' },
    { command: 'git status' },
  ])
  assert.deepEqual(r.items.map(i => [i.result, i.observed]), [['missing', undefined], ['modified', 'npm test'], ['missing', undefined]])
})

test('F041 T021：dsh 原生超时 / 信号 / 沙箱拒绝（无退出码但末行标记确定失败）→ failed、不带 exit_code；整体 fail，不是 unknown', () => {
  const call = (id: string, command: string, text: string): Call => ({
    callId: id, name: 'bash', argumentsText: JSON.stringify({ description: 'd', command }), hasSupplement: false, result: 'executed',
    resultText: JSON.stringify([{ type: 'content', content: { type: 'text', text } }]),
  })
  const r = judgeCommands({ executorId: 'dsh-native', found: true, calls: [
    call('c1', 'npm test', 'start\n[timed out after 1500ms]\n[killed by signal: SIGTERM]'),
    call('c2', 'npm run lint', '(no output)\n[sandbox: file access denied under workspace-write mode]'),
  ] }, [{ command: 'npm test' }, { command: 'npm run lint' }])
  assert.deepEqual(r.items.map(i => [i.result, i.exit_code]), [['failed', undefined], ['failed', undefined]])
  assert.match(r.items[0]?.output_excerpt ?? '', /\[killed by signal: SIGTERM\]/u, '摘录里留着标记，界面看得到为什么失败')
  assert.equal(r.verdict, 'fail')
})
