/**
 * F041 T024 真实 provider 版（用户 2026-11-10 追加）：opendesign-go 订阅的 `deepseek-v4.1-flash`、深度 max。脚本化 provider 版见
 * `dsh-native.test.ts`（结果可确定），两版都保留。真实模型回答不确定，断言只落在结构上：出了回答、文件确实被写 / 没被写、审批来问 /
 * 不来问、推荐出现、命令证据取到退出码、续派与重启后用约定暗号验证记得上文；协调调用以带 max 深度的原生载体完成。
 * 允许有限次重试，次数写进 `ORKEST_E2E_SHOTS`（缺省系统临时目录）下的 `real-smoke-retries.json`，不靠重试掩盖失败。
 *
 * 隔离：`e2e/support/real-home.ts`（第一个 import）建本次专用 `DSH_HOME`、key 写进其 `.credentials.yaml`（0600），结束删掉整个 home。
 * 只在 `ORKEST_SMOKE=1` 且有 `OPENDESIGN_GO_API_KEY`（with-opendesign-key.sh 提供）时跑，否则显式跳过并写明原因。
 */
import { cleanupRealHome, REAL_HOME } from '../../e2e/support/real-home.ts'

import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { anchorTurnCalls, commandEvidenceOf } from '../../packages/session-log-reader/src/index.ts'
import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { REAL_MODEL, REAL_PROVIDER, REAL_ROUTE, REAL_SKIP } from '../../e2e/support/fake-llm.ts'
import { callRemote } from '../../e2e/support/remote.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { createTask, pendingRecommendations, runDispatch } from './support/f018-smoke.ts'
import { sessionEvents } from './support/dsh-native-smoke.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : REAL_SKIP ?? e2eBuildMissing()
const MAX = `dsh-native//${REAL_PROVIDER}%2F${REAL_MODEL}/max`
const LOW = `dsh-native//${REAL_PROVIDER}%2F${REAL_MODEL}/low`
const SHOTS = process.env.ORKEST_E2E_SHOTS ?? join(tmpdir(), 'f041-journey')
const retries: Record<string, number> = {}

let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined

before(async () => {
  if (SKIP !== undefined || REAL_HOME === undefined) return
  dsh = await startDsh({ dshNative: true, nativeRoute: REAL_ROUTE })
  browser = await chromium.launch()
  page = await browser.newPage()
  await open()
})
after(async () => {
  await browser?.close()
  await dsh?.stop()
  mkdirSync(SHOTS, { recursive: true })
  writeFileSync(join(SHOTS, 'real-smoke-retries.json'), `${JSON.stringify(retries, null, 2)}\n`)
  cleanupRealHome()
})

async function open(): Promise<void> {
  await P().goto((dsh as Dsh).url)
  await P().click('[data-rail-item="task"]', { timeout: 30_000 })
  await P().waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
}
const P = (): Page => page as Page
const workspace = (): string => join((dsh as Dsh).root, 'workspace')
const deny = () => ({ decision: 'deny' as const })
async function attempt<T>(name: string, times: number, fn: (n: number) => Promise<T>): Promise<T> {
  let last: unknown
  for (let n = 0; n < times; n++) {
    try { return await fn(n) } catch (error) { last = error; retries[name] = n + 1 }
  }
  throw last
}
interface ExecutionRow { readonly execution_id: string; readonly dispatch_id: string; readonly executor_session_id?: string }
const executionsOf = async (roomId: string): Promise<readonly ExecutionRow[]> => (await callRemote<{ executions: readonly ExecutionRow[] }>(P(), 'orkestProjection/roomView', { input: { roomId } })).executions

const secret = `MAPLE-${String(Date.now() % 10_000)}`
let recallRoom = ''

test('真实 provider：派工出了回答 → 续派用暗号验证记得上文（AC-002）', { skip: SKIP, timeout: 1_800_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 真实冒烟：派工与续派', 'standard', { projectDir: workspace() })
  recallRoom = roomId
  const first = await runDispatch(P(), { roomId, comboRef: MAX, body: `请记住暗号 ${secret}，然后只回答「记住了」。`, onPending: deny, timeoutMs: 600_000 })
  assert.equal(first.dispatch.state, 'settled', JSON.stringify(first.dispatch))
  assert.ok(first.answer.length > 2, '出了回答')
  await attempt('recall', 2, async () => {
    const second = await runDispatch(P(), { roomId, comboRef: MAX, body: '我让你记住的暗号是什么？只回答暗号本身。', onPending: deny, timeoutMs: 600_000 })
    assert.equal(second.dispatch.state, 'settled')
    assert.match(second.answer, new RegExp(secret, 'u'))
  })
})

for (const tier of ['standard', 'auto'] as const) {
  test(`真实 provider · ${tier} 档：bash 写工作区文件不问、写了（AC-004；F052 起严格档不支持，见 dsh-native.test.ts 的入口拒绝用例）`, { skip: SKIP, timeout: 1_800_000 }, async () => {
    const { roomId } = await createTask(P(), `F041 真实冒烟：${tier} 档`, tier, { projectDir: workspace() })
    await attempt(`tier-${tier}`, 3, async n => {
      const file = join(workspace(), `real-${tier}-${String(n)}.txt`)
      const run = await runDispatch(P(), { roomId, comboRef: MAX, body: `请用 bash 工具执行这条命令（不要用别的工具、不要改命令）：echo ${tier} > ${file}`, onPending: deny, timeoutMs: 600_000 })
      assert.notEqual(run.dispatch.state, 'unknown')
      assert.equal(run.pending.length, 0, `${tier} 档工作区内不来问`)
      assert.ok(existsSync(file), '文件写了')
    })
  })
}

test('真实 provider：handoff 出推荐、不进审批（AC-005）', { skip: SKIP, timeout: 1_800_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 真实冒烟：handoff', 'standard', { projectDir: workspace() })
  await attempt('handoff', 3, async () => {
    const run = await runDispatch(P(), {
      roomId, comboRef: MAX, onPending: deny, timeoutMs: 600_000,
      body: `不用改任何文件。请**直接调用 handoff 工具**：action="next_member"，mode="verify"，combo_ref="${LOW}"，instruction="请检视当前目录"，reason="交给检视"。调用后回答「已交接」。`,
    })
    assert.equal(run.pending.filter(p => p.subject?.tool?.includes('handoff') === true).length, 0, 'handoff 不出审批')
    const recs = await pendingRecommendations(P(), roomId, 30_000)
    assert.ok(recs.length >= 1, '推荐出现')
  })
})

test('真实 provider：命令证据——真实镜像会话里 bash 的退出码取得到（0 / 非 0）（AC-010）', { skip: SKIP, timeout: 1_800_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 真实冒烟：命令证据', 'auto', { projectDir: workspace() })
  await attempt('command-evidence', 3, async () => {
    const run = await runDispatch(P(), {
      roomId, comboRef: MAX, onPending: () => ({ decision: 'allow' }), timeoutMs: 600_000,
      body: "请用 bash 工具依次执行这两条命令，每条单独调用一次 bash、命令原样不要改：第一条 `echo ok-real-f041`，第二条 `sh -c 'exit 3'`。执行完回答「好了」。",
    })
    const exec = (await executionsOf(roomId)).find(e => e.dispatch_id === run.dispatchId)
    assert.ok(exec?.executor_session_id !== undefined)
    const turn = anchorTurnCalls(sessionEvents((dsh as Dsh).root, exec.executor_session_id), exec.execution_id)
    const ev = turn.calls.map(c => commandEvidenceOf('dsh-native', c)).filter(x => x !== undefined)
    const ok = ev.find(e => e.command?.includes('echo ok-real-f041') === true)
    const fail = ev.find(e => e.command?.includes('exit 3') === true)
    assert.equal(ok?.exitCode, 0, JSON.stringify(ev.map(e => [e.command, e.exitCode, e.failure])))
    assert.equal(fail?.exitCode, 3)
  })
})

test('真实 provider：协调调用以带 max 深度的原生载体完成（T009b）', { skip: SKIP, timeout: 900_000 }, async () => {
  const { roomId } = await createTask(P(), 'F041 真实冒烟：协调载体 max', 'standard', { projectDir: workspace() })
  const set = await callRemote<{ ok?: boolean; coordinator_combo_ref?: string }>(P(), 'orkestCoordinator/setRoomCarrier', { input: { roomId, comboRef: MAX } })
  assert.equal(set.ok === false, false, JSON.stringify(set))
  const call = await callRemote<{ ok?: boolean; outcome?: string; carrier_combo_ref?: string; failure_reason?: string }>(P(), 'orkestCoordinator/askCoordinator', { input: { roomId, reason: 'user_asked', idempotencyKey: randomUUID() } }, { timeoutMs: 600_000 })
  assert.equal(call.ok === false, false, JSON.stringify(call))
  assert.equal(call.carrier_combo_ref, MAX)
  assert.notEqual(call.outcome, 'failed', JSON.stringify(call))
})

test('真实 provider：协调调用用量里的 reasoning tokens', { skip: 'Orkest 不记录协调调用的用量（llm-carrier 只取 tool-call 块，finish 块的 usage 不落盘）：观察不到，不断言；深度下发由 llm-carrier 单测锁住（T009b）' }, () => {})

test('真实 provider：重启接管后续派——续接原会话、用暗号验证记得上文（AC-007）', { skip: SKIP, timeout: 1_800_000 }, async () => {
  assert.notEqual(recallRoom, '', '前提：第一条用例建过会话')
  const before = new Set((await executionsOf(recallRoom)).map(e => e.executor_session_id))
  await (dsh as Dsh).restart()
  await open()
  await attempt('restart-recall', 2, async () => {
    const run = await runDispatch(P(), { roomId: recallRoom, comboRef: MAX, body: '重启后再问：我让你记住的暗号是什么？只回答暗号本身。', onPending: deny, timeoutMs: 600_000 })
    assert.equal(run.dispatch.state, 'settled', JSON.stringify(run.dispatch))
    assert.match(run.answer, new RegExp(secret, 'u'))
  })
  const after = new Set((await executionsOf(recallRoom)).map(e => e.executor_session_id))
  assert.deepEqual([...after], [...before], '续接原会话')
})
