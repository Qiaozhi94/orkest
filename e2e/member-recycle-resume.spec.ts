/**
 * F014 T103（US-003；AC-011 / AC-012）—— 空闲回收旅程。阈值 1 分钟（`idleRecycleMinutes`），扫描 60 秒一次：
 * 第一次扫描看到空闲才开始计时，所以从一轮结束到回收最长约 2 分钟（给足等待）。
 *
 * 替身的回收动词对齐 `ExecutorSession.recycle`；e2e-full 的成员拉真实 `sleep` 进程（带成员标记），内存读数与「进程已退出」有据可查。
 * 同一次等待里并排验证：`resume = false` 不回收、有待答审批不回收、进程拒绝退出不标已回收。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Locator, Page } from 'playwright'

import { lastDispatch, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { backToTasks, openDiagnostics, openRuntime, openTab } from './support/runtime.ts'

const RECYCLE_WAIT_MS = 170_000

const env = useEnv({
  executorSharedConfig: { idleRecycleMinutes: 1 },
  control: {
    realProcess: ['e2e-full'],
    // e2e-maxed：探测 resume = false（如 zcode）。
    probeCaps: { 'e2e-maxed': { resume: false } },
    // e2e-limited：先拒绝退出（下个周期重试），后面的竞态用例撤掉。
    recycleRefuses: { 'e2e-limited': '替身：进程拒绝退出' },
  },
})

const sessionOf = async (row: Locator): Promise<string> => {
  const m = /会话=(\S+)/u.exec(await row.locator('[data-answer="complete"]').innerText())
  if (m === null) throw new Error(`回答里没有会话 id：${await row.innerText()}`)
  return m[1] as string
}

/** 给同一成员续派（@ 已有成员），等到回答或失败。 */
async function continueMember(page: Page, memberText: string, body: string): Promise<Locator> {
  const before = await page.locator('[data-dispatch-row]').count()
  // 实现之后默认行为是检视（冷启动新成员）；这里测同一成员续派，显式选「实现」。
  await pickMode(page, 'implement')
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]', { hasText: memberText }).first().click()
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 10_000 })
  const row = lastDispatch(page)
  await row.locator('[data-answer="complete"], [data-answer="unavailable"], [data-answer="failed"], [data-dispatch-failure]').first().waitFor({ timeout: 60_000 })
  return row
}

const memberRow = (page: Page, sessionState?: string): Locator => page.locator(`[data-runtime-table="members"] [data-member-process]${sessionState === undefined ? '' : `[data-member-state="${sessionState}"]`}`)

const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** 同一页里等某 tab 的成员进程区出现指定状态的行。 */
async function waitMemberState(page: Page, executorId: string, state: string, timeout: number): Promise<void> {
  await openTab(page, executorId)
  await openDiagnostics(page)
  await page.waitForFunction(
    ({ state }) => document.querySelector(`[data-runtime-table="members"] [data-member-process][data-member-state="${state}"]`) !== null,
    { state },
    { timeout, polling: 500 },
  )
}

/** 回收用例各会话的结果，给后面的用例接着看。 */
const shared: { page?: Page } = {}

test('J3 / AC-011 / AC-012：空闲达阈值后进程被回收、会话保留，运行时显示已回收；续派续接同一 CLI 会话、不换新会话；resume = false / 有待答审批 / 拒绝退出都不标已回收', { skip: SKIP, timeout: 360_000 }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  shared.page = page

  // 并排的对照：不回收的两种（resume = false、有待答审批）与拒绝退出。
  await newTask(page, '回收：不能续接')
  await send(page, '[echo-session] 读一下', ['c:e2e-maxed'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await newTask(page, '回收：待答审批')
  await send(page, '[approval] 删目录', ['c:e2e-full'])
  await page.locator('[data-approval-card][data-approval-status="pending"]:not([data-approval-deciding])').waitFor({ timeout: 20_000 })
  await newTask(page, '回收：拒绝退出')
  await send(page, '[echo-session] 读一下', ['c:e2e-limited'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })

  // 主线。
  await newTask(page, '回收：主线')
  await send(page, '[echo-session] 第一轮', ['c:e2e-full'])
  const first = lastDispatch(page)
  await first.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const session = await sessionOf(first)
  const firstAnswer = await first.locator('[data-answer="complete"]').innerText()

  await openRuntime(page)
  await openTab(page, 'e2e-full')
  await openDiagnostics(page)
  assert.match(await page.locator('[data-adapter-page="e2e-full"]').innerText(), /空闲 1 分钟后回收进程，再派时续接原会话/, '写明阈值')
  await page.waitForFunction(() => document.querySelector('[data-runtime-table="members"] [data-member-process][data-member-state="idle"]') !== null, undefined, { timeout: 40_000 })
  const idle = memberRow(page, 'idle').first()
  assert.match(await idle.locator('td').nth(2).innerText(), /空闲/)
  // Linux 读得到带成员标记的进程内存（读不出才写「读不出」，不写 0）。
  await page.waitForFunction(() => /\d+(\.\d+)? (KB|MB|GB)/.test(document.querySelector('[data-member-process][data-member-state="idle"] [data-member-memory]')?.textContent ?? ''), undefined, { timeout: 40_000 })
  const pid = dsh.fakeEvents().find(e => e.ev === 'open' && e.sessionId === session)?.pid
  assert.ok(typeof pid === 'number' && pidAlive(pid), '回收前进程在')

  await waitMemberState(page, 'e2e-full', 'recycled', RECYCLE_WAIT_MS)
  const recycled = memberRow(page, 'recycled').first()
  assert.match(await recycled.locator('td').nth(2).innerText(), /已回收/)
  assert.equal(await recycled.locator('[data-member-memory]').innerText(), '—', '已回收的内存写 —')
  assert.ok(!pidAlive(pid), '进程真的退出了')
  await openTab(page, 'overview')
  const machineDiagnostics = page.locator('[data-runtime-machine-diagnostics]')
  await machineDiagnostics.locator('summary').click()
  const meta = await machineDiagnostics.innerText()
  assert.match(meta, /已回收 1/, '机器读数汇总已回收')
  assert.match(dsh.log(), /成员进程回收：.* · e2e-full · 空闲 \d+ 分钟 → 已回收/, 'TR-001：写一行共享层日志')

  // 对照：resume = false 不回收，运行时写明。
  await openTab(page, 'e2e-maxed')
  await openDiagnostics(page)
  assert.equal(await page.locator('[data-runtime-table="members"] [data-member-memory]').first().innerText(), '读不出', '替身这位没有真实进程：读不出写「读不出」，不写 0')
  assert.match(await page.locator('[data-process-no-resume]').innerText(), /该执行器不能续接，空闲进程不回收/)
  assert.equal(await page.locator('[data-runtime-table="members"] [data-member-state="recycled"]').count(), 0, 'resume = false 不回收')
  assert.equal(dsh.fakeEvents().filter(e => e.ev === 'recycle-start' && e.executorId === 'e2e-maxed').length, 0)
  // 对照：有待答审批的会话没被回收。
  await openTab(page, 'e2e-full')
  const running = await page.locator('[data-runtime-table="members"] [data-member-process][data-member-state="running"]').count()
  assert.equal(running, 1, '等审批的成员进程不回收')
  // 对照：拒绝退出不标已回收，下个周期重试（spec 边界场景）。
  await openTab(page, 'e2e-limited')
  assert.ok(dsh.fakeEvents().some(e => e.ev === 'recycle-refused' && e.executorId === 'e2e-limited'), '拒绝退出已发生')
  assert.equal(await page.locator('[data-runtime-table="members"] [data-member-state="recycled"]').count(), 0, '进程拒绝退出不标已回收')

  // AC-012：概览的进程数 = 各 adapter 页「运行中 + 空闲」的行数（已回收另计）。
  let live = 0
  let gone = 0
  for (const id of ['e2e-maxed', 'e2e-limited', 'e2e-full']) {
    await openTab(page, id)
    live += await page.locator('[data-runtime-table="members"] [data-member-process]:not([data-member-state="recycled"])').count()
    gone += await page.locator('[data-runtime-table="members"] [data-member-process][data-member-state="recycled"]').count()
  }
  await openTab(page, 'overview')
  await machineDiagnostics.locator('summary').click()
  const readout = await machineDiagnostics.innerText()
  assert.match(readout, new RegExp(`成员进程 ${String(live)}\\b`), `概览进程数 = 列表：${readout}`)
  assert.match(readout, new RegExp(`已回收 ${String(gone)}`), `已回收另计：${readout}`)

  // 再派给同一成员：Room 记录不变，续接同一 CLI 会话。
  await backToTasks(page)
  await page.click('[data-task-row]:has-text("回收：主线")')
  await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 15_000 })
  assert.equal(await page.locator('[data-dispatch-row]').first().locator('[data-answer="complete"]').innerText(), firstAnswer, '回收不改 Room 的记录与历史')
  const second = await continueMember(page, 'full', '[echo-session] 第二轮')
  assert.equal(await second.locator('[data-session-rotated]').count(), 0, '不出现「换了新会话」')
  assert.equal(await sessionOf(second), session, '续接原 CLI 会话')
  const opens = dsh.fakeEvents().filter(e => e.ev === 'open' && e.sessionId === session)
  assert.equal(opens.length, 2, '回收后复活一次：同一 CLI 会话共拉起两次')
  assert.equal(opens[1]?.resume, session, '复活按原 CLI 会话续接')
  assert.equal(opens[1]?.live, 1, '同一会话同一时刻至多一个进程')

  await openRuntime(page)
  await openTab(page, 'e2e-full')
  await page.waitForFunction(() => document.querySelector('[data-runtime-table="members"] [data-member-state="recycled"]') === null, undefined, { timeout: 40_000 })
  await backToTasks(page)
})

test('J3 / AC-011 / FR-014：回收进行中到达的派工等回收结束后续接原会话，不丢、不报错、不起两个进程', { skip: SKIP, timeout: 240_000 }, async () => {
  const dsh = env.current.dsh
  const page = shared.page ?? await env.current.open()
  await dsh.setControl({ recycleRefuses: {}, recycleDelayMs: { 'e2e-limited': 8000 } })
  await page.click('[data-task-row]:has-text("回收：拒绝退出")')
  await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 15_000 })
  const session = await sessionOf(lastDispatch(page))
  const startsBefore = dsh.fakeEvents().filter(e => e.ev === 'recycle-start' && e.sessionId === session).length

  // 等下一次回收开始（替身在结束进程前停 8 秒）：这个窗口里发派工。
  const deadline = Date.now() + RECYCLE_WAIT_MS
  while (dsh.fakeEvents().filter(e => e.ev === 'recycle-start' && e.sessionId === session).length === startsBefore) {
    assert.ok(Date.now() < deadline, '等回收开始超时')
    await page.waitForTimeout(200)
  }
  const sentAt = Date.now()
  const row = await continueMember(page, 'limited', '[echo-session] 竞态这一轮')
  assert.equal(await row.locator('[data-answer="failed"], [data-dispatch-failure]').count(), 0, `派工不丢、不报错：${await row.innerText()}`)
  assert.equal(await row.locator('[data-session-rotated]').count(), 0, '不换新会话')
  assert.equal(await sessionOf(row), session, '续接原 CLI 会话')

  const events = dsh.fakeEvents().filter(e => e.sessionId === session)
  const end = events.findLast(e => e.ev === 'recycle-end')
  const resumed = events.findLast(e => e.ev === 'open')
  assert.ok(end !== undefined && resumed !== undefined, '回收结束后复活')
  assert.ok(end.at <= resumed.at, '派工等回收结束后才拉起新进程')
  assert.ok(end.at >= sentAt, '派工确实在回收进行中到达（竞态窗口成立）')
  assert.equal(resumed.live, 1, '不起两个进程')
  await page.close()
})

test('J3 / AC-011：resume = false 的成员续派照常（进程一直在，不换会话）', { skip: SKIP, timeout: 60_000 }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  await page.click('[data-task-row]:has-text("回收：不能续接")')
  await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 15_000 })
  const session = await sessionOf(lastDispatch(page))
  const row = await continueMember(page, 'maxed', '[echo-session] 再来一轮')
  assert.equal(await sessionOf(row), session)
  assert.equal(dsh.fakeEvents().filter(e => e.ev === 'open' && e.sessionId === session).length, 1, '进程没被回收，不需要复活')
  await page.close()
})
