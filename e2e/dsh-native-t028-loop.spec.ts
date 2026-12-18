/**
 * F041 T028（AC-012 / SC-001）—— dsh 原生成员的**真实任务闭环**，由 Playwright 端到端驱动（用户 2026-11-10：「你来端到端跑 T028，
 * 不要依赖人来保证功能」）。与 `dsh-native-journey-real.spec.ts`（逐项能力旅程）不同，这里跑的是一个完整的真实任务：
 *
 * - **日用入口**：经 `tools/dogfood/orkest.sh` 启动（日用 profile 的同一条路径：bundle 层装入、可选 bundle 迁移、启动门控、数据根），
 *   profile 用户层**复制自日用 profile**（`ORKEST_T028_SOURCE_PROFILE`，缺省 `~/.dsh/profiles/orkest`，只读）——opendesign-go 路由与
 *   协调载体 `dsh · deepseek-v4.1-flash · max` 与日用完全一致；`DSH_HOME` 是本次专用的隔离 home（`support/real-home.ts`，
 *   key 写进它的 `.credentials.yaml`，结束删掉），**启动环境里去掉 key**——与日用一样只经凭据层取。
 * - **真实任务**：一个新建 git 仓库（`slugify` + README 五条规则 + 三条已有测试），任务定为**标准档**（F041 时为严格档；F052 起 dsh 原生
 *   不支持严格档，FR-011）：途中出现的审批卡旅程逐张「允许一次」。
 * - **闭环**：实现（max）只做规则 1–3 → 成员调 `handoff` 交检视 → 确认推荐 → 另一位成员（high）以 verify 独立检视全部五条 → 不通过时
 *   检视成员调 `handoff` 交回实现 → **重启 Orkest**（推荐悬着）→ 重启后确认返工推荐，实现成员**在原会话**续派、补齐规则 4、5 →
 *   再交检视 → 冷启动的新检视会话复检（F004：验证强制新参与者 + 新会话）。最后由旅程自己跑仓库测试与五条规则的验收脚本。
 *
 * 真实模型输出不确定：断言只落在结构上（回答完整、审批卡出现并被应答、推荐出现、会话 id 不变、仓库测试通过），不比对文字；
 * 模型没按提示调 handoff 时走用户手动派工的兜底，**走了哪条路径写进证据**（`t028-evidence.json`），不靠兜底掩盖失败。
 * 只在 `ORKEST_T028=1` 且有 key 时运行（单次 30–60 分钟）。
 */
import { cleanupRealHome, REAL_HOME } from './support/real-home.ts'

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'
import type { Browser, Locator, Page } from 'playwright'

import { openApprovalDetails, clearComposer, pickMode, SKIP as E2E_SKIP } from './support/orkest.ts'
import { openTask } from './support/evidence.ts'
import { REAL_KEY_ENV, REAL_MODEL, REAL_PROVIDER, REAL_SKIP } from './support/fake-llm.ts'
import { callRemote } from './support/remote.ts'

const SKIP = E2E_SKIP ?? REAL_SKIP ?? (process.env.ORKEST_T028 === '1' ? undefined : '只在 ORKEST_T028=1 时运行（F041 T028 真实闭环，30–60 分钟）')
const WT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE_PROFILE = process.env.ORKEST_T028_SOURCE_PROFILE ?? join(homedir(), '.dsh', 'profiles', 'orkest')
const SHOTS = process.env.ORKEST_E2E_SHOTS ?? join(tmpdir(), 'f041-t028')
const MAX = `dsh-native//${REAL_PROVIDER}%2F${REAL_MODEL}/max`
const HIGH = `dsh-native//${REAL_PROVIDER}%2F${REAL_MODEL}/high`
const TURN_MS = 1_200_000
const TERMINAL = '[data-answer="complete"], [data-answer="failed"], [data-answer="error"], [data-answer="stopped"], [data-dispatch-failure]'
const PENDING_REC = '[data-recommendation-row][data-form="member"][data-state="pending"]'

interface Step { name: string; dispatchId: string; mode?: string; comboRef?: string; sessionId?: string; independence?: unknown; contextRoles?: string[]; approvals: number; ms: number; answer: string; path: 'handoff' | 'manual' | 'direct' }
const evidence: { startedAt: string; commit: string; repo?: string; steps: Step[]; restart?: { ms: number; gate: string; pendingKept: boolean }; acceptance?: unknown; notes: string[] } = {
  startedAt: new Date().toISOString(), commit: '', steps: [], notes: [],
}
let repo: string | undefined
let proc: ChildProcess | undefined
let browser: Browser | undefined
let log = ''

after(async () => {
  await browser?.close().catch(() => undefined)
  await halt().catch(() => undefined)
  mkdirSync(SHOTS, { recursive: true })
  writeFileSync(join(SHOTS, 't028-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`)
  writeFileSync(join(SHOTS, 't028-dsh.log'), log.replace(/token=[^&\s]+/gu, 'token=<REDACTED>'))
  if (repo !== undefined && process.env.ORKEST_T028_KEEP_REPO !== '1') rmSync(repo, { recursive: true, force: true })
  cleanupRealHome()
})

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => { if (typeof a === 'object' && a !== null) ok(a.port); else fail(new Error('no port')) }) })
  })
}

/** 经日用入口启动；等 Web 地址 + Core 就绪 + 启动门控先于 Web 监听（#29）。返回 URL 与门控行。 */
async function launch(port: number): Promise<{ url: string; gate: string }> {
  const { [REAL_KEY_ENV]: _key, ...env } = process.env
  const p = spawn('bash', [join(WT, 'tools/dogfood/orkest.sh'), '--no-open', '--port', String(port)], {
    cwd: repo, env: { ...env, DSH_HOME: REAL_HOME, ORKEST_PROFILE: 'orkest', ORKEST_DOGFOOD_WT: WT }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc = p
  const from = log.length
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => { p.kill('SIGKILL'); fail(new Error(`日用入口 15 分钟内没有就绪：\n${log.slice(-3000)}`)) }, 900_000)
    const onData = (chunk: Buffer): void => {
      log += chunk.toString()
      const mine = log.slice(from)
      const web = /dsh web: (http:\/\/\S+)/u.exec(mine)
      if (web === null || !/\[orkest\] core-service ready/u.test(mine)) return
      clearTimeout(timer)
      const gate = /\[orkest\] 启动门控已打开（等 \d+ms）/u.exec(mine)
      if (gate === null || gate.index > web.index) { p.kill('SIGKILL'); fail(new Error('启动门控没有在 Web 监听之前打开（#29）')); return }
      ok({ url: web[1] as string, gate: gate[0] })
    }
    p.stdout?.on('data', onData)
    p.stderr?.on('data', onData)
    p.once('exit', code => { clearTimeout(timer); fail(new Error(`日用入口提前退出（${String(code)}）：\n${log.slice(-3000)}`)) })
  })
}

/** SIGTERM，8 秒内必须自己退出（F033 FR-012）。 */
async function halt(): Promise<void> {
  const p = proc
  proc = undefined
  if (p === undefined || p.exitCode !== null || p.signalCode !== null) return
  const killed = await new Promise<boolean>(ok => {
    const t = setTimeout(() => { p.kill('SIGKILL'); ok(true) }, 8000)
    p.once('exit', () => { clearTimeout(t); ok(false) })
    p.kill('SIGTERM')
  })
  assert.equal(killed, false, 'SIGTERM 后 8 秒内没有退出')
}

async function open(url: string): Promise<Page> {
  browser ??= await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto(url)
  await page.click('[data-rail-item="task"]', { timeout: 60_000 })
  await page.waitForSelector('[data-orkest-workbench]')
  await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 60_000 })
  return page
}

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `t028-${name}.png`), fullPage: true })
}

/** 等这一行到终态；途中出现的审批卡逐张「允许一次」。返回应答张数。 */
async function settleApproving(page: Page, row: Locator): Promise<number> {
  const deadline = Date.now() + TURN_MS
  let approvals = 0
  let shotTaken = false
  for (;;) {
    if (await row.locator(TERMINAL).count() > 0) return approvals
    const allow = page.locator('[data-approval-card][data-approval-status="pending"]:not([data-approval-deciding]) [data-approval-action="allow"]')
    if (await allow.count() > 0) {
      await openApprovalDetails(page.locator('[data-approval-card][data-approval-status="pending"]').first())
      if (!shotTaken) { await shot(page, `approval-${String(evidence.steps.length + 1)}`); shotTaken = true }
      const ok = await allow.first().click({ timeout: 5000 }).then(() => true, () => false)
      if (ok) approvals++
      await page.waitForTimeout(800)
      continue
    }
    assert.ok(Date.now() < deadline, `派工 ${TURN_MS / 60_000} 分钟内没有到终态`)
    await page.waitForTimeout(1500)
  }
}

interface View {
  dispatches: readonly { dispatch_id: string; mode?: string; target_participant_id: string; independence?: unknown; context_refs?: readonly { role?: string }[] }[]
  participants: readonly { participant_id: string; combo_ref?: string }[]
  executions: readonly { dispatch_id?: string; executor_session_id?: string }[]
}
/** 派工的模式、目标成员的组合（组合在参与者上，不在派工上）、成员会话 id、独立性与装配角色。 */
async function factsOf(page: Page, roomId: string, dispatchId: string): Promise<Pick<Step, 'mode' | 'comboRef' | 'sessionId' | 'independence' | 'contextRoles'>> {
  const v = await callRemote<View>(page, 'orkestProjection/roomView', { input: { roomId } })
  const d = v.dispatches.find(x => x.dispatch_id === dispatchId)
  const combo = v.participants.find(p => p.participant_id === d?.target_participant_id)?.combo_ref
  const e = v.executions.filter(x => x.dispatch_id === dispatchId).at(-1)
  return {
    ...(d?.mode === undefined ? {} : { mode: d.mode }), ...(combo === undefined ? {} : { comboRef: combo }),
    ...(e?.executor_session_id === undefined ? {} : { sessionId: e.executor_session_id }),
    ...(d?.independence === undefined ? {} : { independence: d.independence }),
    contextRoles: (d?.context_refs ?? []).map(r => r.role ?? '?'),
  }
}

/** 发一条新派工（@ 指定组合或已有成员），等到终态。 */
async function dispatch(page: Page, roomId: string, name: string, target: { combo: string } | { member: RegExp }, mode: 'implement' | 'verify', body: string, path: Step['path']): Promise<Step> {
  await clearComposer(page)
  await page.click('[data-mention-picker]')
  if ('combo' in target) {
    await page.locator(`[data-mention-model="c:${target.combo.replace(/\/[^/]*$/u, '/')}"]`).click()
    await page.locator(`[data-mention-option="c:${target.combo}"]`).click()
  } else {
    await page.locator('[data-mention-option^="p:"]:not([data-effort])').filter({ hasText: target.member }).first().click()
  }
  if (await page.locator('[data-instance-pick-hint]').count() > 0) await page.locator('[data-instance-pick] [data-instance-option] input').first().check()
  await pickMode(page, mode)
  await page.click('[data-dispatch-panel-close]').catch(() => undefined)
  const before = await page.locator('[data-dispatch-row]').count()
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 60_000 })
  const row = page.locator('[data-dispatch-row]').nth(before)
  const id = await row.getAttribute('data-dispatch-row') ?? ''
  return finish(page, roomId, name, row, id, path)
}

async function finish(page: Page, roomId: string, name: string, row: Locator, id: string, path: Step['path']): Promise<Step> {
  const t0 = Date.now()
  const approvals = await settleApproving(page, row)
  const answer = (await row.locator('[data-answer-text]').innerText().catch(() => '')).trim()
  const step: Step = { name, dispatchId: id, ...(await factsOf(page, roomId, id)), approvals, ms: Date.now() - t0, answer: answer.slice(0, 1200), path }
  evidence.steps.push(step)
  await shot(page, name)
  assert.equal(await row.locator('[data-answer="complete"]').count(), 1, `${name}：回答完整（${await row.locator(TERMINAL).first().getAttribute('data-answer').catch(() => '?') ?? '?'}）`)
  assert.ok(answer.length > 0, `${name}：有回答正文`)
  return step
}

/** 确认一条悬着的成员推荐（不在输入框就先「放进输入框」），等派出的那一行到终态。 */
async function confirmRecommendation(page: Page, roomId: string, name: string): Promise<Step> {
  const rec = page.locator(PENDING_REC).first()
  const recId = await rec.getAttribute('data-recommendation-row') ?? ''
  if (await rec.getAttribute('data-in-draft') !== 'true') await rec.getByRole('button', { name: /^(填入草稿|放进输入框)$/u }).click()
  await page.locator(`[data-draft-note="${recId}"]`).waitFor({ timeout: 15_000 })
  await shot(page, `${name}-draft`)
  await page.click('[data-send-key="send"]')
  const row = page.locator(`[data-dispatch-row="${recId}"]`)
  await row.waitFor({ timeout: 60_000 })
  return finish(page, roomId, name, row, recId, 'handoff')
}

async function waitRecommendation(page: Page, ms: number): Promise<boolean> {
  return page.locator(PENDING_REC).first().waitFor({ timeout: ms }).then(() => true, () => false)
}

const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })

/** 五条规则的验收脚本：由旅程自己跑，不信成员的结论。 */
const ACCEPT = `import { slugify } from './src/slugify.mjs'
const cases = [
  ['Hello World', 'hello-world'], ['a -- b__c!!d', 'a-b-c-d'], ['  ?Hi there!  ', 'hi-there'],
  ['The Quick Brown Fox Jumps Over', 'the-quick-brown-fox-jump'], ['abcdefghij klmnopqrst uvwxyz', 'abcdefghij-klmnopqrst-uv'],
  ['aaaaaaaaaa bbbbbbbbbbbb cccc', 'aaaaaaaaaa-bbbbbbbbbbbb'], ['', 'untitled'], ['!!! ---', 'untitled'],
]
const bad = cases.filter(([i, o]) => slugify(i) !== o).map(([i, o]) => ({ input: i, want: o, got: slugify(i) }))
console.log(JSON.stringify(bad))
`
function acceptance(): { failing: unknown[]; testsPass: boolean } {
  try {
    writeFileSync(join(repo as string, '.t028-accept.mjs'), ACCEPT)
    const failing = JSON.parse(execFileSync(process.execPath, ['.t028-accept.mjs'], { cwd: repo, encoding: 'utf8' }).trim()) as unknown[]
    let testsPass = true
    try { execFileSync(process.execPath, ['--test'], { cwd: repo, stdio: 'ignore' }) } catch { testsPass = false }
    return { failing, testsPass }
  } finally {
    rmSync(join(repo as string, '.t028-accept.mjs'), { force: true })
  }
}

function seedRepo(): void {
  repo = mkdtempSync(join(tmpdir(), 't028-repo-'))
  mkdirSync(join(repo, 'src'))
  mkdirSync(join(repo, 'test'))
  writeFileSync(join(repo, 'package.json'), '{ "name": "t028-slug", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n')
  writeFileSync(join(repo, 'README.md'), [
    '# slug', '', '`slugify(input: string): string` 把任意标题转成 URL 片段。规则（全部必须满足）：', '',
    '1. 结果全部小写。', '2. 字母和数字以外的字符（含空格、标点、下划线）连成一段的，替换成一个 `-`。', '3. 去掉开头和结尾的 `-`。',
    '4. 结果最长 24 个字符；超长时在 24 个字符处截断，截断后若以 `-` 结尾，去掉末尾的 `-`。', '5. 输入为空或只有符号时返回 `untitled`。', '',
  ].join('\n'))
  writeFileSync(join(repo, 'src/slugify.mjs'), '/** 见 README 的规则。 */\nexport function slugify(input) {\n  throw new Error(\'not implemented\')\n}\n')
  writeFileSync(join(repo, 'test/slugify.test.mjs'), [
    "import { test } from 'node:test'", "import assert from 'node:assert/strict'", "import { slugify } from '../src/slugify.mjs'", '',
    "test('小写并用 - 连接', () => { assert.equal(slugify('Hello World'), 'hello-world') })",
    "test('符号连成一段只换一个 -', () => { assert.equal(slugify('a -- b__c!!d'), 'a-b-c-d') })",
    "test('去掉首尾 -', () => { assert.equal(slugify('  ?Hi there!  '), 'hi-there') })", '',
  ].join('\n'))
  git('init', '-q')
  git('add', '-A')
  git('-c', 'user.name=t028', '-c', 'user.email=t028@example.invalid', 'commit', '-qm', 'seed')
}

const implementBody = `这是一个真实的小仓库（当前工作目录）。请先读 README.md，然后实现 src/slugify.mjs。**本轮只实现规则 1–3**，规则 4、5 留到下一轮，不要做。
实现后用 bash 执行 \`node --test\` 确认三条已有测试通过。
完成后**必须调用 handoff 工具**交给检视：action="next_member"，mode="verify"，combo_ref="${HIGH}"，reason="规则 1–3 已实现，待检视"，
instruction="请对照 README.md 的全部 5 条规则独立检视 src/slugify.mjs：用 bash 执行 node -e 或临时脚本逐条验证（规则 4 要用超过 24 个字符的输入、规则 5 要用空串和纯符号），逐条写通过 / 不通过与反例。只要有一条不通过，就**必须调用 handoff 工具**交回实现：action=\\"next_member\\"，mode=\\"implement\\"，combo_ref=\\"${MAX}\\"，reason=\\"检视不通过\\"，instruction 写明不通过的规则与反例并要求补测试；全部通过则不调用 handoff。"`

test('F041 T028：日用入口 + 日用 profile 配置 + 真实 provider，严格档真实任务「实现 → 独立检视 → 返工」，重启后原会话续派', { skip: SKIP, timeout: 7_200_000 }, async t => {
  evidence.commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: WT, encoding: 'utf8' }).trim()
  // 日用 profile 的用户层（opendesign-go 路由、协调载体、首启提示确认）原样复制进隔离 home 的同名 profile。
  mkdirSync(join(REAL_HOME as string, 'profiles', 'orkest'), { recursive: true })
  copyFileSync(join(SOURCE_PROFILE, 'cordis.patch.yml'), join(REAL_HOME as string, 'profiles', 'orkest', 'cordis.patch.yml'))
  seedRepo()
  evidence.repo = repo
  const port = await freePort()
  let { url } = await launch(port)
  let page = await open(url)

  const created = await callRemote<{ task: { task_id: string }; room: { room_id: string } }>(page, 'orkestTasks/createTask', { input: { goal: 'F041 T028：slugify 真实任务闭环', idempotencyKey: `t028-${String(Date.now())}`, approvalTier: 'standard' } })
  const roomId = created.room.room_id
  await openTask(page, created.task.task_id)
  await page.locator('[data-task-tier-badge="standard"]').waitFor({ timeout: 15_000 })
  await page.locator('[data-tab="room"]').click()

  let impl!: Step
  let review!: Step
  await t.test('1. 实现（max）：途中审批卡逐张允许，规则 1–3 的测试通过，成员调 handoff 出检视推荐', async () => {
    impl = await dispatch(page, roomId, '1-implement', { combo: MAX }, 'implement', implementBody, 'direct')
    assert.equal(impl.mode, 'implement')
    assert.ok(impl.sessionId !== undefined, '实现执行有成员会话 id')
    // F052：标准档下工作区内的命令不来问，不再断言审批张数（张数照记进证据）。
    const a = acceptance()
    evidence.notes.push(`实现后：仓库测试 ${a.testsPass ? '通过' : '失败'}，验收脚本不通过 ${String(a.failing.length)} 条`)
    assert.ok(a.testsPass, '规则 1–3 的已有测试通过（旅程自己跑）')
    assert.ok(await waitRecommendation(page, 60_000), '实现成员调 handoff 出了检视推荐')
    assert.equal(await page.locator('[data-approval-card][data-approval-status="pending"]').count(), 0, 'handoff 不出审批卡（#26）')
  })

  await t.test('2. 独立检视（high，另一位成员）：verify 模式，给出结论；不通过时调 handoff 交回实现', async () => {
    review = await confirmRecommendation(page, roomId, '2-verify')
    assert.equal(review.mode, 'verify')
    assert.equal(review.comboRef, HIGH, '检视派给 high 组合')
    assert.notEqual(review.sessionId, impl.sessionId, '检视是另一位成员（不同会话）')
    assert.equal((review.independence as { verdict?: string } | undefined)?.verdict, 'independent', '检视的独立性结论为 independent（F004）')
    if (!await waitRecommendation(page, 60_000)) {
      evidence.notes.push('检视成员没有调 handoff 交回实现：返工改走用户手动派工（兜底）')
    }
  })

  let reworkViaHandoff = false
  await t.test('3. 重启 Orkest（日用入口）：返工推荐悬着跨过重启', async () => {
    reworkViaHandoff = await page.locator(PENDING_REC).count() > 0
    await page.close()
    const t0 = Date.now()
    await halt()
    const relaunched = await launch(port)
    url = relaunched.url
    page = await open(url)
    await openTask(page, created.task.task_id)
    await page.locator('[data-tab="room"]').click()
    await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 60_000 })
    const kept = reworkViaHandoff ? await waitRecommendation(page, 30_000) : false
    evidence.restart = { ms: Date.now() - t0, gate: relaunched.gate, pendingKept: kept }
    await shot(page, '3-restarted')
    if (reworkViaHandoff) assert.ok(kept, '重启前悬着的返工推荐重启后仍在')
  })

  let rework!: Step
  await t.test('4. 重启后返工：实现成员在原会话续派，补齐规则 4、5', async () => {
    if (reworkViaHandoff) {
      rework = await confirmRecommendation(page, roomId, '4-rework')
    } else {
      rework = await dispatch(page, roomId, '4-rework', { member: /max/u }, 'implement',
        `检视结论见上一条回答。请补齐 README 的规则 4、5（含测试），用 bash 执行 node --test 确认全部通过；完成后必须调用 handoff 工具交给检视：action="next_member"，mode="verify"，combo_ref="${HIGH}"，reason="返工完成"，instruction="请对照 README.md 全部 5 条规则复检 src/slugify.mjs，逐条写通过 / 不通过"。`, 'manual')
    }
    assert.equal(rework.mode, 'implement')
    assert.equal(rework.comboRef, MAX)
    assert.equal(rework.sessionId, impl.sessionId, '重启后返工仍在实现成员的原会话')
    if (rework.path === 'handoff') assert.ok((rework.contextRoles ?? []).includes('verdict'), '返工装配了检视意见（verdict）')
    assert.equal(await page.locator(`[data-dispatch-row="${rework.dispatchId}"] [data-session-rotated]`).count(), 0, '没有换会话')
    const a = acceptance()
    evidence.acceptance = { afterRework: a }
    assert.ok(a.testsPass, '返工后仓库测试通过（旅程自己跑）')
    assert.deepEqual(a.failing, [], '返工后五条规则验收全部通过（旅程自己跑）')
  })

  await t.test('5. 复检：新的冷启动检视成员（F004 验证强制新会话）给出结论', async () => {
    let recheck: Step
    if (await waitRecommendation(page, 60_000)) {
      recheck = await confirmRecommendation(page, roomId, '5-recheck')
    } else {
      evidence.notes.push('返工成员没有调 handoff 交检视：复检改走用户手动派工（兜底）')
      recheck = await dispatch(page, roomId, '5-recheck', { member: /high/u }, 'verify', '请对照 README.md 全部 5 条规则复检 src/slugify.mjs（用 bash 实际运行验证），逐条写通过 / 不通过。', 'manual')
    }
    assert.equal(recheck.mode, 'verify')
    assert.equal(recheck.comboRef, HIGH, '复检派给 high 组合')
    // F004 AC-005 / AC-006：验证模式强制新参与者 + 新会话（冷启动检视）——复检不续用上一轮检视的会话，更不能落到实现成员的会话。
    assert.notEqual(recheck.sessionId, impl.sessionId, '复检不在实现成员的会话')
    assert.notEqual(recheck.sessionId, review.sessionId, '复检是冷启动的新会话（F004：验证强制新会话）')
    assert.equal((recheck.independence as { verdict?: string } | undefined)?.verdict, 'independent', '复检的独立性结论为 independent')
    const a = acceptance()
    evidence.acceptance = { ...(evidence.acceptance as object), final: a }
    assert.ok(a.testsPass && a.failing.length === 0, '复检后仓库测试与五条规则验收都通过')
    evidence.notes.push(`最终 git 状态：\n${git('status', '--short')}`)
  })
})
