/**
 * F014 T102（US-002；AC-005 / AC-006 / AC-007）—— 额度旅程。
 *
 * - 额度读数：e2e-maxed 接真实的 Claude 额度读取器（`executor-claude-code/src/quota.ts`）+ 替身 HTTP 端点 + 临时凭据目录，失败分类走真实实现（FR-007），
 *   只有「端点地址」被替身换掉；逐类单测在 `packages/executor-claude-code/tests/quota.test.ts`，这里走到界面：`—` + 原因在 tooltip、不写 0%。
 * - 撞限额：替身 `[rate-limited:<时刻>:<范围>]` 发结构化重置时刻（真实适配器解析来源的单测在各适配器 tests）；这里看失败行、观测窗口与协调者排期。
 * 协调调用经替身的封闭执行入口（`sealed`），由控制文件给 `recommend` 入参。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { lastDispatch, mention, newTask, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'
import { backToTasks, expandComboGroups, menuCombosOf, openDiagnostics, openRuntime, openTab, recheckAll, waitComboRow, waitText } from './support/runtime.ts'

const TOKEN = 'sk-ant-oat-e2e-SECRET-TOKEN-do-not-log'
const root = mkdtempSync(join(tmpdir(), 'f014-quota-'))
const goodDir = join(root, 'good')
const expiredDir = join(root, 'expired')
const emptyDir = join(root, 'empty')
for (const dir of [goodDir, expiredDir, emptyDir]) mkdirSync(dir)
const FUTURE = Date.now() + 8 * 3_600_000
writeFileSync(join(goodDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: 'r-e2e-SECRET', expiresAt: FUTURE } }))
writeFileSync(join(expiredDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: 'r-e2e-SECRET', expiresAt: Date.now() - 1000 } }))
const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')
const goodSha = sha(join(goodDir, '.credentials.json'))
const expiredSha = sha(join(expiredDir, '.credentials.json'))

/** 替身额度端点的当前行为（测试进程里的 HTTP 服务；真实读取器的 fetch 被替身改到这里）。 */
let respond: { status: number; body: string } | 'hang' = { status: 200, body: '{}' }
let hits = 0
let lastAuth: string | undefined
const usage = (five: number, seven: number, extra: Record<string, unknown> = {}): string => JSON.stringify({
  five_hour: { utilization: five, resets_at: new Date(Date.now() + 2 * 3_600_000).toISOString() },
  seven_day: { utilization: seven, resets_at: new Date(Date.now() + 50 * 3_600_000).toISOString() },
  ...extra,
})
const server: Server = createServer((req, res) => {
  hits += 1
  lastAuth = req.headers.authorization
  if (respond === 'hang') return
  res.writeHead(respond.status, { 'content-type': 'application/json' })
  res.end(respond.body)
})
let port = 0
before(async () => { await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) }); port = (server.address() as AddressInfo).port })
after(async () => {
  server.closeAllConnections()
  await new Promise<void>(resolve => { server.close(() => { resolve() }) })
  rmSync(root, { recursive: true, force: true })
})

// 替身端点在本机：不经代理（真实路径走代理由 T028 冒烟覆盖）。
process.env['NO_PROXY'] = '127.0.0.1'
process.env['no_proxy'] = '127.0.0.1'

const CARRIER = 'e2e-full//full-model/'
const env = useEnv({ coordinatorCarrier: CARRIER, control: { sealed: ['e2e-full'] } })

const readerAt = async (credentialsDir: string, url?: string): Promise<void> => {
  await env.current.dsh.setControl({ quotaReader: { 'e2e-maxed': { credentialsDir, url: url ?? `http://127.0.0.1:${String(port)}/usage` } } })
}

/** 输入框的额度读数（带「额度 」前缀）规整成可比较的窗口文字。 */
const composerText = (text: string): string => [...text.matchAll(/[^\s:：]+:\d+%(\([^)]*\))?|∞|—/gu)].map(m => m[0]).join(' ')

const usedPercent = (text: string): string[] => [...text.matchAll(/([^\s:]+):(\d+)%/gu)].map(([, name, percent]) => `${name} ${percent}%`)
// F056（FR-012 / AC-014 / T031）：运行时概览额度口径统一为「已用 N%」。
const remainingAsUsed = (text: string): string[] => [...text.matchAll(/(\S+) 已用 (\d+)%/gu)].map(([, name, percent]) => `${name} ${percent}%`)

const adapterQuota = (page: Page, id: string) => page.locator(`[data-runtime-adapter-row="${id}"] [data-quota]`)

/** 一个失败形态：重新检查穿透缓存，概览给出不可读状态，悬停看原因。 */
async function expectUnreadable(page: Page, reason: RegExp): Promise<void> {
  await recheckAll(page)
  const q = adapterQuota(page, 'e2e-maxed')
  // 结论经推送流回到页面：等到提示变成这一类的原因（`—` 本身上一类也是）。
  await page.waitForFunction(
    ({ source }) => {
      const el = document.querySelector('[data-runtime-adapter-row="e2e-maxed"] [data-quota]')
      return el?.textContent === '额度暂无法读取' && new RegExp(source, 'u').test(el.getAttribute('title') ?? '')
    },
    { source: reason.source },
    { timeout: 15_000 },
  ).catch(() => undefined)
  assert.equal(await q.innerText(), '额度暂无法读取')
  assert.doesNotMatch(await page.locator('[data-runtime-adapter-row="e2e-maxed"]').innerText(), /\d%/, '不可读不显示 0%')
  const title = await q.getAttribute('title') ?? ''
  assert.match(title, reason, `提示里写明原因（实际提示：${title}）`)
  assert.doesNotMatch(await page.locator('[data-runtime-adapter-row="e2e-maxed"]').innerText(), reason, '原因不占版面（只在 tooltip）')
}

test('AC-005 / AC-006：真实读取器读出两个窗口（多出的字段忽略）、重置时刻；概览、adapter 页、组合表与派工弹窗同一格式；重新检查穿透缓存', { skip: SKIP }, async () => {
  respond = { status: 200, body: usage(37, 12, { codename_extra: { utilization: 99 } }) }
  await readerAt(goodDir)
  const page = await env.current.open()
  await openRuntime(page)
  await recheckAll(page)
  const q = adapterQuota(page, 'e2e-maxed')
  await waitText(page, '[data-runtime-adapter-row="e2e-maxed"] [data-quota]', /5H 已用 37%/)
  const overview = await q.innerText()
  assert.match(overview, /5H 已用 37%\s+重置[^\n]*\d{2}:\d{2}/)
  assert.match(overview, /7D 已用 12%\s+重置[^\n]*\d{2}:\d{2}/)
  assert.doesNotMatch(overview, /99/, '多出的代号字段一律忽略')
  assert.equal(lastAuth, `Bearer ${TOKEN}`, '用 CLI 凭据里的 access token 请求')

  await expandComboGroups(page)
  const comboQuota = await page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-row^="e2e-maxed/"] [data-quota]').first().innerText()
  assert.deepEqual(usedPercent(comboQuota), remainingAsUsed(overview), '组合表与概览的额度读数一致')
  await openTab(page, 'e2e-maxed')
  assert.equal(await page.locator('[data-adapter-page="e2e-maxed"] [data-quota]').first().innerText(), overview, 'adapter 页同一格式')
  await openDiagnostics(page)
  assert.equal(await page.locator('[data-caps-table="e2e-maxed"] [data-cap-row="rate_limits"]').getAttribute('data-cap-value'), 'true', '读得到时 rate_limits 探测为 true')

  await backToTasks(page)
  await newTask(page, '额度：派工弹窗同格式')
  await mention(page, 'c:e2e-maxed')
  await page.locator('[data-quota="readable"]').waitFor({ timeout: 10_000 })
  assert.equal(composerText(await page.locator('[data-quota="readable"]').first().innerText()), composerText(comboQuota), '派工弹窗与组合表的额度读数一致')

  const before = hits
  await openRuntime(page)
  await recheckAll(page)
  assert.ok(hits > before, '重新检查穿透 60 秒缓存，真的重新请求')
  await page.close()
})

test('AC-006：失败逐类降级——凭据缺失 / token 过期（不发请求、不改凭据）/ 401 / 403 / 其它非 200 / 结构不符 / 连接被拒，都是 —，原因写在提示里', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)

  await readerAt(emptyDir)
  const beforeMissing = hits
  await expectUnreadable(page, /读不到 Claude Code 的登录凭据/)
  assert.equal(hits, beforeMissing, '凭据缺失不发请求')

  await readerAt(expiredDir)
  const beforeExpired = hits
  await expectUnreadable(page, /登录凭据已过期，打开 Claude Code 一次即可刷新/)
  assert.equal(hits, beforeExpired, 'token 过期不发请求（不刷新 token）')

  await readerAt(goodDir)
  respond = { status: 401, body: '{"type":"error"}' }
  await expectUnreadable(page, /额度端点拒绝了登录凭据/)

  respond = { status: 403, body: '{"type":"forbidden"}' }
  await expectUnreadable(page, /额度端点不可达（检查 dsh 的代理设置：HTTPS_PROXY 或 \$DSH_HOME\/\.env）/)

  respond = { status: 502, body: 'bad gateway' }
  await expectUnreadable(page, /额度端点返回 HTTP 502/)

  // spec 边界场景：缺一个窗口只不显示那一个（F014-CODE-005）。
  respond = { status: 200, body: JSON.stringify({ five_hour: { utilization: 3, resets_at: new Date(FUTURE).toISOString() } }) }
  await recheckAll(page)
  await waitText(page, '[data-runtime-adapter-row="e2e-maxed"] [data-quota]', /^5H 已用 3%/)
  // 两个都缺才是结构不符。
  respond = { status: 200, body: JSON.stringify({ five_hour: null, seven_day: null }) }
  await expectUnreadable(page, /响应里没有 5 小时 \/ 7 天窗口/)

  await readerAt(goodDir, 'http://127.0.0.1:9/usage') // discard 端口：连接被拒
  await expectUnreadable(page, /额度端点不可达/)

  await openTab(page, 'e2e-maxed')
  await openDiagnostics(page)
  const mismatch = page.locator('[data-caps-mismatch]')
  assert.match(await mismatch.innerText(), /额度/, '声明可读而探测读不出：如实提示「声明与探测不一致」')
  assert.match(await mismatch.innerText(), /额度端点不可达/, '不一致的提示写明原因')
  assert.equal(await page.locator('[data-caps-table="e2e-maxed"] [data-cap-row="rate_limits"]').getAttribute('data-cap-value'), 'false')

  assert.equal(sha(join(goodDir, '.credentials.json')), goodSha, '凭据文件读前读后 sha256 不变')
  assert.equal(sha(join(expiredDir, '.credentials.json')), expiredSha, '过期凭据没有被刷新改写')
  const log = env.current.dsh.log()
  assert.ok(!log.includes(TOKEN), 'token 不进宿主日志')
  assert.ok(!log.includes('r-e2e-SECRET'), 'refresh token 不进宿主日志')
  await page.close()
})

test('FR-007：不可读的提示只写一次「额度读不出」', { skip: SKIP }, async () => {
  await readerAt(emptyDir)
  const page = await env.current.open()
  await openRuntime(page)
  await recheckAll(page)
  await waitText(page, '[data-runtime-adapter-row="e2e-maxed"] [data-quota]', /^额度暂无法读取$/)
  const q = adapterQuota(page, 'e2e-maxed')
  await page.waitForFunction(() => /读不到 Claude Code/.test(document.querySelector('[data-runtime-adapter-row="e2e-maxed"] [data-quota]')?.getAttribute('title') ?? ''), undefined, { timeout: 15_000 })
  assert.doesNotMatch(await q.getAttribute('title') ?? '', /额度读不出：额度读不出/, '提示前缀不重复')
  await page.close()
})

test('AC-006：端点整体无响应按超时归类（8 秒上限），页面不被拖住', { skip: SKIP }, async () => {
  respond = 'hang'
  await readerAt(goodDir)
  const page = await env.current.open()
  await openRuntime(page)
  await expectUnreadable(page, /额度端点 8 秒内没有响应/)
  respond = { status: 200, body: usage(5, 6) }
  await recheckAll(page)
  await page.close()
})

test('AC-005：额度形态——两窗口 / 一窗口 / ∞ / 不足 / 不可读在概览、adapter 页与派工弹窗一致', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const resetAt = Date.now() + 3 * 3_600_000
  await dsh.setControl({ quotaReader: {}, rateLimits: { 'e2e-full': [] } })
  const page = await env.current.open()
  await openRuntime(page)
  await recheckAll(page)

  // ∞：按量计费、无窗口。
  await waitText(page, '[data-runtime-adapter-row="e2e-full"] [data-quota]', /^∞$/)
  await openTab(page, 'e2e-full')
  assert.equal(await page.locator('[data-adapter-page="e2e-full"] [data-quota]').first().innerText(), '∞')
  await openTab(page, 'overview')

  // 一窗口（窗口数随 CLI 动态，不写死两段）。
  await dsh.setControl({ rateLimits: { 'e2e-full': [{ label: '5h', usedPercent: 41, resetsAt: resetAt }] } })
  await recheckAll(page)
  await waitText(page, '[data-runtime-adapter-row="e2e-full"] [data-quota]', /^5H 已用 41%/)
  const one = await adapterQuota(page, 'e2e-full').innerText()
  await expandComboGroups(page)
  assert.deepEqual(usedPercent(await page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-row^="e2e-full/"] [data-quota]').first().innerText()), remainingAsUsed(one))

  // 不足：任一窗口打满。e2e-maxed 替身的 5H 是 100%。
  const maxed = adapterQuota(page, 'e2e-maxed')
  await waitText(page, '[data-runtime-adapter-row="e2e-maxed"] [data-quota]', /5H 已用 100%/)
  assert.equal(await page.locator('[data-runtime-adapter-row="e2e-maxed"] [data-quota-short]').count(), 1, '不足态（基线只把打满的段标红，不另写字，BUG-20261109003）')
  assert.match(await page.locator('[data-runtime-adapter-row="e2e-maxed"] [data-quota-window="full"]').innerText(), /^5H 已用 100%/)
  const maxedText = await maxed.innerText()

  // 不可读：e2e-limited 替身没有只读额度。
  const limited = adapterQuota(page, 'e2e-limited')
  assert.equal(await limited.innerText(), '额度暂无法读取')
  assert.match(await limited.getAttribute('title') ?? '', /替身未提供只读额度接口/)

  await backToTasks(page)
  await newTask(page, '额度形态：派工弹窗')
  await mention(page, 'c:e2e-maxed')
  await page.locator('[data-quota="readable"]').waitFor({ timeout: 10_000 })
  assert.deepEqual(usedPercent(await page.locator('[data-quota="readable"]').first().innerText()), remainingAsUsed(maxedText))
  await page.locator('[data-mention-chip] button').first().click()
  await mention(page, 'c:e2e-limited')
  await page.locator('[data-quota="unknown"]').waitFor({ timeout: 10_000 })
  assert.equal(composerText(await page.locator('[data-quota="unknown"]').first().innerText()), '—')
  await page.close()
  await dsh.setControl({ rateLimits: {} })
})

test('AC-005：推荐卡依据区的候选带额度，与运行时页同一格式；不可读写 —，不写 0%', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  await openRuntime(page)
  await recheckAll(page)
  await expandComboGroups(page) // F048：组合表按模型折叠，按组合定位前先展开
  const full = await page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-row^="e2e-full/"] [data-quota]').first().innerText()
  const limitedRef = await page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-row^="e2e-limited/"]').first().getAttribute('data-runtime-combo-row') ?? ''
  await backToTasks(page)
  await dsh.setControl({ sealedRecommend: { action: 'next_member', combo_ref: CARRIER, mode: 'plan', instruction: '接着规划', reason: '替身的推荐', candidates: [CARRIER, limitedRef] } })
  await newTask(page, '额度：推荐卡依据区')
  await send(page, '做完就停，不给建议', ['c:e2e-full'])
  const ask = page.locator('[data-attention-row="member_done_no_suggestion"]')
  await ask.waitFor({ timeout: 30_000 })
  await ask.locator('[data-action="ask"]').click()
  const basis = page.locator('[data-recommendation-row] [data-card-basis]').first()
  await basis.waitFor({ timeout: 30_000 })
  const text = (await basis.innerText()).replace(/\s+/gu, ' ')
  assert.ok(text.includes(`（额度 ${full.replace(/\s+/gu, ' ')}）`), `候选带同一格式的额度：${text}；运行时页：${full}`)
  assert.ok(text.includes('（额度 —）'), `不可读写 —：${text}`)
  assert.doesNotMatch(text, /0%/)
  await page.close()
})

test('AC-007：单组合观测只叠加到失败的组合，时刻过后消失', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const resetsAt = Date.now() + 40_000
  await newTask(page, '撞限额：观测窗口范围')
  const menu = await menuCombosOf(page)
  const low = menu.find(k => k.endsWith('/low')) ?? ''
  assert.notEqual(low, '', `菜单里有 low 这档：${menu.join(', ')}`)
  await page.click('[data-mention-picker]')
  const model = page.locator('[data-mention-model^="c:e2e-limited"]').first()
  await model.click()
  await page.locator(`[data-mention-option="${low}"]`).click()
  await page.fill('[data-orkest-composer-input]', `[rate-limited:${String(resetsAt)}:combo] 干活`)
  await page.click('[data-send]')
  await lastDispatch(page).locator('[data-answer="failed"]').waitFor({ timeout: 20_000 })

  await openRuntime(page)
  await recheckAll(page)
  const comboRef = low.replace(/^c:/u, '')
  await expandComboGroups(page) // F048：组合表按模型折叠，按组合定位前先展开
  const failed = page.locator(`[data-runtime-table="combos-all"] [data-runtime-combo-row="${comboRef}"] [data-quota]`)
  await page.waitForFunction(ref => /观测:100%/.test(document.querySelector(`[data-runtime-table="combos-all"] [data-runtime-combo-row="${ref}"] [data-quota]`)?.textContent ?? ''), comboRef, { timeout: 15_000 })
  assert.match(await failed.innerText(), /观测:100%\((\d{1,2}\/\d{1,2} )?\d{2}:\d{2}\)/, '观测窗口格式')
  for (const other of await page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-row^="e2e-limited/"]').evaluateAll(els => els.map(e => e.getAttribute('data-runtime-combo-row') ?? ''))) {
    if (other === comboRef) continue
    assert.doesNotMatch(await page.locator(`[data-runtime-table="combos-all"] [data-runtime-combo-row="${other}"] [data-quota]`).innerText(), /观测/, `非账户级不影响别的组合：${other}`)
  }
  assert.doesNotMatch(await adapterQuota(page, 'e2e-limited').innerText(), /观测/, '单组合的观测不落到适配器行')
  await openTab(page, 'e2e-limited')
  await openDiagnostics(page)
  assert.match(await page.locator('[data-observed-note]').innerText(), /本次派工撞到额度上限/)
  await openTab(page, 'overview')

  // 到点：观测窗口消失（不估算）。
  await page.waitForTimeout(Math.max(0, resetsAt - Date.now()) + 500)
  await recheckAll(page)
  await waitComboRow(page, `[data-runtime-combo-row="${comboRef}"]`) // F048：回到概览后模型行重新折叠，先展开
  await page.waitForFunction(ref => !/观测/.test(document.querySelector(`[data-runtime-table="combos-all"] [data-runtime-combo-row="${ref}"] [data-quota]`)?.textContent ?? '观测'), comboRef, { timeout: 15_000 })
  await page.close()
})

test('AC-007：排期到点后观测窗口消失、额度读不出，交给用户判断（不估算、不自动提交）', { skip: SKIP, timeout: 120_000 }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  const resetsAt = Date.now() + 25_000
  await newTask(page, '撞限额：到点交给用户（撞）')
  // 单组合范围（high 这档）：不影响别的用例。
  const menu = await menuCombosOf(page)
  const high = menu.find(k => k.endsWith('/high')) ?? ''
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-model^="c:e2e-limited"]').first().click()
  await page.locator(`[data-mention-option="${high}"]`).click()
  await page.fill('[data-orkest-composer-input]', `[rate-limited:${String(resetsAt)}:combo] 干活`)
  await page.click('[data-send]')
  await lastDispatch(page).locator('[data-answer="failed"]').waitFor({ timeout: 20_000 })

  await dsh.setControl({ sealedRecommend: { action: 'pause_until_quota', combo_ref: high.replace(/^c:/u, ''), mode: 'implement', instruction: '额度恢复后接着实现', reason: '等额度恢复' } })
  const { task, room } = await createTaskDirect(page, '撞限额：到点交给用户（排）')
  await page.locator(`[data-task-row="${task.task_id}"]`).click()
  await page.waitForSelector('[data-task-title]:has-text("撞限额：到点交给用户（排）")')
  await send(page, '做完就停，不给建议', ['c:e2e-full'])
  const ask = page.locator('[data-attention-row="member_done_no_suggestion"]')
  await ask.waitFor({ timeout: 30_000 })
  await ask.locator('[data-action="ask"]').click()
  await page.locator('[data-attention-row="scheduled"]').waitFor({ timeout: 20_000 })

  const due = page.locator('[data-attention-row="schedule_due"]')
  await due.waitFor({ timeout: Math.max(0, resetsAt - Date.now()) + 30_000 })
  assert.match(await due.innerText(), /排期已到点，确认是否提交这条派工/)
  assert.match(await due.innerText(), /额度读不出，由你判断/)
  const view = await callRemote<{ dispatches: readonly { state: string; not_before?: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
  assert.equal(view.dispatches.find(d => d.not_before !== undefined)?.state, 'proposed', '不自动提交')
  await page.close()
})

test('FR-008：解析出重置时刻的额度失败，失败行显示该时刻', { skip: SKIP }, async () => {
  const page = await env.current.open()
  // 时刻放到 3 小时后：派工行自己带当前时刻，同一分钟会假通过。
  const resetsAt = Date.now() + 3 * 3_600_000
  await newTask(page, '撞限额：失败行')
  await send(page, `[rate-limited:${String(resetsAt)}:combo] 干活`, ['c:e2e-limited'])
  const row = lastDispatch(page)
  await row.locator('[data-answer="failed"], [data-dispatch-failure]').first().waitFor({ timeout: 20_000 })
  await row.locator('[data-answer="failed"]').waitFor({ timeout: 5_000 })
  const clock = new Date(resetsAt)
  const hhmm = `${String(clock.getHours()).padStart(2, '0')}:${String(clock.getMinutes()).padStart(2, '0')}`
  // spec FR-008：解析成功的时刻「记在该派工上，界面在失败行显示它」。
  assert.ok((await row.innerText()).includes(hhmm), `失败行显示重置时刻 ${hhmm}：${await row.innerText()}`)
  await page.close()
})

test('AC-007：实时读数比失败更新且未打满时不叠加；失败晚于最近读数时叠加（账户级全部组合）', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  respond = { status: 200, body: usage(20, 10) }
  await readerAt(goodDir)
  const page = await env.current.open()
  await openRuntime(page)
  await recheckAll(page)
  await waitText(page, '[data-runtime-adapter-row="e2e-maxed"] [data-quota]', /5H 已用 20%/)
  await backToTasks(page)

  await newTask(page, '撞限额：实时读数')
  const resetsAt = Date.now() + 2 * 3_600_000
  await send(page, `[rate-limited:${String(resetsAt)}:account] 干活`, ['c:e2e-maxed'])
  await lastDispatch(page).locator('[data-answer="failed"]').waitFor({ timeout: 20_000 })

  await openRuntime(page)
  // 读数还在 60 秒缓存里（早于失败）：账户级观测叠加到该执行器。
  await waitText(page, '[data-runtime-adapter-row="e2e-maxed"] [data-quota]', /观测 已用 100%/, 35_000)
  assert.match(await adapterQuota(page, 'e2e-maxed').innerText(), /5H 已用 20%.*观测 已用 100%/s, '实时窗口仍在，观测叠加其上')

  // 重新检查穿透缓存：实时读数比失败更新且未打满 → 不叠加（额度可能已提前恢复）。
  await recheckAll(page)
  await page.waitForFunction(() => !/观测/.test(document.querySelector('[data-runtime-adapter-row="e2e-maxed"] [data-quota]')?.textContent ?? '观测'), undefined, { timeout: 15_000 })
  assert.match(await adapterQuota(page, 'e2e-maxed').innerText(), /5H 已用 20%/)
  await dsh.setControl({ quotaReader: {} })
  await page.close()
})

test('J2 / AC-007：替身成员撞账户级限额 → 组合额度出现观测窗口并进派工弹窗，协调者 pause_until_quota 以它为 not_before', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  await newTask(page, '撞限额：协调者排期')
  // 晚于上一个用例留下的单组合观测（3 小时后）：同一组合多个观测取最晚。
  const resetsAt = Date.now() + 4 * 3_600_000
  await send(page, `[rate-limited:${String(resetsAt)}:account] 干活`, ['c:e2e-limited'])
  const failed = lastDispatch(page)
  await failed.locator('[data-answer="failed"]').waitFor({ timeout: 20_000 })

  await openRuntime(page)
  await recheckAll(page)
  await waitText(page, '[data-runtime-adapter-row="e2e-limited"] [data-quota]', /观测 已用 100%/)
  const observed = await adapterQuota(page, 'e2e-limited').innerText()
  assert.match(observed, /观测 已用 100%\s+重置[^\n]*\d{2}:\d{2}/)
  assert.equal(await page.locator('[data-runtime-adapter-row="e2e-limited"] [data-quota-short]').count(), 1, '打满 → 不足')
  await expandComboGroups(page) // F048：组合表按模型折叠，按组合定位前先展开
  for (const combo of await page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-row^="e2e-limited/"] [data-quota]').all()) {
    assert.match(await combo.innerText(), /观测:100%/, '账户级：该执行器全部组合都叠加')
  }
  const comboRef = await page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-row^="e2e-limited/"]').first().getAttribute('data-runtime-combo-row') ?? ''
  await backToTasks(page)

  // 派工弹窗同一事实：选 e2e-limited 时输入框显示观测窗口与后果。
  const { task, room } = await createTaskDirect(page, '撞限额：另一任务请协调')
  await page.locator(`[data-task-row="${task.task_id}"]`).click()
  await page.waitForSelector('[data-task-title]:has-text("撞限额：另一任务请协调")')
  await mention(page, 'c:e2e-limited')
  const composerQuota = page.locator('[data-quota="readable"]')
  await composerQuota.waitFor({ timeout: 10_000 })
  assert.deepEqual(usedPercent(await composerQuota.first().innerText()), remainingAsUsed(observed), '派工弹窗与运行时页同一读数')
  await page.locator('[data-mention-chip] button').first().click()

  // 协调者：实时额度不可读的组合，靠观测窗口也能给 pause_until_quota。
  await dsh.setControl({ sealedRecommend: { action: 'pause_until_quota', combo_ref: comboRef, mode: 'implement', instruction: '额度恢复后接着实现', reason: '等额度恢复' } })
  await send(page, '做完就停，不给建议', ['c:e2e-full'])
  const ask = page.locator('[data-attention-row="member_done_no_suggestion"]')
  await ask.waitFor({ timeout: 30_000 })
  await ask.locator('[data-action="ask"]').click()
  const scheduled = page.locator('[data-attention-row="scheduled"]')
  await scheduled.waitFor({ timeout: 30_000 })
  // 界面只到分钟，排期要精确比对：经 Remote 读派工记录。
  const view = await callRemote<{ dispatches: readonly { state: string; not_before?: string; combo_snapshot: Record<string, string> }[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
  const paused = view.dispatches.find(d => d.state === 'proposed' && d.not_before !== undefined)
  assert.equal(paused?.not_before, new Date(resetsAt).toISOString(), 'pause_until_quota 的 not_before = 成员撞限额时 CLI 报告的重置时刻，不估算')
  assert.equal(paused?.combo_snapshot['combo_ref'], comboRef)
  assert.match(await scheduled.innerText(), /已排期 · 等 .+ 额度 .+ 恢复后提交/)
  await page.close()
})
