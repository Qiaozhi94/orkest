/**
 * F016 T026（`TR-002`；design §5「命令核对」取值表，DQ-001 结论）——按执行器取命令原文与退出码。
 *
 * 结果正文一律先按 JSON 解析；成败只看退出码、不看日志错误标志（OpenCode / zcode 非零退出没有错误标志）。夹具直接读
 * T002 探针的真实会话日志（`spikes/command-evidence-probe/evidence/`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { COMMAND_EVIDENCE_SHAPES, commandEvidenceOf, unwrapShellScript } from '../src/command-evidence.ts'
import type { LoggedToolCall } from '../src/anchor-turn.ts'

interface ProbeFile { readonly toolEvents: readonly { type: string; data: { callId?: string; message?: { toolCallId: string; content: { text: string }[] } } }[]; readonly derived: readonly { calls: LoggedToolCall[] }[] }

/** 探针的锚点轮调用 + 各自第一条 tool/result 正文（与 Core 的 `readExecutionCalls` 同形）。 */
function probeCalls(executor: string): LoggedToolCall[] {
  const file = JSON.parse(readFileSync(new URL(`./fixtures/evidence/command-evidence/${executor}/session-tool-events.json`, import.meta.url), 'utf8')) as ProbeFile[]
  const probe = file[0] as ProbeFile
  const texts = new Map<string, string>()
  for (const e of probe.toolEvents) {
    const m = e.data.message
    if (e.type === 'tool/result' && m !== undefined && !texts.has(m.toolCallId)) texts.set(m.toolCallId, m.content.map(c => c.text).join(''))
  }
  return (probe.derived[0] as { calls: LoggedToolCall[] }).calls.map(c => ({ ...c, ...(texts.has(c.callId) ? { resultText: texts.get(c.callId) as string } : {}) }))
}

const OK = 'echo probe-ok-7f3a'
const FAIL = "sh -c 'echo probe-fail-7f3a >&2; exit 3'"
const DENIED = 'touch probe-denied-7f3a.txt'

// F016 T038：Codex 的真实日志在额度恢复后补跑（actions 为命令原文，退出码在结果正文顶层 exitCode）。
for (const executor of ['claude-code', 'opencode', 'zcode', 'codex'] as const) {
  test(`${executor} 真实日志：命令原文按执行器取；成功 0、非零退出取到 3；不是 shell 的调用不算`, () => {
    const calls = probeCalls(executor)
    const shell = calls.map(c => commandEvidenceOf(executor, c)).filter(x => x !== undefined)
    assert.deepEqual(shell.map(x => x.command), [OK, FAIL, DENIED])
    assert.equal(shell[0]?.exitCode, 0)
    assert.equal(shell[1]?.exitCode, 3, '非零退出：OpenCode / zcode 没有错误标志也要读出 3')
    assert.equal(shell[0]?.output?.includes('probe-ok-7f3a'), true)
    // 被拒：Claude / OpenCode 有拒绝正文（取不到退出码），zcode 没有结果——拒绝以 Core 审批记录为准，不在这里判。
    assert.equal(shell[2]?.exitCode, undefined)
  })
}

test('Claude：isError 为真而无 Exit code 前缀（超时等）→ 取不到退出码；正文不是 JSON → 取不到', () => {
  const call = (resultText: string): LoggedToolCall => ({ callId: 'c', name: 'Bash', argumentsText: JSON.stringify({ command: 'npm test' }), hasSupplement: false, result: 'unsuccessful', resultText })
  assert.equal(commandEvidenceOf('claude-code', call(JSON.stringify({ content: 'Command timed out after 2m', isError: true })))?.exitCode, undefined)
  assert.equal(commandEvidenceOf('claude-code', call(JSON.stringify({ content: 'Exit code 1\nfail', isError: true })))?.exitCode, 1)
  assert.equal(commandEvidenceOf('claude-code', call('plain text'))?.exitCode, undefined)
  assert.equal(commandEvidenceOf('claude-code', { ...call(''), resultText: undefined } as LoggedToolCall)?.exitCode, undefined)
})

test('Codex：单个 unknown 的 action 即原文；否则确定性拆 -lc 包装；拆不出标 legacy；退出码取顶层 exitCode', () => {
  const base = { callId: 'c', name: 'exec_command', hasSupplement: false, result: 'executed' as const, resultText: JSON.stringify({ aggregatedOutput: 'ok', exitCode: 2, status: 'failed' }) }
  const ev = (args: unknown) => commandEvidenceOf('codex', { ...base, argumentsText: JSON.stringify(args) })
  assert.deepEqual(ev({ command: "/usr/bin/zsh -lc 'npm test'", actions: ['npm test'], actionTypes: ['unknown'] }), { command: 'npm test', exitCode: 2, output: 'ok' })
  // 实测形态（evidence/codex/code006-0.162）：已知类型的 action 是有损摘要——`cd x && cat y` 只剩 read「cat y」，不得当原文。
  assert.equal(ev({ command: "/bin/bash -lc 'cd x && cat y'", actions: ['cat y'], actionTypes: ['read'] })?.command, 'cd x && cat y')
  assert.equal(ev({ command: "/bin/bash -lc 'cat a.txt || cat b.txt'", actions: ['cat a.txt', 'cat b.txt'], actionTypes: ['read', 'read'] })?.command, 'cat a.txt || cat b.txt')
  // 适配器追加类型之前（T038）的日志：actions 无类型，一律按包装拆；没有 actions 的更早日志同样。
  assert.equal(ev({ command: "/bin/bash -lc 'rg -n TODO . || true'", actions: ['rg -n TODO .'] })?.command, 'rg -n TODO . || true')
  assert.deepEqual(ev({ command: "/usr/bin/zsh -lc 'npm test'" }), { command: 'npm test', exitCode: 2, output: 'ok' })
  // 拆不出（包装里有会展开 / 转义的写法）：标 legacy，核对记 modified。
  assert.deepEqual(ev({ command: '/bin/bash -lc "echo \\"$HOME\\""', actions: ['echo "$HOME"'], actionTypes: ['read'] }), { command: '/bin/bash -lc "echo \\"$HOME\\""', legacy: true, exitCode: 2, output: 'ok' })
  assert.deepEqual(Object.keys(COMMAND_EVIDENCE_SHAPES).sort(), ['claude-code', 'codex', 'dsh-native', 'opencode', 'zcode'])
  assert.equal(commandEvidenceOf('unknown-cli', { ...base, argumentsText: '{}' }), undefined)
})

interface CodexProbeItem { readonly command: string; readonly commandActions: readonly { type: string; command: string }[]; readonly exitCode: number; readonly status: string }
interface CodexProbeSummary { readonly codexVersion: string; readonly requested: readonly string[]; readonly completed: readonly CodexProbeItem[] }

// F016-CODE-006：真实 codex 0.162 的 commandExecution（spikes/command-evidence-probe/evidence/codex/code006-0.162*/summary.json）。
for (const dir of ['code006-0.162', 'code006-0.162-more']) {
  test(`Codex 真实形态（${dir}）：命令原文与模型要求运行的命令逐字相同——有损的 actions 不当原文`, () => {
    const probe = JSON.parse(readFileSync(new URL(`./fixtures/evidence/command-evidence/codex/${dir}/summary.json`, import.meta.url), 'utf8')) as CodexProbeSummary
    assert.equal(probe.completed.length, probe.requested.length)
    for (const [i, item] of probe.completed.entries()) {
      const resultText = JSON.stringify({ aggregatedOutput: '', exitCode: item.exitCode, status: item.status })
      const call = (args: unknown): LoggedToolCall => ({ callId: `c${String(i)}`, name: 'exec_command', argumentsText: JSON.stringify(args), hasSupplement: false, result: 'executed', resultText })
      const actions = item.commandActions.map(a => a.command)
      // 现在的适配器：actions + actionTypes；T038 的适配器：只有 actions；更早：只有包装后的 command。
      for (const args of [{ command: item.command, cwd: '/w', actions, actionTypes: item.commandActions.map(a => a.type) }, { command: item.command, cwd: '/w', actions }, { command: item.command, cwd: '/w' }]) {
        const ev = commandEvidenceOf('codex', call(args))
        assert.equal(ev?.command, probe.requested[i], `${item.command} · ${JSON.stringify(item.commandActions)}`)
        assert.equal(ev?.legacy, undefined)
        assert.equal(ev?.exitCode, item.exitCode)
      }
    }
  })
}

test('Codex 真实形态（T032 e2e 日志）：包装用双引号与单引号拼接（含 !）也能确定性拆出', () => {
  // spikes/evidence-e2e-probe/evidence/run3-b 的成员会话原文。
  const command = `/bin/bash -lc "pwd; rg --files -g 'AGENTS.md' -g '*lock*' -g '*.md' -g '"'!node_modules'"' -g '"'!.git'"'"`
  const ev = commandEvidenceOf('codex', { callId: 'c', name: 'exec_command', argumentsText: JSON.stringify({ command, actions: ["pwd; rg --files -g 'AGENTS.md' -g '*lock*' -g '*.md' -g '!node_modules' -g '!.git'"] }), hasSupplement: false, result: 'executed' })
  assert.equal(ev?.command, "pwd; rg --files -g 'AGENTS.md' -g '*lock*' -g '*.md' -g '!node_modules' -g '!.git'")
  const grep = commandEvidenceOf('codex', { callId: 'c', name: 'exec_command', argumentsText: JSON.stringify({ command: `/bin/bash -lc 'grep -c "3 failed logins" notes/lock.md'`, actions: ["grep -c '3 failed logins' notes/lock.md"] }), hasSupplement: false, result: 'executed' })
  assert.equal(grep?.command, 'grep -c "3 failed logins" notes/lock.md', 'search 类 action 重新加了引号；包装里是成员实际写的')
})

test('F016-CODE-060：-lc 包装拆解的拒绝分支——不是确定的单个 shell 词（裸空白 / 元字符、双引号里会展开或转义、引号不配对）一律拆不出', () => {
  // 正对照：单引号里什么都是字面值；双引号里没有可展开写法；引号拼接；引号外的安全字符。
  assert.equal(unwrapShellScript("/bin/bash -lc 'a; b | c > d'"), 'a; b | c > d')
  assert.equal(unwrapShellScript('bash -lc "npm test"'), 'npm test')
  assert.equal(unwrapShellScript(`sh -c 'echo '"x"`), 'echo x')
  assert.equal(unwrapShellScript('bash -lc npm-test'), 'npm-test')
  for (const wrapped of [
    'bash -lc npm test', 'bash -lc npm\ttest', // 裸空白：其实不止一个词
    'bash -lc a;b', 'bash -lc a|b', 'bash -lc a>b', 'bash -lc a&b', 'bash -lc $HOME', 'bash -lc *.ts', // 引号外的元字符
    'bash -lc "echo $HOME"', 'bash -lc "echo `id`"', 'bash -lc "echo hi!"', 'bash -lc "a\\b"', // 双引号里会展开 / 转义
    "bash -lc 'unterminated", 'bash -lc "unterminated', // 引号不配对
    'bash -lc a\\ b', // 引号外的反斜杠
  ]) assert.equal(unwrapShellScript(wrapped), undefined, wrapped)
  // 拆不出时 codex 的命令按包装原文、标 legacy（核对不算相等）。
  const ev = commandEvidenceOf('codex', { callId: 'c', name: 'exec_command', argumentsText: JSON.stringify({ command: 'bash -lc "echo $HOME"' }), hasSupplement: false, result: 'executed' })
  assert.deepEqual([ev?.command, ev?.legacy], ['bash -lc "echo $HOME"', true])
})

test('F016-CODE-061：-lc 包装能确定性拆出时以拆解结果为准，不信单个 unknown 的 action；拆不出才退回 unknown 原文', () => {
  const ev = (args: unknown) => commandEvidenceOf('codex', { callId: 'c', name: 'exec_command', argumentsText: JSON.stringify(args), hasSupplement: false, result: 'executed' })
  // unknown action 与包装里的脚本不一致（heredoc / 长脚本等形态无实测证明）：以包装为准。
  assert.equal(ev({ command: "/bin/bash -lc 'npm test -- --grep lock'", actions: ['npm test'], actionTypes: ['unknown'] })?.command, 'npm test -- --grep lock')
  // 包装拆不出：退回单个 unknown 的 action 原文（不标 legacy）。
  const fallback = ev({ command: '/bin/bash -lc "echo $HOME"', actions: ['echo $HOME'], actionTypes: ['unknown'] })
  assert.deepEqual([fallback?.command, fallback?.legacy], ['echo $HOME', undefined])
})

// ---------------------------------------------------------------------------------------------------------------------------
// F041 T021（`FR-010`, `AC-010`；design §4「Event / Trace Contract」）：dsh 原生成员的 bash 命令证据。
// 镜像会话里的形态：`tool/call.name = 'bash'`、`arguments` 是 ACP `rawInput`（`command` 原文）；`tool/result` 正文是 ACP
// `tool_call_update.content` 的 JSON（`[{ type: 'content', content: { type: 'text', text } }]`，executor-shared 会话映射原样序列化）；
// 状态位不论成败都是 completed（#28），成败只看正文**末行**标记，先剥掉工具层截断尾注。真实正文取自 Round 2 R2-7
// （`spikes/dsh-native-member-probe/evidence/round2-doc008-tails-{nojobs,jobs}.json`）。

interface TailsStep { readonly events?: readonly { readonly tool_call?: string; readonly toolCallId?: string; readonly rawInput?: { readonly description: string; readonly command: string }; readonly tool_call_update?: string; readonly text?: string }[] }

/** 镜像会话里一次 bash 调用（executor-shared 会话映射的写法）。 */
function dshCall(command: string, text: string | undefined, result: LoggedToolCall['result'] = 'executed', callId = 'c'): LoggedToolCall {
  return {
    callId, name: 'bash', argumentsText: JSON.stringify({ description: 'd', command }), hasSupplement: false, result,
    ...(text === undefined ? {} : { resultText: JSON.stringify([{ type: 'content', content: { type: 'text', text } }]) }),
  }
}

/** 真实正文（0.2.1 R2-7：`round2-doc008-tails-<nojobs|jobs>`；0.2.2 F052 T030：`f052-tails-<member|jobs>`）：description → 镜像调用。 */
function tails(file: 'nojobs' | 'jobs' | 'f052-member' | 'f052-jobs'): ReadonlyMap<string, LoggedToolCall> {
  const name = file.startsWith('f052-') ? `f052-tails-${file.slice(5)}` : `round2-doc008-tails-${file}`
  const steps = JSON.parse(readFileSync(new URL(`./fixtures/evidence/dsh-native/${name}.json`, import.meta.url), 'utf8')) as TailsStep[]
  const out = new Map<string, LoggedToolCall>()
  for (const step of steps) {
    const events = step.events ?? []
    const call = events.find(e => e.tool_call === 'bash' && e.rawInput !== undefined)
    const update = events.find(e => e.tool_call_update !== undefined)
    if (call?.rawInput !== undefined && update?.text !== undefined) out.set(call.rawInput.description, dshCall(call.rawInput.command, update.text, 'executed', call.toolCallId))
  }
  return out
}

test('F041 T021：dsh 原生真实正文（R2-7，关 tool-jobs）——无标记 0、`[exit code: N]` 取 N、超时 / 信号判失败、沙箱拒绝取末行退出码、截断先剥尾注', () => {
  const calls = tails('nojobs')
  const ev = (d: string) => commandEvidenceOf('dsh-native', calls.get(d) as LoggedToolCall)
  assert.deepEqual([ev('exit0')?.command, ev('exit0')?.exitCode, ev('exit0')?.failure], ['echo ok', 0, undefined])
  assert.equal(ev('exit0')?.output, 'ok\n')
  assert.deepEqual([ev('exit3')?.exitCode, ev('exit3')?.failure], [3, undefined])
  // 关 tool-jobs 后超时：`[timed out after 1500ms]` + `[killed by signal: SIGTERM]`；命令 trap TERM 后 exit 0 也一样标超时。
  for (const d of ['timeout', 'timeout-trap0']) assert.deepEqual([ev(d)?.exitCode, ev(d)?.failure], [undefined, '[killed by signal: SIGTERM]'], d)
  assert.deepEqual([ev('signal')?.exitCode, ev('signal')?.failure], [137, undefined], '命令自己 kill -9 $$ 报 [exit code: 137]')
  assert.deepEqual([ev('sandbox-denied')?.exitCode, ev('sandbox-denied')?.failure], [1, undefined])
  // 截断：退出码标记后面还有一段工具层尾注（圆括号包住的 Omitted … Full formatted result stored at: …）——不剥就成了「无标记 = 0」。
  assert.deepEqual([ev('truncated')?.exitCode, ev('truncated')?.failure], [4, undefined])
})

test('F041 T021：dsh 原生真实正文（R2-7，开 tool-jobs）——超时转后台作业、没有退出码 → 结果未知（不判 0）', () => {
  const calls = tails('jobs')
  for (const d of ['timeout', 'timeout-trap0']) {
    const ev = commandEvidenceOf('dsh-native', calls.get(d) as LoggedToolCall)
    assert.deepEqual([ev?.command === undefined, ev?.exitCode, ev?.failure], [false, undefined, undefined], d)
  }
  assert.equal(commandEvidenceOf('dsh-native', calls.get('exit3') as LoggedToolCall)?.exitCode, 3)
})

test('F041 T021 反例：每种末行标记各一例——超时 / 信号 / 停止 / 沙箱拒绝 / 升级提示判失败，都不判 0', () => {
  const ev = (text: string) => commandEvidenceOf('dsh-native', dshCall('npm test', text))
  // 超时而命令自己 exit 0（无 signal 行）：末行是超时标记。
  assert.deepEqual([ev('start\n[timed out after 1500ms]')?.exitCode, ev('start\n[timed out after 1500ms]')?.failure], [undefined, '[timed out after 1500ms]'])
  assert.deepEqual([ev('x\n[killed by signal: SIGKILL]')?.exitCode, ev('x\n[killed by signal: SIGKILL]')?.failure], [undefined, '[killed by signal: SIGKILL]'])
  // 用户停掉作业（`[stopped: …]`），退出码 0 时没有退出码行。
  assert.deepEqual([ev('x\n[stopped: stopped by the user]')?.exitCode, ev('x\n[stopped: stopped by the user]')?.failure], [undefined, '[stopped: stopped by the user]'])
  // 沙箱拒绝而命令仍 exit 0（拒绝标记 / 升级提示在最后）。
  const denied = '(no output)\n[sandbox: file access denied under workspace-write mode]'
  assert.deepEqual([ev(denied)?.exitCode, ev(denied)?.failure], [undefined, '[sandbox: file access denied under workspace-write mode]'])
  const hint = `${denied}\n[sandbox: escalation available — retry this exact command once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]`
  assert.equal(ev(hint)?.exitCode, undefined)
  assert.match(ev(hint)?.failure ?? '', /^\[sandbox: escalation available/u)
  // 退出码标记不在末行（命令输出里恰好有一行像标记）：按上游末行锚定，不取它。
  assert.deepEqual([ev('[exit code: 3]\nmore output')?.exitCode, ev('[exit code: 3]\nmore output')?.failure], [0, undefined])
})

test('F041 T021 反例（F041-DOC-024）：截断尾注——剥掉后末行有退出码取它；剥掉后没有退出码标记 → 结果未知，不判 0', () => {
  const trailer = '\n\n(Omitted 14392 bytes. Full formatted result stored at: /tmp/dsh-spill-x/s/a-bash.txt. Use read with offset/limit, or grep this path to search within it.)'
  const ev = (text: string) => commandEvidenceOf('dsh-native', dshCall('seq 1 300000', text))
  assert.equal(ev(`1\n2\n[output truncated; full output: /tmp/o.log]\n[exit code: 4]${trailer}`)?.exitCode, 4)
  assert.deepEqual([ev(`1\n2\n[output truncated; full output: /tmp/o.log]${trailer}`)?.exitCode, ev(`1\n2\n[output truncated; full output: /tmp/o.log]${trailer}`)?.failure], [undefined, undefined])
  assert.equal(ev(`x\n[timed out after 9ms]\n[killed by signal: SIGTERM]${trailer}`)?.failure, '[killed by signal: SIGTERM]')
})

test('F041 T021 反例：错误标志为真的结果（中止 / 基础设施失败）、正文不是 ACP 内容数组、没有文本块、没有结果 → 结果未知；非 bash 工具不算', () => {
  assert.equal(commandEvidenceOf('dsh-native', dshCall('sleep 20', 'Error: tool call aborted', 'unsuccessful'))?.exitCode, undefined)
  assert.equal(commandEvidenceOf('dsh-native', dshCall('sleep 20', 'Error: tool call aborted', 'unsuccessful'))?.failure, undefined)
  assert.equal(commandEvidenceOf('dsh-native', { ...dshCall('ls', undefined), resultText: 'ok' })?.exitCode, undefined)
  assert.equal(commandEvidenceOf('dsh-native', { ...dshCall('ls', undefined), resultText: '[]' })?.exitCode, undefined)
  assert.equal(commandEvidenceOf('dsh-native', dshCall('ls', undefined))?.exitCode, undefined)
  assert.equal(commandEvidenceOf('dsh-native', { ...dshCall('ls', 'ok'), name: 'read' }), undefined)
  // 多个文本块按顺序拼接后再判末行。
  const multi: LoggedToolCall = { ...dshCall('npm test', undefined), resultText: JSON.stringify([{ type: 'content', content: { type: 'text', text: 'out\n' } }, { type: 'content', content: { type: 'text', text: '[exit code: 2]' } }]) }
  assert.equal(commandEvidenceOf('dsh-native', multi)?.exitCode, 2)
})

// ---------------------------------------------------------------------------------------------------------------------------
// F052 T030（`FR-008`, `FR-014`, `AC-006`；design §1「命令证据」、§7 第 1 条，#34）：dsh 0.2.2 的 bash 正文。真实正文由
// `spikes/dsh-native-member-probe/f052/capture-tails.ts` 驱动真实 dsh 0.2.2-rc.5（隔离 DSH_HOME、脚本化 provider、Orkest 生成的私有 profile
// 补丁，标准档）采集：`f052-tails-member`（Orkest 的关闭名单，tool-jobs 关）、`f052-tails-jobs`（另把 tool-jobs 打开）；
// `f052-tails-member-session.jsonl` 是同一次 member 运行在私有数据根里的 dsh 会话日志（runtime-context 以 `<system-reminder>` 包裹）。

test('F052 T030：0.2.2 转入后台作业的标记在末行（开 tool-jobs）→ 结果未知，不判退出码 0；同一份日志里退出码 0 / 3 照常', () => {
  const calls = tails('f052-jobs')
  for (const d of ['timeout', 'timeout-trap0']) {
    const call = calls.get(d) as LoggedToolCall
    const text = (JSON.parse(call.resultText as string) as { content: { text: string } }[]).map(b => b.content.text).join('')
    assert.match(text.split('\n').at(-1) ?? '', /^\[still running after \d+ms; moved to background job [^\]]+\]$/u, `${d}：0.2.2 真实正文的末行就是后台作业标记（前提）`)
    const ev = commandEvidenceOf('dsh-native', call)
    assert.deepEqual([ev?.command === undefined, ev?.exitCode, ev?.failure], [false, undefined, undefined], d)
  }
  // 反例：同一份 0.2.2 日志里的普通命令照常判定。
  assert.deepEqual([commandEvidenceOf('dsh-native', calls.get('exit0') as LoggedToolCall)?.exitCode, commandEvidenceOf('dsh-native', calls.get('exit0') as LoggedToolCall)?.failure], [0, undefined])
  assert.equal(commandEvidenceOf('dsh-native', calls.get('exit3') as LoggedToolCall)?.exitCode, 3)
  // 0.2.1 形态（标记在倒数第二行、末行是说明）照旧认作后台作业：同一个读取器两版日志都读。
  assert.equal(commandEvidenceOf('dsh-native', dshCall('npm test', 'x\n[still running after 9ms; moved to background job bash-1]\nplain'))?.exitCode, undefined, '0.2.1 形态（标记 + 说明行）仍按结果未知')
})

/** 同一命令在 0.2.1 与 0.2.2 真实正文上的结论（退出码 / 失败标记 / 未知）。 */
const verdict = (call: LoggedToolCall | undefined): string => {
  const ev = call === undefined ? undefined : commandEvidenceOf('dsh-native', call)
  return ev === undefined ? 'absent' : ev.exitCode !== undefined ? `exit ${String(ev.exitCode)}` : ev.failure !== undefined ? `failed ${ev.failure}` : 'unknown'
}

test('F052 T030（FR-014）：同一组命令在 0.2.1（R2-7）与 0.2.2 真实正文上结论一致——关 tool-jobs 与开 tool-jobs 两种组合', () => {
  const ids = ['exit0', 'exit3', 'timeout', 'timeout-trap0', 'signal', 'sandbox-denied', 'truncated']
  for (const [old, next] of [['nojobs', 'f052-member'], ['jobs', 'f052-jobs']] as const) {
    const a = tails(old)
    const b = tails(next)
    assert.deepEqual(ids.map(d => verdict(b.get(d))), ids.map(d => verdict(a.get(d))), `${old} ↔ ${next}`)
  }
  assert.deepEqual(['exit0', 'exit3', 'timeout', 'truncated'].map(d => verdict(tails('f052-member').get(d))), ['exit 0', 'exit 3', 'failed [killed by signal: SIGTERM]', 'exit 4'])
  assert.deepEqual(['timeout', 'timeout-trap0'].map(d => verdict(tails('f052-jobs').get(d))), ['unknown', 'unknown'])
})

interface DshLogEvent { readonly type: string; readonly data: { readonly turn?: number; readonly callId?: string; readonly name?: string; readonly arguments?: string; readonly message?: { readonly role?: string; readonly toolCallId?: string; readonly isError?: boolean; readonly content?: readonly { type: string; text?: string }[]; readonly source?: { readonly kind?: string } }; readonly source?: { readonly kind?: string } } }

test('F052 T030（FR-014）：0.2.2 的 runtime-context 以 <system-reminder> 包裹，只在成员私有 dsh 会话里、不经 ACP——镜像正文与 dsh 日志的工具结果逐字相同，结论一致', () => {
  const log = readFileSync(new URL('./fixtures/evidence/dsh-native/f052-tails-member-session.jsonl', import.meta.url), 'utf8')
    .split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as DshLogEvent)
  // 前提：夹具确实是 0.2.2 的包裹形态（runtime-context 消息正文以 <system-reminder> 起止，来源 kind = runtime-context）。
  const reminders = log.filter(e => e.type === 'user/message' && (e.data.message?.source?.kind ?? e.data.source?.kind) === 'runtime-context')
  assert.equal(reminders.length >= 1, true, '夹具里有 runtime-context 消息')
  const reminderText = (JSON.stringify(reminders[0]?.data) as string)
  assert.match(reminderText, /<system-reminder>\\nThe following information describes your current session/u)
  // 它不经 ACP：同一次运行的 ACP 记录里没有 system-reminder，镜像会话（由 ACP 更新映射）因此也没有。
  assert.doesNotMatch(readFileSync(new URL('./fixtures/evidence/dsh-native/f052-tails-member.json', import.meta.url), 'utf8'), /system-reminder/u)
  // dsh 日志里每个 bash 的工具结果正文 = ACP 正文（镜像写的就是它）；按镜像写法包成 ACP 内容数组后结论与 ACP 来源相同。
  const acp = tails('f052-member')
  const calls = log.filter(e => e.type === 'tool/call' && e.data.name === 'bash')
  assert.equal(calls.length, 7)
  for (const call of calls) {
    const description = (JSON.parse(call.data.arguments as string) as { description: string }).description
    const result = log.find(e => e.type === 'tool/result' && e.data.message?.toolCallId === call.data.callId)
    const text = (result?.data.message?.content ?? []).filter(b => b.type === 'text').map(b => b.text ?? '').join('')
    const mirrored = acp.get(description) as LoggedToolCall
    assert.equal(JSON.stringify([{ type: 'content', content: { type: 'text', text } }]), mirrored.resultText, `${description}：dsh 日志与 ACP 正文逐字相同`)
    assert.equal(verdict(dshCall(JSON.parse(call.data.arguments as string).command as string, text)), verdict(mirrored), description)
  }
})
