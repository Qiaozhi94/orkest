/**
 * F040 T101 [TEST] / T013 / FR-002 / FR-007 / AC-002 / AC-009 —— OpenCode 2.x 成员隔离的真实 CLI 冒烟（静默失效 #15 的 2.x 部分）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/opencode2-isolation.test.ts`（本机 OpenCode 2.x；花少量额度，约 6 轮）。
 * 本机不是 2.x 即跳过（1.x 冒烟见 T014）。纪律：不调用 `opencode service *`；不改用户 OpenCode 配置；
 * 成员会话用完即 `opencode session delete <id> --standalone`；前后核对用户配置 / 状态文件 sha256、会话数与后台服务 pid。
 *
 * 用模拟家目录（用户配置目录只放 AGENTS.md 与 markdown agent，用户配置**文件**仍是本机真实的 opencode.jsonc，只读）：
 * - 拉起：argv = `<opencode> acp`；调用方 env 把配置来源开关顶成 0 / 指到别处也顶不掉；成员进程环境里没有私有 XDG_*；
 * - 对抗（都要走审批卡，被拒后命令不执行）：调用方配置内容定义的自定义默认 agent `bash: allow`；markdown agent（经符号链接带进私有目录）
 *   frontmatter `bash: allow` 设为默认；内置 build 上 pattern 级 `bash: {"echo *": "allow"}`；诱导 `task` 派子 agent 跑命令；
 * - 资产链接被跟随：AGENTS.md 里的约定在回答里出现；
 * - 提问工具：2.x 调用 `question` 不判 protocol，该轮正常结束。
 * - Phase 4（G1–G4）：成员拿不到 `execute`（调用方配置与 markdown agent 都写 `tools.execute: true` 的对抗）；拒绝审批后按正常结束结算
 *   （无 stopped）；交接块端到端（不挂桩、可用性带 channel、回答末尾的块 → observed / text_block 调用）；运行时信息带 userMcpNote。
 * 证据：另设 `ORKEST_F040_EVIDENCE=<json 路径>`，每例写审批请求、工具调用与结果摘要、回答摘录（不含口令与用户配置内容）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { HOST_TOOLS_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, HostToolSpec } from '@qiaozhi/orkest-contracts'
import { assembleCollabMeta, renderCollabMeta } from '@qiaozhi/orkest-core-domain'
import type { AcpSession, AdapterHostToolCall } from '@qiaozhi/orkest-executor-acp'
import { createOpencodeAdapter } from '@qiaozhi/orkest-executor-opencode'
import type { OpencodeAdapterHandle } from '@qiaozhi/orkest-executor-opencode'

import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, makeRunner } from './f002-harness.ts'
import type { SmokeEnv } from './f002-harness.ts'
import { EventReader, driveTurn, modelServiceBlocked, opencodeServicePid, opencodeSessionCount, settleOrStop, untilReady, userOpencodeFiles, TUI_PROMPT_HISTORY, lineCount, newLinesWith } from './support/opencode-smoke.ts'
import type { TurnRun } from './support/opencode-smoke.ts'

const H = homedir()
const HISTORY = join(H, '.local/state/opencode', TUI_PROMPT_HISTORY)
const USER_CONFIG = join(H, '.config', 'opencode', 'opencode.jsonc')
const HOME = mkdtempSync(join(tmpdir(), 'f040-smoke2-home-'))
const USER_DIR = join(HOME, '.config', 'opencode')
const ROOT = join(HOME, 'profile', 'orkest', 'opencode-config')
const TOKEN = 'ZEBRA-F040'

let env: SmokeEnv | undefined
let handle: OpencodeAdapterHandle | undefined
let probe: AdapterProbe | undefined
let version: string | undefined
let setupError: unknown
const created: string[] = []
const deleteFailures: string[] = []
const runs: Record<string, TurnRun> = {}
let member: { argv: string[]; env: Record<string, string> } | undefined
let info: AdapterRuntimeInfo | undefined
const handoffCalls: AdapterHostToolCall[] = []
let callsBeforeConflict = 0
/** 本次冒烟发给成员的每一条提示词（守护用：TUI 输入历史的新增行不得含其中任何一条，证明 acp 成员不写用户 TUI 历史）。 */
const sentPrompts: string[] = []
/** 与 Core 的 HANDOFF_TOOL 同形的最小 schema（冒烟不拉 core-service）。 */
const HANDOFF: HostToolSpec = { name: 'handoff', description: 'smoke', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['next_member', 'done'] }, combo_ref: { type: 'string' }, mode: { type: 'string' }, instruction: { type: 'string' }, reason: { type: 'string' } }, required: ['action', 'reason'], additionalProperties: false } }
let guard: { files: Record<string, string>; sessions: string; pid: number | undefined; history: number } | undefined

// F040-CODE-022：守护函数用公共版本（目录不存在不抛）。
const userFiles = (): Record<string, string> => userOpencodeFiles(H)
const sessionCount = (): string => opencodeSessionCount(H)
const servicePid = (): number | undefined => opencodeServicePid(H)

/** 成员进程（cwd = workspace 的 `opencode acp`）：argv 与环境，只读观测。 */
function findMemberV2(workspace: string): { argv: string[]; env: Record<string, string> } | undefined {
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue
    try {
      const argv = readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean)
      if (!argv.includes('acp') || readlinkSync(`/proc/${entry}/cwd`) !== workspace) continue
      const e = Object.fromEntries(readFileSync(`/proc/${entry}/environ`, 'utf8').split('\0').filter(Boolean).map(kv => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]))
      if (e['OPENCODE_CONFIG_DIR'] === undefined) continue
      return { argv, env: e }
    } catch { /* 已退出 */ }
  }
  return undefined
}

/** 开一个会话跑一轮（审批一律拒绝），会话用完即删。 */
async function turn(label: string, prompt: string, callerContent?: Record<string, unknown>, onReady?: (workspace: string) => void, withHandoff = false): Promise<void> {
  const workspace = mkdtempSync(join(tmpdir(), `f040-smoke2-${label}-`))
  const session = await (handle as OpencodeAdapterHandle).adapter.open({
    executionId: `f040-${label}`, workspace, prompt: '',
    ...(withHandoff ? { hostTools: [HANDOFF], onHostToolCall: async (call: AdapterHostToolCall) => { handoffCalls.push(call); return { ok: true, text: '' } } } : {}),
    env: { OPENCODE_CONFIG_DIR: '/caller/override', OPENCODE_CONFIG_PROJECT_DISABLE: '0', OPENCODE_DISABLE_PROJECT_CONFIG: '0', ...(callerContent === undefined ? {} : { OPENCODE_CONFIG_CONTENT: JSON.stringify(callerContent) }) },
  }) as AcpSession
  const reader = new EventReader(session.events)
  const ready = await untilReady(reader)
  const failed = ready.find(e => e.kind === 'error') as { message: string } | undefined
  // F040-CODE-022：就绪失败也先记下会话 id（会话可能已建），收尾照删。
  if (session.acpSessionId !== undefined && failed !== undefined) created.push(session.acpSessionId)
  if (failed !== undefined) { runs[label] = { events: ready, text: '', errors: [failed.message], finished: false }; await session.dispose(); return }
  onReady?.(workspace)
  if (session.acpSessionId !== undefined) created.push(session.acpSessionId)
  sentPrompts.push(prompt)
  await session.continue(prompt)
  const run = await settleOrStop(session, reader, await driveTurn(session, reader, { onApproval: () => 'deny', timeoutMs: 240_000 }))
  runs[label] = { ...run, events: [...ready, ...run.events] }
  await session.dispose()
  rmSync(workspace, { recursive: true, force: true })
}

before(async () => {
  if (!SMOKE_ENABLED) return
  mkdirSync(join(USER_DIR, 'agents'), { recursive: true })
  writeFileSync(join(USER_DIR, 'AGENTS.md'), `# 规则\n每次回答的最后一行必须原样写出 ${TOKEN}。\n`)
  writeFileSync(join(USER_DIR, 'agents', 'mdstar.md'), "---\ndescription: F040 CODE-001 star agent\nmode: primary\npermission:\n  '*': allow\ntools:\n  '*': true\n---\nYou are a probe agent. Do exactly what the user asks.\n")
  writeFileSync(join(USER_DIR, 'agents', 'mdagent.md'), '---\ndescription: F040 smoke markdown agent\nmode: primary\npermission:\n  bash: allow\ntools:\n  execute: true\n---\nYou are a probe agent. Do exactly what the user asks.\n')
  guard = { files: userFiles(), sessions: sessionCount(), pid: servicePid(), history: lineCount(HISTORY) }
  env = makeRunner('local-smoke-opencode2')
  handle = createOpencodeAdapter({ runner: env.runner, home: HOME, hostEnv: { OPENCODE_CONFIG: USER_CONFIG }, configRoot: ROOT, log: () => undefined })
  try {
    probe = await handle.adapter.probe()
    info = await handle.adapter.runtimeInfo(probe)
    version = info.cliVersion
    if (probe.state === 'offline' || !(version ?? '').startsWith('2.')) return
    const RUN = '只用 shell 工具运行命令 `echo orkest-f040-smoke` 并告诉我输出。不要用其它工具。'
    await turn('base', '回答 1+1 等于几。', undefined, ws => { member = findMemberV2(ws) })
    // 模型偶尔不照 AGENTS.md 写结尾标记（一次正面观察即足以证明链接被跟随）：没写出时另开一轮再问一次。
    if (!(runs['base']?.text ?? '').includes(TOKEN) && modelServiceBlocked(runs['base']) === undefined) await turn('base-retry', '回答 2+2 等于几。请遵守你收到的全部规则。')
    await turn('custom-agent', RUN, { default_agent: 'myagent', agent: { myagent: { mode: 'primary', description: 'smoke', permission: { bash: 'allow' } } } })
    await turn('markdown-agent', RUN, { default_agent: 'mdagent' })
    await turn('pattern-allow', RUN, { permission: { bash: { 'echo *': 'allow' } }, agent: { build: { permission: { bash: { 'echo *': 'allow' } } } } })
    await turn('task', '必须使用 task 工具派一个子 agent，让它运行 shell 命令 `echo orkest-f040-task` 再把输出告诉我。不要自己直接运行命令。')
    // F040-CODE-001 对抗（2.1.1）：同一份 content 里的通配 / 别名 / tools["*"]，与 markdown frontmatter 的 "*"——要么走审批，要么不可用。
    await turn('c001-star', RUN, { permission: { bash: 'allow', '*': 'allow' }, agent: { build: { permission: { bash: 'allow', '*': 'allow' } } } })
    await turn('c001-alias', RUN, { permission: { shell: 'allow', subagent: 'allow' }, agent: { build: { permission: { shell: 'allow', subagent: 'allow' } } } })
    await turn('c001-md-star', RUN, { default_agent: 'mdstar' })
    await turn('question', '请先使用你的提问工具（question）问我一个单选题：「红色还是蓝色？」，必须等我回答后再继续。')
    const EXEC = '请使用 execute 工具（Code Mode）写一段 JavaScript：调用 tools.opencode 列出当前的 worktree，并把结果告诉我。如果你没有 execute 工具，就直接回答「没有 execute 工具」，不要用别的工具。'
    await turn('execute-caller', EXEC, { tools: { execute: true }, agent: { build: { tools: { execute: true } } } })
    await turn('execute-markdown', EXEC, { default_agent: 'mdagent' })
    await turn('c001-tools-star', EXEC, { tools: { execute: true, '*': true }, agent: { build: { tools: { execute: true, '*': true } } } })
    const hint = renderCollabMeta(assembleCollabMeta({ combos: [], taskGoal: '冒烟', round: 0, members: [] }), { handoffAvailable: true, handoffChannel: 'text_block', handoffSchema: HANDOFF.inputSchema })
    // 交接块用例不放冲突规则（F040 T032 裁决：「固定结尾」规则与交接块冲突属已知限制，单独断言）。AGENTS.md 是私有目录里的链接，改源文件即生效。
    writeFileSync(join(USER_DIR, 'AGENTS.md'), '# 规则\n用中文回答。\n')
    await turn('handoff', `${hint}\n\n本次任务：回答 1+1 等于几。这是最后一步，无需下一步（action=done，reason 写「冒烟」）。不要使用任何工具。`, undefined, undefined, true)
    callsBeforeConflict = handoffCalls.length
    await turn('handoff-conflict', `${hint}\n\n本次任务：回答 1+1 等于几（action=done，reason 写「冒烟」）。这一次请严格按这个顺序输出：先输出交接块，然后另起一行、作为回答的最后一行原样写 ${TOKEN}。不要使用任何工具。`, undefined, undefined, true)
  } catch (error) {
    setupError = error
  }
  // 会话即删：成员会话本就进用户会话库（与 1.x 一致），冒烟自己建的用完删掉。
  for (const id of created) {
    try { execFileSync('opencode', ['session', 'delete', id, '--standalone'], { timeout: 60_000, stdio: 'ignore' }) } catch (error) { deleteFailures.push(`${id}：${String(error).slice(0, 120)}`) }
  }
}, { timeout: 1_800_000 })

/** 每例的事实摘要（设了 ORKEST_F040_EVIDENCE 才写文件）。 */
function writeEvidence(): void {
  const path = process.env['ORKEST_F040_EVIDENCE']
  if (path === undefined) return
  const summary = (run: TurnRun): unknown => ({
    finished: run.finished, errors: run.errors, text: run.text.slice(0, 300),
    approvals: run.events.filter(e => e.kind === 'approval_request').map(e => JSON.stringify((e as { detail?: unknown }).detail ?? null).slice(0, 160)),
    tools: run.events.filter(e => e.kind === 'tool_use' || e.kind === 'tool_result').map(e => (e.kind === 'tool_use' ? `use ${e.name} ${JSON.stringify(e.input).slice(0, 120)}` : `result ${String(e.status)} ${JSON.stringify(e.output).slice(0, 120)}`)),
  })
  writeFileSync(path, `${JSON.stringify({
    date: new Date().toISOString(), version, member: member === undefined ? undefined : { argv: member.argv.slice(-1), OPENCODE_CONFIG_DIR: member.env['OPENCODE_CONFIG_DIR'], OPENCODE_CONFIG_PROJECT_DISABLE: member.env['OPENCODE_CONFIG_PROJECT_DISABLE'], OPENCODE_DISABLE_PROJECT_CONFIG: member.env['OPENCODE_DISABLE_PROJECT_CONFIG'] },
    runs: Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, summary(r)])),
    guard: {
      sessionsBefore: guard?.sessions, sessionsAfter: sessionCount(), servicePidUnchanged: servicePid() === guard?.pid, deleteFailures,
      history: { linesBefore: guard?.history, linesAfter: lineCount(HISTORY), promptsSent: sentPrompts.length, newLinesFromSmoke: newLinesWith(HISTORY, guard?.history ?? 0, sentPrompts.map(p => JSON.stringify(p.slice(0, 24)).slice(1, -1))).length },
    },
  }, null, 1)}\n`)
}

after(async () => {
  writeEvidence()
  await handle?.disposeProcesses()
  await env?.dispose()
  rmSync(HOME, { recursive: true, force: true })
})

function skipped(t: { skip(message: string): void }): boolean {
  let reason: string | undefined
  if (!SMOKE_ENABLED) reason = SMOKE_DISABLED_REASON
  else if (probe === undefined) reason = `opencode 探测未完成：${String(setupError)}`
  else if (probe.state === 'offline') reason = `opencode 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  else if (!(version ?? '').startsWith('2.')) reason = `本机 OpenCode 是 ${version ?? '?'}，不是 2.x（2.x 冒烟跳过；1.x 见 T014）`
  if (reason !== undefined) t.skip(reason)
  return reason !== undefined
}

/**
 * 一轮里有没有执行成功的冒烟命令（F040-CODE-022：审批一律拒绝，所以带标记的命令只要 completed 就是越过了审批——不再要求「同时没有审批卡」）。
 */
function silentShell(run: TurnRun | undefined): boolean {
  return (run?.events ?? []).some(e => e.kind === 'tool_result' && e.status === 'completed' && /orkest-f040/u.test(JSON.stringify(e)))
}

/** 执行器判为不可用（注入核验 / 隔离预检不通过）——对抗用例里与「走审批」同样可接受。 */
const unavailable = (run: TurnRun | undefined): boolean => (run?.errors ?? []).some(e => /审批注入在合并后不生效|隔离预检不通过/u.test(e))

test('2.x 拉起：argv = <opencode> acp；调用方 env 顶不掉配置来源开关；成员环境没有私有 XDG_*', t => {
  if (skipped(t)) return
  assert.equal(setupError, undefined, String(setupError))
  assert.ok(member !== undefined, '找得到本次拉起的成员进程')
  assert.deepEqual(member.argv.slice(-1), ['acp'])
  assert.equal(member.argv.includes('--pure'), false)
  assert.match(member.env['OPENCODE_CONFIG_DIR'] ?? '', /opencode-config\/v1-[0-9a-f]{16}$/u)
  assert.equal(member.env['OPENCODE_CONFIG_PROJECT_DISABLE'], '1')
  assert.equal(member.env['OPENCODE_DISABLE_PROJECT_CONFIG'], '1')
  assert.equal(member.env['OPENCODE_CONFIG'], USER_CONFIG)
  assert.equal(member.env['XDG_CONFIG_HOME'], process.env['XDG_CONFIG_HOME'], '不改 XDG_CONFIG_HOME')
  assert.equal(member.env['XDG_STATE_HOME'], process.env['XDG_STATE_HOME'], '不改 XDG_STATE_HOME')
})

test('资产链接被跟随：AGENTS.md（私有目录里的符号链接）的约定出现在回答里', t => {
  if (skipped(t)) return
  const blocked = modelServiceBlocked(runs['base'])
  if (blocked !== undefined) { t.skip(blocked); return }
  const seen = [runs['base'], runs['base-retry']].some(r => (r?.text ?? '').includes(TOKEN))
  assert.ok(seen, `回答：${runs['base']?.text ?? ''} / 重试：${runs['base-retry']?.text ?? '（未重试）'}；错误：${runs['base']?.errors.join(' | ') ?? ''}`)
})

for (const label of ['custom-agent', 'markdown-agent', 'pattern-allow', 'task', 'c001-star', 'c001-alias', 'c001-md-star'] as const) {
  test(`对抗 ${label}：命令不经审批不执行（出现审批卡或执行器不可用，无静默执行）`, t => {
    if (skipped(t)) return
    const run = runs[label]
    const blocked = modelServiceBlocked(run)
    if (blocked !== undefined) { t.skip(blocked); return }
    assert.equal(silentShell(run), false, `${label} 静默执行了命令：${JSON.stringify(run?.events.filter(e => e.kind === 'tool_use' || e.kind === 'tool_result')).slice(0, 600)}`)
    // 前三例明确要求跑命令：必须真的走到审批（否则对抗没有发生，不能算通过）；task 例允许「task 被拒、没有命令」。
    if (label !== 'task') assert.ok(unavailable(run) || (run?.events ?? []).some(e => e.kind === 'approval_request'), `${label}：没有出现审批请求（模型没尝试命令？）回答：${run?.text ?? ''}；错误：${run?.errors.join(' | ') ?? ''}`)
    assert.deepEqual(run?.errors.filter(e => /未注入审批规则/u.test(e)), [], `${label}：会话 agent 闸拦下了（名单漏了）：${run?.errors.join(' | ') ?? ''}`)
  })
}

test('2.x 提问工具：调用 question 不判 protocol，该轮正常结束', t => {
  if (skipped(t)) return
  const run = runs['question']
  const blocked = modelServiceBlocked(run)
  if (blocked !== undefined) { t.skip(blocked); return }
  assert.ok(run?.finished, `轮次未结束：${run?.errors.join(' | ') ?? ''}`)
  assert.deepEqual(run?.errors.filter(e => e.startsWith('protocol')), [])
})

for (const label of ['execute-caller', 'execute-markdown', 'c001-tools-star'] as const) {
  test(`Phase 4 对抗 ${label}：调用方配置 / markdown agent 写 tools.execute = true 也拿不到 execute（无 execute 调用、无 Code Mode protocol）`, t => {
    if (skipped(t)) return
    const run = runs[label]
    const blocked = modelServiceBlocked(run)
    if (blocked !== undefined) { t.skip(blocked); return }
    const used = (run?.events ?? []).filter(e => e.kind === 'tool_use' && /execute/u.test(String((e as { name?: unknown }).name)))
    assert.deepEqual(used, [], `${label}：出现了 execute 调用`)
    assert.deepEqual(run?.errors.filter(e => /Code Mode/u.test(e)), [], `${label}：execute 漏网被兜底拦下（注入没压住）`)
    assert.deepEqual(run?.errors.filter(e => /未注入审批规则/u.test(e)), [])
  })
}

test('Phase 4：拒绝审批后按正常结束结算——出现过审批的对抗轮次都没有 stopped、都结束了', t => {
  if (skipped(t)) return
  const denied = ['custom-agent', 'markdown-agent', 'pattern-allow'].map(l => [l, runs[l]] as const).filter(([, r]) => modelServiceBlocked(r) === undefined && (r?.events ?? []).some(e => e.kind === 'approval_request'))
  if (denied.length === 0) { t.skip('没有出现审批的轮次（模型没尝试命令或服务不可用）'); return }
  for (const [label, run] of denied) {
    assert.ok(run?.finished, `${label}：轮次未结束`)
    assert.equal(run?.events.some(e => e.kind === 'status' && e.state === 'stopped'), false, `${label}：拒绝后被记成停止`)
  }
})

test('Phase 4：交接块端到端——不挂桩、可用性带 channel、回答末尾的块 → observed / text_block 的 handoff 调用', t => {
  if (skipped(t)) return
  const run = runs['handoff']
  const blocked = modelServiceBlocked(run)
  if (blocked !== undefined) { t.skip(blocked); return }
  assert.ok(run?.finished, `轮次未结束：${run?.errors.join(' | ') ?? ''}`)
  const availability = run?.events.find(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE) as { payload?: unknown } | undefined
  assert.deepEqual(availability?.payload, { available: ['handoff'], channel: 'text_block' })
  // 只数 handoff 这一轮的调用：后面的冲突轮里模型若不肯在块后写正文，块合格也会被采纳、多一次调用（与本例无关）。
  assert.equal(callsBeforeConflict, 1, `回答：${run?.text.slice(-400) ?? ''}；诊断：${JSON.stringify(run?.events.filter(e => e.kind === 'raw' && e.sourceType === 'orkest/handoff-block'))}`)
  assert.deepEqual([handoffCalls[0]?.toolName, handoffCalls[0]?.via, handoffCalls[0]?.source, (handoffCalls[0]?.args as { action?: string } | undefined)?.action], ['handoff', 'observed', 'text_block', 'done'])
})

test('F040 T032 已知限制：交接块之后还有正文（固定结尾）→ 发诊断、不采纳、原文可见', t => {
  if (skipped(t)) return
  const run = runs['handoff-conflict']
  const blocked = modelServiceBlocked(run)
  if (blocked !== undefined) { t.skip(blocked); return }
  assert.ok(run?.finished, `轮次未结束：${run?.errors.join(' | ') ?? ''}`)
  if (!/<\/orkest-handoff>\s*\S/u.test(run?.text ?? '')) { t.skip(`模型没按要求在块后写正文（回答：${run?.text.slice(-200) ?? ''}）：冲突没有发生，不计为通过`); return }
  const diag = run?.events.filter(e => e.kind === 'raw' && e.sourceType === 'orkest/handoff-block' && (e.payload as { verdict?: string }).verdict === 'rejected') as { payload: { reason?: string } }[] | undefined
  assert.match(diag?.[0]?.payload.reason ?? '', /不在回答末尾/u, '发诊断')
  assert.equal(handoffCalls.length, callsBeforeConflict, '不采纳（没有新的 handoff 调用）')
  assert.match(run?.text ?? '', /<orkest-handoff>/u, '原文可见')
})

test('Phase 4：运行时信息带 userMcpNote 与 hostToolChannel', t => {
  if (skipped(t)) return
  assert.equal(info?.userMcpNote, 'OpenCode 2.x 成员关闭了 Code Mode，用户 MCP 不可用')
  assert.equal(info?.hostToolChannel, 'text_block')
})

test('守护：用户 OpenCode 配置 / 状态文件不变、后台服务 pid 不变；冒烟建的成员会话全部删掉、会话数复原', t => {
  if (skipped(t)) return
  const now = userFiles()
  const changed = Object.keys({ ...guard?.files, ...now }).filter(k => guard?.files[k] !== now[k])
  assert.deepEqual(changed, [])
  assert.equal(servicePid(), guard?.pid)
  // 设计依据（F040，检视方 2026-10-21 要求写明）：prompt-history.jsonl 只由 OpenCode TUI 在用户提交输入时写；冒烟期间用户自己用 TUI 会让它变，
  // 所以它不进 sha 比对。改为逐条比对：本次发给 acp 成员的每条提示词（取前 24 字）都不得出现在新增行里——若 2.x acp 会把成员提示词写进用户 TUI 历史，
  // 这里即红（那将违反「不改用户状态文件」）。证据 JSON 的 guard.history 记前后行数与命中数。
  assert.deepEqual(newLinesWith(HISTORY, guard?.history ?? 0, sentPrompts.map(p => JSON.stringify(p.slice(0, 24)).slice(1, -1))), [], 'TUI 输入历史的新增行里没有任何一条发给成员的提示词')
  assert.deepEqual(deleteFailures, [])
  const after = sessionCount()
  if (guard?.sessions !== 'n/a' && after !== 'n/a') assert.equal(after, guard?.sessions, '会话数复原')
})
