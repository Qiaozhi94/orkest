/**
 * F042 [TEST] T904（`US-004`，`AC-003` / `AC-009`）—— 项目图标与最近目录、参考仓 / 改主目录走同一目录选择（验收轨，先于 T008 / T011 / T016 立红灯）。
 *
 * 只依据 spec FR-003 / FR-009 / DR-002 / IR-004 / UX-002、design §3 / §6 与公开 Remote `orkestProjects/*`，不读产品实现。
 * 真机 e2e，`ORKEST_E2E=1` 才跑；起 dsh 一律隔离（`DSH_HOME=$(mktemp -d)`、独立 `ORKEST_E2E_PROFILE`，见 e2e/README.md）。
 * 每个 spec 文件一个 dsh 实例（端口不同 = 浏览器本地存储的来源不同），最近目录从空开始。
 *
 * ## 锚点契约（给实现轨；本文件用到的全部 `data-*`）
 *
 * 沿用：`[data-project-new]` / `[data-project-new-form]` / `[data-project-new-title]` / `[data-project-new-submit]` /
 * `[data-project-new-cancel]`（新建对话框）；`[data-project-pick="<projectId>"]`（左栏行）、`[data-project-name]`；
 * `[data-project-tab="settings"]`、`[data-project-info]`（项目信息卡）、`[data-project-save]`（信息卡保存）；
 * `[data-repo-add-open]`（「＋ 添加参考仓库」）、`[data-repo-add]`（确认添加）、`[data-repo-row]` / `[data-repo-role]`；
 * `[data-repo-change][data-repo-change-kind="free"]`（改主目录入口）、`[data-repo-change-submit]`（确认改主目录）；
 * `[data-dir-crumb]` / `[data-dir-entry]`（目录浏览的面包屑与子目录，BUG-20261109002）。
 *
 * F042 新增：
 * - 目录选择组件（与 T901 同一组）：`[data-dir-picker="<entry>"]`（`create` | `add_repo` | `set_primary`）、
 *   `[data-dir-picker-selected="<真实路径>"]`（BUG-20261201001 起没有路径输入框 `[data-dir-picker-path]`，经浏览选）。参考仓添加与改主目录打开的就是这个组件（替换原粘贴表单）。
 * - `[data-recent-dir="<真实路径>"]`：目录选择组件里的一条最近目录（按时间倒序排列）；失效或冲突的条目置灰——元素 `disabled` 或
 *   `aria-disabled="true"`——并在元素文本里写明原因（如「目录不存在」）；可用的条目点击即选中（出现对应的 `data-dir-picker-selected`）。
 * - `[data-project-badge]`：项目徽标，出现在左栏行（`[data-project-pick]` 内）与页头（`[data-project-header]` 内）；
 *   `data-project-badge-kind="icon"`（有图标，文本 = 该 emoji）或 `"symbol"`（无图标，文本 = 两字母项目符号）。
 * - `[data-project-header]`：项目面页头。
 * - `[data-project-icon-option="<emoji>"]`：预置 emoji 一行里的一项（新建对话框与设置 tab 信息卡各一组）；点击即选中该图标。
 *   新建对话框里图标选择收在名称左边的图标按钮 `[data-project-icon-button]` 里，先点开（BUG-20261112004）。
 * - `[data-project-icon-input]`：粘贴 emoji 的输入框，回车即选中；`[data-project-icon-clear]`：清除图标。
 *   设置 tab 里选中 / 清除后若 `[data-project-save]` 可用即点它保存（即时生效的实现不需要保存按钮，本文件两种都接受）。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Locator, Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import { createProjectDirect, listProjects, openProjects, pickProject } from './support/project-f042.ts'
import { browseTo } from './support/dir-picker.ts'
import { callRemote } from './support/remote.ts'

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orkest-f042-recent-')))
// BUG-20261201001：目录只经选择器选——dsh 的主目录指到用例根目录，浏览从这里逐级点进测试目录（e2e/support/dir-picker.ts）。
const env = useEnv({ processEnv: { HOME: root } })
after(() => { rmSync(root, { recursive: true, force: true }) })

function dir(name: string): string {
  const d = path.join(root, name)
  mkdirSync(d, { recursive: true })
  writeFileSync(path.join(d, 'README.md'), `# ${name}\n`)
  return d
}

/** 设置 tab 里的保存：可用才点（即时生效的实现没有待保存的改动）。 */
async function saveIfPending(page: Page): Promise<void> {
  const save = page.locator('[data-project-info] [data-project-save]')
  if (await save.count() > 0 && await save.isEnabled()) await save.click()
}

async function badgeOf(scope: Locator): Promise<{ kind: string | null; text: string }> {
  const badge = scope.locator('[data-project-badge]').first()
  try {
    await badge.waitFor({ timeout: 10_000 })
  } catch {
    assert.fail('没有项目徽标 [data-project-badge]（FR-009）')
  }
  return { kind: await badge.getAttribute('data-project-badge-kind'), text: (await badge.innerText()).trim() }
}

/** 等左栏行与页头的徽标都变成期望值。 */
async function expectBadge(page: Page, projectId: string, want: { kind: 'icon' | 'symbol'; text?: string }): Promise<void> {
  for (const scope of [`[data-project-pick="${projectId}"]`, '[data-project-header]']) {
    const ok = await page.waitForFunction(([sel, kind, text]) => {
      const b = document.querySelector(`${sel} [data-project-badge]`)
      return b !== null && b.getAttribute('data-project-badge-kind') === kind && (text === null || b.textContent?.trim() === text)
    }, [scope, want.kind, want.text ?? null] as const, { timeout: 10_000 }).then(() => true, () => false)
    if (!ok) {
      const got = await badgeOf(page.locator(scope))
      assert.fail(`${scope} 的徽标应为 ${want.kind}${want.text === undefined ? '' : ` ${want.text}`}，实际：${got.kind ?? '无'} ${got.text}`)
    }
  }
}

/**
 * 在某个入口的目录选择里经浏览走到目标，等它被选中（选中 = 检查通过且是真实路径）。BUG-20261201001：没有路径输入框，
 * 从主目录（= 用例根目录）逐级点进去。
 */
async function pickDir(page: Page, entry: 'create' | 'add_repo' | 'set_primary', target: string): Promise<void> {
  const picker = page.locator(`[data-dir-picker="${entry}"]`)
  try {
    await picker.waitFor({ timeout: 10_000 })
  } catch {
    assert.fail(`入口 ${entry} 没有打开共用目录选择 [data-dir-picker="${entry}"]（FR-003 / UX-002）`)
  }
  await browseTo(page, entry, root, target)
  await picker.locator(`[data-dir-picker-selected="${target}"]`).waitFor({ timeout: 10_000 })
}

interface Recent { readonly path: string; readonly disabled: boolean; readonly text: string }

/** 某个入口的最近目录（按显示顺序）；先等 `expectDisabled` 里的每条复核完置灰（复核是异步的），等不到也照常读出由断言指名。 */
async function recentsOf(page: Page, entry: 'create' | 'add_repo' | 'set_primary', expectDisabled: readonly string[] = []): Promise<Recent[]> {
  const sel = `[data-dir-picker="${entry}"] [data-recent-dir]`
  try {
    await page.locator(sel).first().waitFor({ timeout: 10_000 })
  } catch {
    assert.fail(`入口 ${entry} 的目录选择没有最近目录 [data-recent-dir]（FR-003）`)
  }
  for (const p of expectDisabled) {
    await page.waitForFunction(([s, v]) => {
      const el = Array.from(document.querySelectorAll(s)).find(e => e.getAttribute('data-recent-dir') === v) as HTMLButtonElement | undefined
      return el !== undefined && (el.disabled === true || el.getAttribute('aria-disabled') === 'true')
    }, [sel, p] as const, { timeout: 10_000 }).catch(() => undefined)
  }
  return page.locator(sel).evaluateAll(els => els.map(e => ({
    path: e.getAttribute('data-recent-dir') ?? '',
    disabled: (e as HTMLButtonElement).disabled === true || e.getAttribute('aria-disabled') === 'true',
    text: (e.textContent ?? '').trim(),
  })))
}

interface Rejected { readonly ok: false; readonly code: string }
const codeOf = (v: unknown): string => (typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false ? (v as Rejected).code : '（被接受）')

test('Remote 契约：createProject / updateProject 的 icon（设置、null 清除、非法拒绝），同键重试换图标不冲突（IR-004、DR-002、DR-003）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const key = `f042-icon-${String(Date.now())}`
  const target = dir('icon-remote')
  const made = await callRemote<{ project_id: string; icon?: string }>(page, 'orkestProjects/createProject', { input: { title: 'f042-icon-remote', path: target, icon: '🚀', idempotencyKey: key } })
  assert.equal(made.icon, '🚀', 'createProject 接受 optional icon')
  const retried = await callRemote<{ project_id: string; icon?: string }>(page, 'orkestProjects/createProject', { input: { title: 'f042-icon-remote', path: target, icon: '🦊', idempotencyKey: key } })
  assert.equal(codeOf(retried), '（被接受）', '同键重试只换图标不算冲突（DR-003）')
  assert.equal(retried.project_id, made.project_id)
  assert.equal(retried.icon, '🚀', '图标以首次为准')
  const set = await callRemote<{ icon?: string }>(page, 'orkestProjects/updateProject', { input: { projectId: made.project_id, icon: '🦊' } })
  assert.equal(set.icon, '🦊')
  const cleared = await callRemote<Record<string, unknown>>(page, 'orkestProjects/updateProject', { input: { projectId: made.project_id, icon: null } })
  assert.equal('icon' in cleared, false, 'null 清除即删字段')
  assert.equal(codeOf(await callRemote<unknown>(page, 'orkestProjects/updateProject', { input: { projectId: made.project_id, icon: 'ab' } })), 'invalid_input')
  assert.equal(codeOf(await callRemote<unknown>(page, 'orkestProjects/updateProject', { input: { projectId: made.project_id, icon: '🦊🦊' } })), 'invalid_input', '恰好一个字素')
  await page.close()
})

test('Remote 契约：inspectProjectDir 按入口查冲突（add_repo 缺 projectId 即 invalid_input、本项目主目录 repo_is_primary、别的项目主目录可作参考仓）（IR-002、FR-003）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const mine = await createProjectDirect(page, 'f042-entry-mine', dir('entry-mine'))
  const other = await createProjectDirect(page, 'f042-entry-other', dir('entry-other'))
  const inspect = (input: Record<string, unknown>): Promise<unknown> => callRemote<unknown>(page, 'orkestProjects/inspectProjectDir', { input })
  assert.equal(codeOf(await inspect({ path: mine.primary?.resolved_path, entry: 'add_repo' })), 'invalid_input', 'add_repo 缺 projectId')
  assert.equal(codeOf(await inspect({ path: mine.primary?.resolved_path, entry: 'add_repo', projectId: mine.project_id })), 'repo_is_primary')
  const asReference = await inspect({ path: other.primary?.resolved_path, entry: 'add_repo', projectId: mine.project_id })
  assert.equal(codeOf(asReference), '（被接受）', '别的项目的主目录可以作参考仓')
  assert.equal(codeOf(await inspect({ path: other.primary?.resolved_path, entry: 'set_primary', projectId: mine.project_id })), 'primary_in_use', '改主目录到别的项目的主目录被拒')
  await page.close()
})

test('设置与清除项目图标：左栏与页头显示 emoji，清除回落两字母符号且删掉字段（US-004 场景 1、FR-009）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const project = await createProjectDirect(page, 'f042-icon', dir('icon-proj'))
  assert.equal('icon' in project, false, '没设图标时字段缺省（DR-002）')
  await openProjects(page)
  await pickProject(page, project.project_id, 'f042-icon')
  await expectBadge(page, project.project_id, { kind: 'symbol' })

  await page.click('[data-project-tab="settings"]')
  await page.locator('[data-project-info]').waitFor({ timeout: 10_000 })
  const option = page.locator('[data-project-info] [data-project-icon-option]').first()
  try {
    await option.waitFor({ timeout: 10_000 })
  } catch {
    assert.fail('设置 tab 项目信息卡没有预置图标 [data-project-icon-option]（FR-009）')
  }
  const emoji = await option.getAttribute('data-project-icon-option') ?? ''
  assert.notEqual(emoji, '')
  await option.click()
  await saveIfPending(page)
  await expectBadge(page, project.project_id, { kind: 'icon', text: emoji })
  assert.equal((await listProjects(page)).find(p => p.project_id === project.project_id)?.icon, emoji)

  await page.locator('[data-project-info] [data-project-icon-input]').fill('🦊')
  await page.locator('[data-project-info] [data-project-icon-input]').press('Enter')
  await saveIfPending(page)
  await expectBadge(page, project.project_id, { kind: 'icon', text: '🦊' })
  assert.equal((await listProjects(page)).find(p => p.project_id === project.project_id)?.icon, '🦊')

  await page.locator('[data-project-info] [data-project-icon-clear]').click()
  await saveIfPending(page)
  await expectBadge(page, project.project_id, { kind: 'symbol' })
  const cleared = (await listProjects(page)).find(p => p.project_id === project.project_id)
  assert.equal(cleared !== undefined && 'icon' in cleared, false, '清除即删掉字段，不存空串（DR-002 / IR-004）')
  await page.close()
})


test('最近目录：三入口选过的目录按入口规则列出（新建排除已占主目录、添加参考仓照列别的项目主目录），被删目录置灰；参考仓与改主目录走同一目录选择（US-004 场景 2、AC-003）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dirA = dir('dir-a')
  const dirB = dir('dir-b')
  const dirE = dir('dir-e')
  const dirC = dir('dir-c')
  await openProjects(page)

  // 新建项目：经共用目录选择选 dir-a 建 p1。
  await page.click('[data-project-new]')
  await page.locator('[data-project-new-form]').waitFor({ timeout: 10_000 })
  await pickDir(page, 'create', dirA)
  await page.fill('[data-project-new-title]', 'f042-recent-1')
  await page.click('[data-project-new-submit]')
  const row1 = page.locator('[data-project-pick]').filter({ has: page.getByText('f042-recent-1', { exact: true }) })
  await row1.waitFor({ timeout: 10_000 })
  const p1 = await row1.getAttribute('data-project-pick') ?? ''

  // 添加参考仓（两次）：打开的是同一个目录选择，带浏览（面包屑）。
  await pickProject(page, p1, 'f042-recent-1')
  await page.click('[data-project-tab="settings"]')
  for (const target of [dirB, dirE]) {
    await page.click('[data-repo-add-open]')
    await pickDir(page, 'add_repo', target)
    assert.ok(await page.locator('[data-dir-picker="add_repo"] [data-dir-crumb]').count() > 0, '添加参考仓的目录选择有浏览入口（面包屑）')
    await page.click('[data-repo-add]')
    await page.locator(`[data-repo-row][data-repo-role="reference"]:has-text("${path.basename(target)}")`).waitFor({ timeout: 10_000 })
  }

  // 改主目录：另一个还没派过工的项目 p2。
  const p2 = await createProjectDirect(page, 'f042-recent-2', dir('dir-p2'))
  await page.reload()
  await openProjects(page)
  await pickProject(page, p2.project_id, 'f042-recent-2')
  await page.click('[data-project-tab="settings"]')
  await page.click('[data-repo-change][data-repo-change-kind="free"]')
  await pickDir(page, 'set_primary', dirC)
  assert.ok(await page.locator('[data-dir-picker="set_primary"] [data-dir-crumb]').count() > 0, '改主目录的目录选择有浏览入口（面包屑）')
  await page.click('[data-repo-change-submit]')
  await page.locator('[data-repo-row][data-repo-role="primary"]:has-text("dir-c")').waitFor({ timeout: 10_000 })
  assert.equal((await listProjects(page)).find(p => p.project_id === p2.project_id)?.primary?.resolved_path, dirC)

  rmSync(dirB, { recursive: true, force: true })

  // 新建项目：排除已被未归档项目占作主目录的 dir-a（p1）与 dir-c（p2）；dir-b 已删 → 置灰写原因。
  await page.reload()
  await openProjects(page)
  await page.click('[data-project-new]')
  await page.locator('[data-project-new-form]').waitFor({ timeout: 10_000 })
  const forCreate = await recentsOf(page, 'create', [dirB])
  assert.deepEqual(forCreate.map(r => r.path), [dirE, dirB], '按时间倒序；已占作主目录的 dir-a、dir-c 不列')
  assert.equal(forCreate[0]?.disabled, false)
  assert.equal(forCreate[1]?.disabled, true, '已删除的目录置灰、不能选')
  assert.match(forCreate[1]?.text ?? '', /目录不存在/u)
  await page.locator(`[data-dir-picker="create"] [data-recent-dir="${dirE}"]`).click()
  await page.locator(`[data-dir-picker="create"] [data-dir-picker-selected="${dirE}"]`).waitFor({ timeout: 10_000 })
  await page.click('[data-project-new-cancel]')

  // 添加参考仓（在 p2）：别的项目的主目录 dir-a 照常列出；本项目主目录 dir-c 排除。
  await pickProject(page, p2.project_id, 'f042-recent-2')
  await page.click('[data-project-tab="settings"]')
  await page.click('[data-repo-add-open]')
  const forAdd = await recentsOf(page, 'add_repo', [dirB])
  assert.deepEqual(forAdd.map(r => r.path), [dirE, dirB, dirA], '添加参考仓只排除本项目的主目录与参考仓')
  assert.deepEqual(forAdd.map(r => r.disabled), [false, true, false])
  await page.close()
})

test('新建对话框：选图标、经共用目录选择选目录建项目，记录带图标、左栏与页头显示（FR-009）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  const target = dir('dir-icon-new')
  await page.click('[data-project-new]')
  await page.locator('[data-project-new-form]').waitFor({ timeout: 10_000 })
  await pickDir(page, 'create', target)
  // BUG-20261112004：图标选择收进名称左边的图标按钮，点开才是预置 emoji / 粘贴 / 清除。
  await page.click('[data-project-new-form] [data-project-icon-button]')
  const option = page.locator('[data-project-new-form] [data-project-icon-option]').first()
  try {
    await option.waitFor({ timeout: 10_000 })
  } catch {
    assert.fail('新建对话框没有图标选择 [data-project-icon-option]（FR-009）')
  }
  const emoji = await option.getAttribute('data-project-icon-option') ?? ''
  await option.click()
  await page.fill('[data-project-new-title]', 'f042-icon-new')
  await page.click('[data-project-new-submit]')
  await page.locator('[data-project-pick]:has-text("f042-icon-new")').waitFor({ timeout: 10_000 })
  const made = (await listProjects(page)).find(p => p.title === 'f042-icon-new')
  assert.ok(made !== undefined)
  assert.equal(made.icon, emoji, '新建时选的图标写进记录')
  await pickProject(page, made.project_id, 'f042-icon-new')
  await expectBadge(page, made.project_id, { kind: 'icon', text: emoji })
  await page.close()
})
