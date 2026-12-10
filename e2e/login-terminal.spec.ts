/**
 * F046 T902 / T903（e2e 一例 ×2）/ T904 [TEST]（`US-001`–`US-003`；`AC-001`–`AC-006`）—— 在终端登录的浏览器旅程。验收轨，只依据 spec、
 * design §4–§7 与 T001 探针（`spikes/host-terminal-probe/`）的公开结论，不读 F046 产品实现。
 *
 * 环境：真实 dsh 0.2.1 + 隔离 `DSH_HOME`（harness 强制）+ **真实** codex / claude 执行器行（要它们探测出的 CLI 绝对路径）。dsh 子进程的
 * `HOME` 指到临时目录（`processEnv`）：CLI 探测看到的是未登录的空 home（登录态行为「未登录」），右栏终端的 shell 也在这个 home 下——
 * 回车执行登录命令碰不到用户真实的 `~/.codex` / `~/.claude`（静默失效 #9）。回车用例在命令后补敲 ` --help` 再回车：只打印用法、不发起登录，
 * 同时证明右栏终端保有输入控制（静默失效 #52 的防护：另建视图会让右栏终端静默变只读，预填文字照样出现）。
 * 本机没有 codex / claude 时整文件跳过（不计为通过）。
 *
 * 用到的上游 DOM 锚点（dsh 0.2.1 源码）：`[data-sidebar-right-session]`（右栏会话根，非当前会话带 `hidden`）、`[data-dockkit-tab]`（tab 头）、
 * `.xterm-rows`（xterm 文本）。Orkest 锚点照 design §6：`data-login-terminal` / `-confirm` / `-degraded`（`data-case`）/ `-interrupted`。
 *
 * 验收轨补充假设：
 * 1. 确认层里两个动作是按钮，可访问名分别为「只复制命令」「打开终端」；降级区里「复制命令」同为按钮（UX-001 / design §6）。
 * 2. 确认层标题「在主机终端登录 <显示名>」、正文含主机名（`os.hostname()`，与运行时页左栏同源）、命令全文与「不会自动回车」。
 * 3. 「页面加载后 30 s 内、未经竖栏选择」在界面上不可达（进运行时页本身就要点竖栏，`rail.tsx` 的任何竖栏点击都会解除启动期回选守卫）：
 *    本例按「加载后第一下竖栏就进运行时页、30 s 内直接点按钮」近似，守卫的程序化解除由单测 `host-terminal.test.ts`（跳转前已调
 *    `releaseRailGuard`）兜住。
 * 4. 「探测时刻更新」= `orkestProjection.runtimeView` 里该执行器的 `observedAt` 变大；「重新检查一次」= 页面恰发出一次 `recheckRuntime`。
 * 5. 停用终端插件行 = 停用 `terminal-controller`（提供 `webTerminals`）与 `ui-sidebar-terminal` 两行（design §7「`webTerminals` 未注入」）。
 * 6. 「含 CLI 绝对路径」由 codex 旅程断言；claude 未登录时运行时视图不带 `cliPath`（离线探测不报路径），命令按 FR-003 退回裸命令名 `claude`。
 *
 * **F046 改版（用户 2026-11-22）口径变更**（spec FR-001 / FR-007 / FR-008 / AC-009–AC-012、§7「改版：弹窗登录」）：
 * - 登录态行的入口改为「登录」（`data-login-start=<executorId>`），点击打开登录弹窗（`data-login-dialog=<executorId>`）；原「在终端登录」
 *   （`data-login-terminal`）不再出现在登录态行，右栏终端路径改由弹窗里的「改用终端」（`data-login-use-terminal`）进入原确认层。
 * - 因此原 AC-001 ×3、AC-002 / AC-003 / AC-004 旅程、AC-002 30 s 一例、AC-005 两例改为「登录」→「改用终端」→ 确认层（`confirmOf`），
 *   AC-001 的按钮文案断言改为「登录」并加「登录态行没有 data-login-terminal」；其余断言照旧、未放宽。AC-005 跳转前一例另加
 *   「弹窗先显示同一降级原因」（改版新增断言）。AC-006 不经登录入口，不受影响。改口径的用例挂 `todo`（实现未改，现在会红）。
 * - 新增 T928 弹窗旅程（`AC-009` / `AC-010` / `AC-011` / `SC-003`；`AC-012` 的「未登录 / 未知不出重新登录确认步」一侧）：临时 HOME 下只走到
 *   显示网址 / 码，不完成任何授权；Claude 只提交假授权码。「登录进程」按 `/proc` 里命令行含登录子命令、且 `HOME` 为本文件临时 HOME 的进程判定。
 *
 * 红灯期（2026-11-22）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。运行：
 * `ORKEST_E2E=1 DSH_HOME=$(mktemp -d) node --test e2e/login-terminal.spec.ts`（先构建，见 `e2e/README.md`）。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { chromium } from 'playwright'
import type { Locator, Page } from 'playwright'

import { createNativeSession, registerWorkspace, SKIP, useEnv } from './support/orkest.ts'
import type { Env } from './support/orkest.ts'
import { startDsh } from './support/dsh.ts'
import { realClaudeSkip } from './support/real-claude.ts'
import { callRemote } from './support/remote.ts'
import { openDiagnostics, openRuntime, openTab, waitText } from './support/runtime.ts'

function cliMissing(): string | undefined {
  const check = realClaudeSkip('claude-code') === undefined ? 'command -v codex && command -v claude' : 'command -v codex'
  try { execFileSync('sh', ['-c', check], { stdio: 'pipe' }); return undefined }
  catch { return '本机缺少受测 CLI：主机终端旅程要真实执行器探测出的 CLI 路径（跳过，不计为通过）' }
}

const SKIP_REAL = SKIP ?? cliMissing()
const tempHome = (): string => mkdtempSync(join(tmpdir(), 'f046-home-'))
const CLI_HOME = SKIP_REAL === undefined ? tempHome() : ''
const env: { readonly current: Env } = SKIP_REAL === undefined ? useEnv({ executors: 'real', processEnv: { HOME: CLI_HOME } }) : { current: undefined as unknown as Env }
/** 改口径的旧用例（入口改为「登录」→「改用终端」）：实现未改前会红。 */
const TODO = { skip: SKIP_REAL }
const TODO_FR006 = { skip: SKIP_REAL }
/** T928 新用例：弹窗登录。 */
// BUG-20261125001：T928 弹窗用例真实拉起 `codex login --device-auth` / `claude auth login`（claude 会自动打开浏览器授权页）——只在显式开关下跑
const REAL_LOGIN_SKIP = process.env['ORKEST_REAL_LOGIN'] === '1' ? undefined : '真实登录用例默认不跑：会拉起官方授权流程（可能打开浏览器授权页，有封号与顶掉已登录账号的风险，BUG-20261125001）；确需时手动设 ORKEST_REAL_LOGIN=1 单独跑'
const TODO_T928 = { skip: SKIP_REAL ?? REAL_LOGIN_SKIP }

const ARGS: Readonly<Record<string, string>> = { codex: 'login --device-auth', 'claude-code': 'auth login' }
const BIN: Readonly<Record<string, string>> = { codex: 'codex', 'claude-code': 'claude' }
const START = (id: string): string => `[data-adapter-page="${id}"] [data-login-start="${id}"]`
const DIALOG = (id: string): string => `[data-login-dialog="${id}"]`
const CONFIRM = '[data-login-terminal-confirm]'
const CODEX_URL = 'https://auth.openai.com/codex/device'
const CLAUDE_HOSTS = ['claude.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com']
const LOGIN_ARG: Readonly<Record<string, string>> = { codex: 'login --device-auth', 'claude-code': 'auth login' }
const DEGRADED = '[data-login-terminal-degraded]'
const SHOWN_SESSION = '[data-sidebar-right-session]:visible'
const flat = (t: string): string => t.replace(/\n/gu, '')

/** 页面上的 pageerror 与「重新检查」调用计数（unary 走 HTTP 或 mux WebSocket，两路都数）。 */
function watch(page: Page): { readonly errors: string[]; readonly rechecks: () => number } {
  const errors: string[] = []
  let rechecks = 0
  page.on('pageerror', e => { errors.push(e.message) })
  page.on('request', r => { if (r.url().includes('recheckRuntime')) rechecks++ })
  page.on('websocket', ws => { ws.on('framesent', f => { if (String(f.payload).includes('recheckRuntime')) rechecks++ }) })
  return { errors, rechecks: () => rechecks }
}

async function grantClipboard(page: Page): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
}
const clipboardText = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText())

/**
 * 进运行时页的某个执行器 tab，返回运行时视图里的 CLI 路径与预期的登录命令（FR-003：有探测路径用路径，取不到用裸命令名）。
 * codex 未登录时仍报路径（前提断言：绝对路径，AC-002「含 CLI 绝对路径」由 codex 旅程承担）；claude 未登录时 Core 的运行时视图
 * **不带** `cliPath`（`cli-detection` 的 `detectionToRuntimeInfo` 对离线探测不报路径，2026-11-22 实测），按 FR-003 退回裸命令名。
 */
async function adapter(page: Page, id: string): Promise<{ readonly path: string | undefined; readonly command: string }> {
  if (await page.locator('[data-runtime-head]:visible').count() === 0) await openRuntime(page)
  await openTab(page, id)
  await openDiagnostics(page)
  const cliPath = `[data-adapter-page="${id}"] [data-config-item="cli-path"] > span`
  if (id === 'codex') await waitText(page, cliPath, /^\//u)
  const value = (await page.locator(cliPath).innerText()).trim()
  const path = value.startsWith('/') ? value : undefined
  return { path, command: `${path ?? BIN[id] ?? id} ${ARGS[id] ?? ''}` }
}

/** 改版口径：点「登录」→ 弹窗 →（可选：先看弹窗）→「改用终端」→ 原确认层。 */
async function confirmOf(page: Page, id: string, onDialog?: (dialog: Locator) => Promise<void>): Promise<Locator> {
  await page.locator(START(id)).click({ timeout: 10_000 })
  const dialog = page.locator(DIALOG(id))
  await dialog.waitFor({ timeout: 5_000 })
  await onDialog?.(dialog)
  await dialog.locator('[data-login-use-terminal]').click({ timeout: 10_000 })
  const confirm = page.locator(CONFIRM)
  await confirm.waitFor({ timeout: 5_000 })
  return confirm
}

/** 本文件临时 HOME 下、命令行含某个登录子命令的进程（codex / claude 的登录进程；包装进程与本体都算）。 */
function cliPids(id: string): number[] {
  const fragment = LOGIN_ARG[id] ?? '\0'
  const out: number[] = []
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/u.test(d)) continue
    try {
      if (!readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').join(' ').includes(fragment)) continue
      if (readFileSync(`/proc/${d}/environ`, 'utf8').split('\0').includes(`HOME=${CLI_HOME}`)) out.push(Number(d))
    } catch { /* 进程已退出或读不到 */ }
  }
  return out
}

/** 本次点「登录」之后新出现的登录进程（之前用例经「改用终端」留下的不算：那条路径是否结束弹窗会话不在本文件断言范围）。 */
function freshCli(id: string, before: ReadonlySet<number>): number[] { return cliPids(id).filter(p => !before.has(p)) }

async function untilNoCli(page: Page, id: string, before: ReadonlySet<number>, what: string, timeout = 8_000): Promise<void> {
  const started = Date.now()
  while (freshCli(id, before).length > 0) {
    if (Date.now() - started > timeout) assert.fail(`${String(timeout / 1000)} s 内${what}，登录进程仍在：${freshCli(id, before).join(', ')}`)
    await page.waitForTimeout(200)
  }
}

/** 点「登录」，等弹窗与「打开授权页」出现（SC-003：自点击起 5 s 内）；返回弹窗与网址。 */
async function openDialog(page: Page, id: string): Promise<{ readonly dialog: Locator; readonly href: string; readonly elapsed: number }> {
  const clickedAt = Date.now()
  await page.locator(START(id)).click({ timeout: 10_000 })
  const dialog = page.locator(DIALOG(id))
  await dialog.waitFor({ timeout: 5_000 })
  const link = dialog.locator('[data-login-open-url]')
  await link.waitFor({ timeout: Math.max(500, 5_000 - (Date.now() - clickedAt)) })
  const elapsed = Date.now() - clickedAt
  return { dialog, href: await link.getAttribute('href') ?? '', elapsed }
}

/** 依次点弹窗里每个「复制」，收集剪贴板内容。 */
async function copiedFrom(page: Page, dialog: Locator): Promise<string[]> {
  const out: string[] = []
  const buttons = dialog.locator('[data-login-copy]')
  const n = await buttons.count()
  for (let i = 0; i < n; i++) {
    await page.evaluate(() => navigator.clipboard.writeText('f046-sentinel'))
    await buttons.nth(i).click()
    await page.waitForFunction(() => navigator.clipboard.readText().then(t => t !== 'f046-sentinel'), undefined, { timeout: 5_000 }).catch(() => undefined)
    out.push((await clipboardText(page)).trim())
  }
  return out
}

/** 没跳转、没开右栏：仍在 Orkest 运行时页。 */
async function assertStayed(page: Page): Promise<void> {
  assert.equal(await page.locator('[data-runtime-head]').isVisible(), true, '仍在运行时页')
  assert.equal(await page.locator('[data-orkest-workbench]').isVisible(), true, 'Orkest 工作台在前台')
  assert.equal(await page.locator(SHOWN_SESSION).count(), 0, '没有跳到 dsh 会话页、没有打开右栏')
}

const terminalText = async (page: Page): Promise<string> => (await page.locator('.xterm-rows:visible').allInnerTexts()).join('\n')

async function waitTerminal(page: Page, ok: (text: string) => boolean, what: string, timeout = 15_000): Promise<string> {
  const started = Date.now()
  let text = await terminalText(page)
  while (!ok(text)) {
    if (Date.now() - started > timeout) assert.fail(`${String(timeout / 1000)} s 内终端没有${what}；终端现为：\n${text.slice(-800)}`)
    await page.waitForTimeout(150)
    text = await terminalText(page)
  }
  return text
}

/** 当前显示的 dsh 会话页（右栏会话根）的会话 id。 */
async function shownSession(page: Page, timeout = 15_000): Promise<string> {
  const root = page.locator(SHOWN_SESSION).first()
  await root.waitFor({ timeout })
  return await root.getAttribute('data-sidebar-right-session') ?? ''
}
const tabCount = (page: Page, sessionId: string): Promise<number> => page.locator(`[data-sidebar-right-session="${sessionId}"] [data-dockkit-tab]`).count()

/** 点「打开终端」，等到跳到会话页、新终端里出现命令；返回会话 id 与此刻的 tab 数。 */
async function openTerminal(page: Page, id: string, command: string): Promise<{ readonly sessionId: string; readonly tabs: number }> {
  const confirm = await confirmOf(page, id)
  await confirm.getByRole('button', { name: '打开终端' }).click()
  const sessionId = await shownSession(page)
  assert.equal(await page.locator('[data-orkest-workbench]').isVisible(), false, '已切到 dsh 会话页（Orkest 工作台不在前台）')
  await waitTerminal(page, t => flat(t).includes(command), '预填登录命令')
  return { sessionId, tabs: await tabCount(page, sessionId) }
}

async function observedAtOf(page: Page, id: string): Promise<number> {
  const view = await callRemote<{ executors: readonly { executorId: string; observedAt?: number }[] }>(page, 'orkestProjection/runtimeView', { _input: {} })
  return view.executors.find(e => e.executorId === id)?.observedAt ?? 0
}

async function backToRuntimeViaTasks(page: Page): Promise<void> {
  await page.click('[data-rail-item="task"]')
  await page.waitForSelector('[data-orkest-workbench]')
  await openRuntime(page)
}

// ---------------------------------------------------------------- AC-001（T901 的浏览器侧）

for (const id of ['codex', 'claude-code']) {
  test(`AC-001 · ${id}：登录态行有「登录」（不再有「在终端登录」）；经「改用终端」的确认层写主机名、命令全文与「不会自动回车」；「只复制命令」只复制、不离开运行时页；复制只在点击时`, { skip: realClaudeSkip(id) ?? SKIP_REAL }, async () => {
    const page = await env.current.open()
    const { errors } = watch(page)
    await grantClipboard(page)
    const { command } = await adapter(page, id)
    const card = page.locator(`[data-adapter-page="${id}"]`)
    assert.doesNotMatch(await card.innerText(), /CLI 登录 · 已登录/u, '前提：临时 HOME 下 CLI 没有登录（codex 显示「未登录」；claude 离线、登录态读不出）')
    await page.evaluate(() => navigator.clipboard.writeText('f046-sentinel'))
    assert.equal((await page.locator(START(id)).innerText()).trim(), '登录', 'FR-001：按钮文案「登录」')
    assert.equal(await page.locator(`[data-adapter-page="${id}"] [data-login-terminal]`).count(), 0, '原「在终端登录」按钮不在登录态行（兜底入口在弹窗里）')
    const confirm = await confirmOf(page, id)
    const text = await confirm.innerText()
    assert.match(text, /在主机终端登录 \S/u, '标题「在主机终端登录 <执行器显示名>」')
    assert.ok(text.includes(hostname()), `写主机名 ${hostname()}`)
    assert.ok(flat(text).includes(command), `写命令全文：${command}`)
    assert.match(text, /不会自动回车/u)
    assert.equal(await clipboardText(page), 'f046-sentinel', '打开确认层不复制（复制只在点击时）')
    assert.equal(await confirm.locator('input, textarea, [contenteditable="true"]').count(), 0, 'UX-003：没有授权码类输入框')
    await confirm.getByRole('button', { name: '只复制命令' }).click()
    await page.waitForFunction(c => navigator.clipboard.readText().then(t => t === c), command, { timeout: 5_000 })
    assert.equal(await page.locator('[data-runtime-head]').isVisible(), true, '仍在运行时页')
    assert.equal(await page.locator(SHOWN_SESSION).count(), 0, '没有跳到 dsh 会话页')
    assert.deepEqual(errors, [])
    await page.close()
  })
}

test('AC-001：没有剪贴板接口（非安全上下文）时「只复制命令」退化为选中命令文本并提示按 Ctrl+C 复制', TODO, async () => {
  const page = await env.current.open({
    beforeGoto: async p => { await p.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined, configurable: true }) }) },
  })
  const { command } = await adapter(page, 'codex')
  assert.equal(await page.evaluate(() => (navigator as { clipboard?: unknown }).clipboard === undefined), true, '前提：页面没有剪贴板接口')
  const confirm = await confirmOf(page, 'codex')
  await confirm.getByRole('button', { name: '只复制命令' }).click()
  await page.waitForFunction(c => (globalThis.getSelection()?.toString() ?? '').trim() === c, command, { timeout: 5_000 })
  assert.match(await page.locator('body').innerText(), /Ctrl\+C/u, '提示按 Ctrl+C 复制')
  assert.equal(await page.locator(SHOWN_SESSION).count(), 0, '没有跳到 dsh 会话页')
  await page.close()
})

// ---------------------------------------------------------------- AC-002 / AC-003 / AC-004（T902）

test('AC-002 / AC-003 / AC-004：打开终端进主机终端会话页、预填含绝对路径的命令且未执行；回车真实执行、再敲一字符回显；回来自动切 tab 并只重新检查一次；再开复用同一会话并新增一个终端；归档后重新解析', TODO, async () => {
  const page = await env.current.open()
  const { errors, rechecks } = watch(page)
  const { command } = await adapter(page, 'codex')
  const probedBefore = await observedAtOf(page, 'codex')
  assert.ok(probedBefore > 0, '前提：codex 已有探测结论')

  // AC-002：跳转、预填、未执行
  const first = await openTerminal(page, 'codex', command)
  const settled = await terminalText(page)
  await page.waitForTimeout(1500)
  const still = await terminalText(page)
  assert.equal(still, settled, '预填后终端没有新输出（命令未执行）')
  // xterm 按列宽折行：在去掉换行后的文本里找最后一次出现的命令，其后只允许空白。
  const screen = flat(still)
  const at = screen.lastIndexOf(command)
  assert.ok(at >= 0, '屏幕上有预填的命令')
  assert.equal(screen.slice(at + command.length).trim(), '', '命令行之后没有任何输出')

  // #52：右栏终端保有输入控制——补敲的字符回显、回车真实执行、执行完再敲一字符仍回显
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.type(' --help')
  await waitTerminal(page, t => flat(t).includes(`${command} --help`), '回显补敲的 --help')
  await page.keyboard.press('Enter')
  await waitTerminal(page, t => /usage/iu.test(t), '执行命令（打印用法）')
  await page.waitForTimeout(500)
  await page.keyboard.type('x')
  await waitTerminal(page, t => (t.split('\n').filter(l => l.trim() !== '').at(-1) ?? '').trimEnd().endsWith('x'), '执行完后再敲一个字符的回显')

  // AC-004：经竖栏任务面再进运行时面——自动切到 codex tab、重新检查一次、探测时刻更新；再进一次不重复检查
  await backToRuntimeViaTasks(page)
  await page.locator('[data-rt-tab="codex"][aria-selected="true"]').waitFor({ timeout: 10_000 })
  await page.waitForFunction(() => document.querySelector('[data-runtime-recheck="codex"]')?.hasAttribute('disabled') === false, undefined, { timeout: 30_000 })
  assert.equal(rechecks(), 1, '回到运行时页恰重新检查一次')
  assert.ok(await observedAtOf(page, 'codex') > probedBefore, '探测时刻更新')
  await backToRuntimeViaTasks(page)
  await page.waitForTimeout(2000)
  assert.equal(rechecks(), 1, '标记已清除：再进运行时页不重复检查')

  // AC-003：第二次打开同一会话（id 不变）、新增一个终端 tab
  await openTab(page, 'codex')
  const second = await openTerminal(page, 'codex', command)
  assert.equal(second.sessionId, first.sessionId, '复用同一主机终端会话')
  assert.equal(second.tabs, first.tabs + 1, '每次打开新增一个终端 tab')

  // AC-003：会话被归档后再开，重新解析出可用会话
  await callRemote(page, 'workspace/archiveSession', { request: { sessionId: first.sessionId } })
  await openRuntime(page)
  await openTab(page, 'codex')
  const third = await openTerminal(page, 'codex', command)
  assert.notEqual(third.sessionId, first.sessionId, '归档后重新解析出另一个会话')
  assert.deepEqual(errors, [])
  await page.close()
})

test('AC-002：页面加载后 30 s 内、第一下竖栏就进运行时页并直接点按钮，同样切到会话页且不被启动期回选守卫弹回', { skip: realClaudeSkip('claude-code') ?? SKIP_REAL }, async () => {
  const page = await env.current.browser.newPage({ viewport: { width: 1400, height: 900 } })
  const loadedAt = Date.now()
  await page.goto(env.current.dsh.url)
  await openRuntime(page)
  const { command } = await adapter(page, 'claude-code')
  const confirm = await confirmOf(page, 'claude-code')
  assert.ok(Date.now() - loadedAt < 25_000, `前提：仍在加载后 30 s 内（已 ${String(Date.now() - loadedAt)} ms）`)
  await confirm.getByRole('button', { name: '打开终端' }).click()
  const sessionId = await shownSession(page)
  await waitTerminal(page, t => flat(t).includes(command), '预填 Claude Code 登录命令')
  await page.waitForTimeout(3000)
  assert.equal(await shownSession(page, 1000), sessionId, '3 s 后仍在会话页（没被切回工作面）')
  await page.close()
})

// ---------------------------------------------------------------- AC-006（T904）

test('AC-006：coreFacts.profileDir = dsh profile 目录；专用工作区里发过消息的会话不进会话面列表与全局搜索、不是成员会话、不产生任务', TODO_FR006, async () => {
  const page = await env.current.open()
  const facts = await callRemote<{ profileDir?: string }>(page, 'orkestProjection/coreFacts', { _input: {} })
  assert.equal(facts.profileDir, env.current.dsh.profileDir, 'IR-001：coreFacts.profileDir 等于 dsh profile 目录')
  const dir = join(env.current.dsh.profileDir, 'orkest', 'host-terminal')
  mkdirSync(dir, { recursive: true })
  // 对照会话放在显式登记的普通工作区里（BUG-20261123003）：dsh 0.2.1 的 initializeDefault 只在一个工作区、会话都没有时才建默认工作区，
  // 同文件前面的用例（AC-002 等）已建过工作区与会话时它恒返回 undefined——不能再依赖默认工作区。对照只需「专用工作区以外的普通工作区」。
  const controlDir = mkdtempSync(join(tmpdir(), 'f046-ac006-control-'))
  const controlWorkspaceId = await registerWorkspace(page, controlDir)
  const workspaceId = await registerWorkspace(page, dir)
  assert.notEqual(controlWorkspaceId, workspaceId, '前提：对照工作区与专用工作区不是同一个')
  const tasksBefore = (await callRemote<readonly unknown[]>(page, 'orkestProjection/taskList', { _input: {} })).length

  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  await page.locator('[data-native-filter="ready"]').waitFor({ timeout: 15_000 })
  const word = `hz${String(Date.now())}`
  // 正对照：默认工作区里同样发过一句的会话会列出、能搜到——下面的「没有」才不是空过。
  const control = await createNativeSession(page, `对照会话 ${word}`, { workspaceId: controlWorkspaceId })
  const hidden = await createNativeSession(page, `主机终端会话 ${word}`, { workspaceId, listed: false })
  await page.waitForTimeout(3000)
  const listed = await page.locator('[data-native-row]').evaluateAll(els => els.map(e => e.getAttribute('data-native-row')))
  assert.ok(listed.includes(control), '前提：对照会话列出')
  assert.equal(listed.includes(hidden), false, '专用工作区的非空白会话不进会话面列表（FR-006）')

  await page.click('[data-rail-item="task"]')
  await page.locator('[data-rail-search]').focus()
  await page.keyboard.press('Control+Shift+.')
  await page.locator('[data-command-search]').waitFor({ timeout: 10_000 })
  await page.fill('[data-command-search-input]', word)
  await page.locator(`[data-command-search-hit="native:${control}"]`).waitFor({ timeout: 15_000 })
  const hits = await page.locator('[data-command-search-hit]').evaluateAll(els => els.map(e => e.getAttribute('data-command-search-hit') ?? ''))
  assert.equal(hits.includes(`native:${hidden}`), false, '全局搜索搜不到它')
  await page.keyboard.press('Escape')

  const { ids } = await callRemote<{ ids: string[] }>(page, 'orkestProjection/memberSessionIds', { _input: {} })
  assert.equal(ids.includes(hidden), false, '不是成员会话（不被接管）')
  assert.equal((await callRemote<readonly unknown[]>(page, 'orkestProjection/taskList', { _input: {} })).length, tasksBefore, '不产生任务 / 派工')
  await page.close()
})

// ---------------------------------------------------------------- AC-005（T903 的 e2e 两例）

test('AC-005 跳转后：主机终端会话开满 8 个终端后再开，切回运行时页的 codex tab，显示原因、命令与「复制命令」', TODO, async () => {
  // 独立实例：开满的 8 个终端留在主机终端会话里，与共享实例里随后的弹窗登录（同一会话建登录终端）互相干扰（BUG-20261123001）
  const dsh = await startDsh({ executors: 'real', processEnv: { HOME: tempHome() } })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(dsh.url)
    await page.locator('[data-rail-item="runtime"]').waitFor({ timeout: 30_000 })
    const { errors } = watch(page)
    await grantClipboard(page)
    const { command } = await adapter(page, 'codex')
    // BUG-20261202001：每次点「打开终端」都等**这一次**打开的结局（预填 / 降级 / 被打断，取自 host-terminal.ts 的步骤日志），
    // 不能以「会话页可见且终端含命令」判定——第 2 次起页面上已有含命令的旧终端，判定在新终端预填之前就成立，测试随即切回
    // 运行时页把这次打开打断；负载高时连第 9 次的降级也被下一次点击覆盖，10 次循环里看不到降级区。
    const outcomes: string[] = []
    page.on('console', m => {
      const hit = /^\[orkest\] login-terminal: (prefilled|interrupted|degraded \S+)$/u.exec(m.text())
      if (hit?.[1] !== undefined) outcomes.push(hit[1])
    })
    let degraded = false
    for (let i = 0; i < 10 && !degraded; i++) {
      if (await page.locator('[data-runtime-head]:visible').count() === 0) await openRuntime(page)
      await openTab(page, 'codex')
      const confirm = await confirmOf(page, 'codex')
      const seen = outcomes.length
      await confirm.getByRole('button', { name: '打开终端' }).click()
      const started = Date.now()
      while (outcomes.length === seen) {
        assert.ok(Date.now() - started < 25_000, `第 ${String(i + 1)} 次打开：25 s 内既没预填也没降级`)
        await page.waitForTimeout(100)
      }
      const outcome = outcomes[seen] ?? ''
      if (outcome.startsWith('degraded ')) {
        assert.equal(outcome, 'degraded terminal-limit', `第 ${String(i + 1)} 次打开降级的原因`)
        assert.equal(i, 8, '前 8 次都开好、第 9 次才降级')
        await page.locator(`${DEGRADED}:visible`).first().waitFor({ timeout: 10_000 })
        degraded = true
        break
      }
      assert.equal(outcome, 'prefilled', `第 ${String(i + 1)} 次打开的结局`)
      await page.locator(SHOWN_SESSION).first().waitFor({ timeout: 10_000 })
      await waitTerminal(page, t => flat(t).includes(command), `第 ${String(i + 1)} 次打开预填命令`, 10_000)
    }
    assert.ok(degraded, '开满 8 个终端后再开应降级')
    const zone = page.locator(`${DEGRADED}:visible`).first()
    assert.equal(await zone.getAttribute('role'), 'alert')
    assert.ok((await zone.getAttribute('data-case') ?? '') !== '', '带 data-case')
    const text = await zone.innerText()
    assert.ok(text.startsWith('终端不可用：主机终端会话已开满 8 个终端，请在该会话页的右栏关闭不用的终端后重试'), `原因文案：${text}`)
    assert.ok(flat(text).includes(command), '显示命令全文')
    assert.equal(await page.locator('[data-rt-tab="codex"][aria-selected="true"]').count(), 1, '切回运行时页的 codex tab')
    assert.equal(await page.locator(SHOWN_SESSION).count(), 0)
    await zone.getByRole('button', { name: '复制命令' }).click()
    await page.waitForFunction(c => navigator.clipboard.readText().then(t => t === c), command, { timeout: 5_000 })
    assert.deepEqual(errors, [], '无未捕获异常')
  } finally {
    await browser.close()
    await dsh.stop()
  }
})

test('AC-005 跳转前（US-003）：停用 dsh 终端插件行后点「打开终端」，留在运行时页，写明「终端不可用：dsh 终端插件未启用」，给命令与「复制命令」', TODO, async () => {
  const dsh = await startDsh({ executors: 'real', processEnv: { HOME: tempHome() }, disabledRows: ['terminal-controller', 'ui-sidebar-terminal'] })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    const { errors } = watch(page)
    await page.goto(dsh.url)
    await page.locator('[data-rail-item="runtime"]').waitFor({ timeout: 30_000 })
    await grantClipboard(page)
    const { command } = await adapter(page, 'codex')
    // 改版新增断言：弹窗路径同样缺终端插件，弹窗先显示同一降级原因并给「改用终端」（design §7 改版降级）。
    const confirm = await confirmOf(page, 'codex', async dialog => {
      await page.waitForFunction(sel => (document.querySelector(sel) as HTMLElement | null)?.innerText.includes('终端不可用：dsh 终端插件未启用') === true, DIALOG('codex'), { timeout: 10_000 })
      assert.equal(await dialog.locator('[data-login-open-url]').count(), 0, '没有授权网址')
    })
    await confirm.getByRole('button', { name: '打开终端' }).click()
    const zone = page.locator(`${DEGRADED}:visible`).first()
    await zone.waitFor({ timeout: 10_000 })
    assert.equal(await zone.getAttribute('role'), 'alert')
    const text = await zone.innerText()
    assert.ok(text.startsWith('终端不可用：dsh 终端插件未启用'), `原因文案：${text}`)
    assert.ok(flat(text).includes(command), '显示命令全文')
    assert.equal(await page.locator('[data-runtime-head]').isVisible(), true, '留在运行时页')
    assert.equal(await page.locator(SHOWN_SESSION).count(), 0, '不跳转')
    await zone.getByRole('button', { name: '复制命令' }).click()
    await page.waitForFunction(c => navigator.clipboard.readText().then(t => t === c), command, { timeout: 5_000 })
    assert.deepEqual(errors, [], '无未捕获异常')
  } finally {
    await browser.close()
    await dsh.stop()
  }
})

// ---------------------------------------------------------------- 改版：弹窗登录（T928：AC-009 / AC-010 / AC-011 / SC-003；AC-012 未登录一侧）

test('AC-009 / SC-003 · codex：点「登录」不跳转、不开右栏，5 s 内弹窗显示官方授权网址与一次性码、「打开授权页」（新标签页）与复制；未登录不出重新登录确认步；取消即结束登录进程、不重新检查', TODO_T928, async () => {
  const page = await env.current.open()
  const { errors, rechecks } = watch(page)
  await grantClipboard(page)
  await adapter(page, 'codex')
  assert.doesNotMatch(await page.locator('[data-adapter-page="codex"]').innerText(), /CLI 登录 · 已登录/u, '前提：临时 HOME 下 codex 未登录')
  const before = new Set(cliPids('codex'))
  const { dialog, href, elapsed } = await openDialog(page, 'codex')
  assert.ok(elapsed <= 5_000, `SC-003：自点击起 5 s 内出现授权网址（实际 ${String(elapsed)} ms）`)
  assert.equal(await dialog.getAttribute('role'), 'dialog')
  assert.equal(await page.locator('[data-login-relogin-confirm]').count(), 0, 'AC-012：未登录时直接开始，不出重新登录确认步')
  assert.equal(href, CODEX_URL, '官方授权网址')
  const link = dialog.locator('[data-login-open-url]')
  assert.equal(await link.getAttribute('target'), '_blank', '新标签页打开')
  assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
  const code = dialog.locator('[data-login-code]')
  await code.waitFor({ timeout: 5_000 })
  const shownCode = (await code.innerText()).trim()
  assert.match(shownCode, /^[A-Z0-9]{4}-[A-Z0-9]{4,6}$/u, '一次性码')
  const text = await dialog.innerText()
  assert.match(text, /登录 \S/u, '标题「登录 <显示名>」')
  assert.ok(text.includes(hostname()), `写主机名 ${hostname()}`)
  assert.ok(text.includes('在浏览器打开授权页，输入下面的一次性码（15 分钟内有效）'), 'UX-004 codex 阶段文案')
  assert.equal(await dialog.locator('[data-login-code-input]').count(), 0, 'codex 没有授权码输入框（UX-003）')
  const copied = await copiedFrom(page, dialog)
  assert.ok(copied.includes(shownCode), `「复制」能复制一次性码：${JSON.stringify(copied)}`)
  assert.ok(copied.includes(CODEX_URL), `「复制」能复制授权网址：${JSON.stringify(copied)}`)
  await assertStayed(page)
  assert.ok(freshCli('codex', before).length > 0, '前提：codex 登录进程在跑（Orkest 在不显示的登录终端里执行了命令）')

  await dialog.locator('[data-login-cancel]').click()
  await dialog.waitFor({ state: 'detached', timeout: 5_000 })
  await untilNoCli(page, 'codex', before, '取消后结束登录进程')
  await page.waitForTimeout(1_000)
  assert.equal(rechecks(), 0, '取消不重新检查')
  await assertStayed(page)
  assert.deepEqual(errors, [])
  await page.close()
})

test('AC-009 / AC-010 · codex：CLI 进程结束（此处由测试结束它，不完成授权）后弹窗自动重新检查恰一次并显示「没有登录成功」，运行时页登录态随之刷新，登录终端关闭', TODO_T928, async () => {
  const page = await env.current.open()
  const { errors, rechecks } = watch(page)
  await adapter(page, 'codex')
  const probedBefore = await observedAtOf(page, 'codex')
  assert.ok(probedBefore > 0, '前提：codex 已有探测结论')
  const before = new Set(cliPids('codex'))
  const { dialog } = await openDialog(page, 'codex')
  const pids = freshCli('codex', before)
  assert.ok(pids.length > 0, '前提：codex 登录进程在跑')
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM') } catch { /* 已退出 */ } }
  const result = dialog.locator('[data-login-result]')
  await result.waitFor({ timeout: 30_000 })
  assert.equal(await result.getAttribute('data-login-result'), 'failed')
  assert.match(await result.innerText(), /没有登录成功/u, 'UX-004「没有登录成功：<原因>」')
  assert.equal(rechecks(), 1, 'CLI 结束后恰重新检查一次')
  assert.ok(await observedAtOf(page, 'codex') > probedBefore, '运行时页登录态随之刷新（探测时刻更新）')
  await untilNoCli(page, 'codex', before, '登录结束')
  await assertStayed(page)
  await page.waitForTimeout(1_000)
  assert.equal(rechecks(), 1, '不重复检查')
  assert.deepEqual(errors, [])
  await page.close()
})

test('AC-011 · Claude Code：弹窗有官方授权网址与授权码输入框（autocomplete="off"）、没有一次性码；提交假授权码后显示无效原因、输入框清空可重填、登录进程仍在等；取消后进程结束', { skip: realClaudeSkip('claude-code') ?? SKIP_REAL ?? REAL_LOGIN_SKIP }, async () => {
  const page = await env.current.open()
  const { errors, rechecks } = watch(page)
  await grantClipboard(page)
  await adapter(page, 'claude-code')
  const before = new Set(cliPids('claude-code'))
  const { dialog, href, elapsed } = await openDialog(page, 'claude-code')
  assert.ok(elapsed <= 5_000, `SC-003：自点击起 5 s 内出现授权网址（实际 ${String(elapsed)} ms）`)
  assert.equal(await page.locator('[data-login-relogin-confirm]').count(), 0, 'AC-012：登录态未知时直接开始，不出重新登录确认步')
  const url = new URL(href)
  assert.equal(url.protocol, 'https:')
  assert.ok(CLAUDE_HOSTS.some(h => url.hostname === h || url.hostname.endsWith(`.${h}`)), `官方授权域名：${url.hostname}`)
  assert.equal(await dialog.locator('[data-login-code]').count(), 0, 'Claude 没有一次性码')
  assert.ok((await dialog.innerText()).includes('在浏览器打开授权页，授权后把页面给出的授权码粘贴到下面'), 'UX-004 Claude 阶段文案')
  assert.ok((await copiedFrom(page, dialog)).includes(href), '「复制」能复制授权网址')
  const input = dialog.locator('[data-login-code-input]')
  await input.waitFor({ timeout: 10_000 })
  assert.equal(await input.getAttribute('autocomplete'), 'off', 'UX-003：关闭自动填充')

  await input.fill('orkest-e2e-invalid-code')
  await dialog.locator('[data-login-submit]').click()
  // F046-CODE-009：只认 Orkest 自己的拒码文案且仍在待输入阶段（CLI 原句出现在「没有登录成功」原因里不算）
  await dialog.locator('[data-login-phase="awaiting-user"]').filter({ hasText: '授权码无效，请确认完整复制后重新粘贴' }).waitFor({ timeout: 20_000 })
  assert.equal(await dialog.locator('[data-login-result]').count(), 0, '拒码后仍在待输入，没有结束')
  assert.equal(await input.inputValue(), '', '输入框清空待重填')
  assert.equal(await input.isEditable(), true, '可重填')
  assert.ok(freshCli('claude-code', before).length > 0, '登录进程仍在等待')
  assert.equal(rechecks(), 0)
  await assertStayed(page)

  await dialog.locator('[data-login-cancel]').click()
  await dialog.waitFor({ state: 'detached', timeout: 5_000 })
  await untilNoCli(page, 'claude-code', before, '取消后结束登录进程')
  assert.equal(rechecks(), 0, '取消不重新检查')
  assert.deepEqual(errors, [])
  await page.close()
})

test('AC-010 · 弹窗开着时切到别的面板（页面切走）：等同取消，登录进程结束、不重新检查', TODO_T928, async () => {
  const page = await env.current.open()
  const { errors, rechecks } = watch(page)
  await adapter(page, 'codex')
  const before = new Set(cliPids('codex'))
  await openDialog(page, 'codex')
  assert.ok(freshCli('codex', before).length > 0, '前提：codex 登录进程在跑')
  await page.click('[data-rail-item="task"]')
  await page.waitForSelector('[data-orkest-workbench]')
  await untilNoCli(page, 'codex', before, '切走后结束登录进程')
  assert.equal(rechecks(), 0)
  assert.deepEqual(errors, [])
  await page.close()
})

test('F046-CODE-001 · 弹窗开着时刷新页面：pagehide 即取消，登录进程结束（不留到主机空闲回收）', TODO_T928, async () => {
  const page = await env.current.open()
  await adapter(page, 'codex')
  const before = new Set(cliPids('codex'))
  await openDialog(page, 'codex')
  assert.ok(freshCli('codex', before).length > 0, '前提：codex 登录进程在跑')
  await page.reload()
  await page.locator('[data-rail-item="runtime"]').waitFor({ timeout: 30_000 })
  await untilNoCli(page, 'codex', before, '刷新后结束登录进程')
  await page.close()
})
