/**
 * F041 T024（`AC-002`, `AC-003`, `AC-004`, `AC-005`, `AC-007`, `AC-010`）—— dsh 原生成员的真实宿主冒烟：真实 dsh（F052 起 0.2.2-rc.5；隔离 `DSH_HOME`、
 * 随机端口）+ 真实 Core + **真实 dsh 原生成员**（私有 profile 的 dsh ACP 子进程），模型用脚本化 provider（`e2e/support/fake-llm.ts`，
 * 按提示词里的场景标记回答与调工具；不调真实模型，结果可确定）。经 Web 网关直调 Core 的 Remote 驱动（f018 冒烟夹具）：
 * 派工 / 续派（记得上文）、审批（F052 起严格档不支持：入口 `tier_unsupported`；标准 / 自动档工作区内不问）、`handoff` 出推荐不出审批、停止、
 * 重启接管续派、命令证据形态（真实镜像会话日志 → `commandEvidenceOf('dsh-native')`：退出码 0 / N、超时被杀判失败）。
 *
 * 只在 `ORKEST_SMOKE=1` 时跑（同其它冒烟）。真实 provider 的失败文本（429 / 欠费）拿不到：显式跳过并写明原因（T016b deferred）。
 * 跑真实 provider 的版本见 `dsh-native-real.test.ts`。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { commandEvidenceOf, anchorTurnCalls } from '../../packages/session-log-reader/src/index.ts'
import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { fakeRoute, llmMarker, startFakeLlm } from '../../e2e/support/fake-llm.ts'
import type { FakeLlm } from '../../e2e/support/fake-llm.ts'
import { NATIVE_HIGH, NATIVE_IMPL } from '../../e2e/support/native.ts'
import { callRemote } from '../../e2e/support/remote.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { createTask, pendingRecommendations, runDispatch, sleep } from './support/f018-smoke.ts'
import { sessionEvents } from './support/dsh-native-smoke.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing()

let llm: FakeLlm | undefined
let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined

before(async () => {
  if (SKIP !== undefined) return
  llm = await startFakeLlm()
  dsh = await startDsh({ dshNative: true, nativeRoute: fakeRoute(llm.baseURL) })
  browser = await chromium.launch()
  page = await browser.newPage()
  await page.goto(dsh.url)
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
})
after(async () => {
  await browser?.close()
  await dsh?.stop()
  await llm?.close()
})

const P = (): Page => page as Page
const L = (): FakeLlm => llm as FakeLlm
const workspace = (): string => join((dsh as Dsh).root, 'workspace')
interface ExecutionRow { readonly execution_id: string; readonly dispatch_id: string; readonly observed_state: string; readonly executor_session_id?: string }
const executionsOf = async (roomId: string): Promise<readonly ExecutionRow[]> => (await callRemote<{ executions: readonly ExecutionRow[] }>(P(), 'orkestProjection/roomView', { input: { roomId } })).executions

test('派工 → 续派同一成员：回答可读、记得上文、不换会话（AC-002）', { skip: SKIP, timeout: 300_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 冒烟：派工与续派', 'standard', { projectDir: workspace() })
  L().script('s-first', [{ text: '记住了 FIG-3' }])
  L().script('s-recall', [{ recall: 'FIG-3', yes: '记得 FIG-3', no: 'FORGOT' }])
  const first = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('s-first')} 暗号 FIG-3`, onPending: () => ({ decision: 'deny' }), timeoutMs: 120_000 })
  assert.equal(first.dispatch.state, 'settled', JSON.stringify(first.dispatch))
  assert.match(first.answer, /记住了 FIG-3/u)
  const second = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('s-recall')} 暗号是什么？`, onPending: () => ({ decision: 'deny' }), timeoutMs: 120_000 })
  assert.equal(second.dispatch.state, 'settled')
  assert.match(second.answer, /记得 FIG-3/u, '续派同一会话、记得上文')
  const sessions = new Set((await executionsOf(roomId)).map(e => e.executor_session_id))
  assert.equal(sessions.size, 1, '两次派工同一成员会话')
})

test('审批 · 严格档（F052 FR-011）：dsh 原生不支持严格档——派工入口以 tier_unsupported 拒绝，不建会话、不发给模型', { skip: SKIP, timeout: 300_000 }, async () => {
  const { roomId } = await createTask(P(), 'F052 冒烟：严格档', 'strict', { projectDir: workspace() })
  L().script('s-tier-strict', [{ text: '不该到这里' }])
  const sent = await callRemote<{ code?: string; message?: string }>(P(), 'orkestDispatch/send', {
    input: { roomId, clientMessageId: `strict-${Date.now()}`, body: `${llmMarker('s-tier-strict')} 两步写文件`, mentions: [{ comboRef: NATIVE_IMPL }], mode: 'implement', modeSource: 'user' },
  })
  assert.equal(sent.code, 'tier_unsupported', JSON.stringify(sent))
  assert.match(sent.message ?? '', /严格档依赖的 hook 插件已被 dsh 挪进 experimental/u)
  await sleep(2_000)
  assert.equal(L().requests().filter(r => r.marker === 's-tier-strict').length, 0)
})

for (const tier of ['standard', 'auto'] as const) {
  test(`审批 · ${tier} 档：工作区内 bash / write 不问、照常执行（AC-004）`, { skip: SKIP, timeout: 300_000 }, async () => {
    const { roomId } = await createTask(P(), `F041 冒烟：${tier} 档审批`, tier, { projectDir: workspace() })
    const denied = join(workspace(), `${tier}-denied.txt`)
    const allowed = join(workspace(), `${tier}-allowed.txt`)
    L().script(`s-tier-${tier}`, [
      { tool: '^bash$', args: { description: 'first', command: `echo one > ${denied}` } },
      { tool: '^write$', args: { file_path: allowed, content: 'two' } },
      { text: `${tier} 档做完` },
    ])
    let n = 0
    const run = await runDispatch(P(), {
      roomId, comboRef: NATIVE_IMPL, body: `${llmMarker(`s-tier-${tier}`)} 两步写文件`, timeoutMs: 180_000,
      onPending: () => ({ decision: n++ === 0 ? 'deny' : 'allow' }),
    })
    assert.equal(run.dispatch.state, 'settled', JSON.stringify(run.dispatch))
    assert.equal(run.dispatch.approval_tier_snapshot, tier, '档位冻结在派工上')
    assert.equal(run.pending.length, 0, `${tier} 档工作区内不来问`)
    assert.equal(readFileSync(denied, 'utf8'), 'one\n')
    assert.equal(readFileSync(allowed, 'utf8'), 'two')
  })
}

test('handoff：宿主工具不进审批、出推荐（目标是原生组合）（AC-005，#26）', { skip: SKIP, timeout: 300_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 冒烟：handoff', 'standard', { projectDir: workspace() })
  L().script('s-handoff', [
    { tool: '^mcp__orkest__handoff$', args: { action: 'next_member', combo_ref: NATIVE_HIGH, mode: 'verify', instruction: '请检视', reason: '实现完成' } },
    { text: '交接完' },
  ])
  const run = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('s-handoff')} 做完交给检视`, onPending: () => ({ decision: 'deny' }), timeoutMs: 120_000 })
  assert.equal(run.dispatch.state, 'settled')
  assert.equal(run.pending.length, 0, 'handoff 不出审批卡（F052 起严格档不支持，用标准档）')
  const recs = await pendingRecommendations(P(), roomId)
  assert.equal(recs.length, 1, '落一条推荐')
  assert.equal((recs[0] as { combo_snapshot?: { combo_ref?: string } }).combo_snapshot?.combo_ref, NATIVE_HIGH)
})

test('停止：在跑的一轮 → 执行停在 stopped，进程仍可续派（AC-003）', { skip: SKIP, timeout: 300_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 冒烟：停止', 'standard', { projectDir: workspace() })
  L().script('s-slow', [{ text: `慢。${'很长的输出。'.repeat(100)}`, chunks: 100, delayMs: 300 }])
  L().script('s-after', [{ text: '停止后照常' }])
  const sent = await callRemote<{ dispatches: readonly { dispatch_id: string }[] }>(P(), 'orkestDispatch/send', {
    input: { roomId, clientMessageId: `c-${String(Date.now())}`, body: `${llmMarker('s-slow')} 慢慢写`, mentions: [{ comboRef: NATIVE_IMPL }], mode: 'discuss', modeSource: 'user' },
  })
  const dispatchId = sent.dispatches[0]?.dispatch_id as string
  for (let i = 0; i < 120; i++) {
    if ((await executionsOf(roomId)).some(e => e.dispatch_id === dispatchId && e.observed_state === 'running')) break
    await sleep(500)
  }
  await sleep(1500)
  await callRemote(P(), 'orkestDispatch/stop', { input: { dispatchId } })
  let state = ''
  for (let i = 0; i < 60 && state !== 'stopped'; i++) {
    state = (await executionsOf(roomId)).find(e => e.dispatch_id === dispatchId)?.observed_state ?? ''
    if (state !== 'stopped') await sleep(500)
  }
  assert.equal(state, 'stopped')
  const after = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('s-after')} 继续`, onPending: () => ({ decision: 'deny' }), timeoutMs: 120_000 })
  assert.equal(after.dispatch.state, 'settled')
  assert.match(after.answer, /停止后照常/u)
})

test('命令证据形态：真实镜像会话日志里 bash 的退出码 0 / 3、超时被杀判失败（AC-010，#34）', { skip: SKIP, timeout: 300_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 冒烟：命令证据', 'auto', { projectDir: workspace() })
  L().script('s-cmd', [
    { tool: '^bash$', args: { description: 'ok', command: 'echo ok-f041' } },
    { tool: '^bash$', args: { description: 'fail', command: "sh -c 'echo bad >&2; exit 3'" } },
    { tool: '^bash$', args: { description: 'timeout', command: 'echo start; sleep 6; echo end', timeoutMs: 1500 } },
    { text: '三条命令跑完' },
  ])
  const run = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('s-cmd')} 跑三条命令`, onPending: () => ({ decision: 'allow' }), timeoutMs: 180_000 })
  assert.equal(run.dispatch.state, 'settled')
  const exec = (await executionsOf(roomId)).find(e => e.dispatch_id === run.dispatchId)
  assert.ok(exec?.executor_session_id !== undefined, JSON.stringify(exec))
  const turn = anchorTurnCalls(sessionEvents((dsh as Dsh).root, exec.executor_session_id), exec.execution_id)
  assert.equal(turn.found, true, '镜像会话里有本次执行的锚点（#10）')
  const ev = turn.calls.map(c => commandEvidenceOf('dsh-native', c)).filter(x => x !== undefined)
  assert.deepEqual(ev.map(e => e.command), ['echo ok-f041', "sh -c 'echo bad >&2; exit 3'", 'echo start; sleep 6; echo end'])
  assert.deepEqual(ev.map(e => [e.exitCode, e.failure]), [[0, undefined], [3, undefined], [undefined, '[killed by signal: SIGTERM]']], JSON.stringify(ev))
})

test('重启接管：重启宿主后续派同一成员——续接原会话、记得上文（AC-007）', { skip: SKIP, timeout: 400_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 冒烟：重启接管', 'standard', { projectDir: workspace() })
  L().script('s-pre', [{ text: '记住了 PLUM-9' }])
  L().script('s-post', [{ recall: 'PLUM-9', yes: '重启后记得 PLUM-9', no: 'FORGOT' }])
  await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('s-pre')} 暗号 PLUM-9`, onPending: () => ({ decision: 'deny' }), timeoutMs: 120_000 })
  const before = (await executionsOf(roomId)).map(e => e.executor_session_id)
  await (dsh as Dsh).restart()
  await P().goto((dsh as Dsh).url)
  await P().click('[data-rail-item="task"]', { timeout: 30_000 })
  await P().waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
  const run = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('s-post')} 暗号？`, onPending: () => ({ decision: 'deny' }), timeoutMs: 180_000 })
  assert.equal(run.dispatch.state, 'settled', JSON.stringify(run.dispatch))
  assert.match(run.answer, /重启后记得 PLUM-9/u)
  const after = (await executionsOf(roomId)).map(e => e.executor_session_id)
  assert.equal(new Set(after).size, 1, `续接原会话：${JSON.stringify([before, after])}`)
})

test('真实 provider 的失败文本（429 / 欠费）', { skip: '需要真实 provider 在正常额度下拿不到 429 / 欠费：T016b deferred（用户 2026-11-10：在日用中出现时校准）；认证失败样本已实采（failure-map-real.test.ts）' }, () => {})
