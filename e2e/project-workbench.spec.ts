/**
 * F012 [TEST] T103（`US-002` / `US-003` / `US-005`，`AC-001` / `AC-002` / `AC-010` / `AC-011`）—— 项目面浏览器旅程：
 * 建项目、加参考仓、新建页选项目发送并核对任务真的带项目、给旧任务在任务头改项目、看文件、改已不存在的主目录、归档。
 * 真机 e2e，`ORKEST_E2E=1` 才跑。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import path from 'node:path'

import type { Page } from 'playwright'
import { openProjectManagement } from './support/project-f042.ts'

import type { DispatchState } from '../packages/core-domain/src/model.ts'

import { newTask, openMemberProcess, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { browseTo, chooseDir } from './support/dir-picker.ts'
import { callRemote } from './support/remote.ts'

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orkest-f012-')))
// BUG-20261201001：目录只经选择器选——dsh 的主目录指到用例根目录，浏览从这里逐级点进测试目录（e2e/support/dir-picker.ts）。
const env = useEnv({ processEnv: { HOME: root } })
after(() => { rmSync(root, { recursive: true, force: true }) })

function repoDir(name: string): string {
  const dir = path.join(root, name)
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  mkdirSync(path.join(dir, '.git'), { recursive: true })
  writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`)
  writeFileSync(path.join(dir, 'src', 'main.ts'), `export const name = '${name}'\n`)
  return dir
}

interface Row { readonly taskId: string; readonly roomId?: string; readonly projectId?: string; readonly projectLocked?: true; readonly title: string }
const taskRows = (page: Page): Promise<readonly Row[]> => callRemote<readonly Row[]>(page, 'orkestProjection/taskList', { _input: {} })

interface DispatchWire { readonly dispatch_id: string; readonly state: DispatchState; readonly failure_code?: string }

/** 在途的派工状态：与 core-domain `state-machine.ts` 的 `IN_FLIGHT_STATES` 一致（`proposed` 还没派出，终态即可继续）。 */
const IN_FLIGHT: readonly DispatchState[] = ['pending_start', 'submitted']

/** 等标题以 `prefix` 开头的任务里至少有一条派工、且没有在途的（`pending_start` / `submitted`），返回这时的全部派工。 */
async function waitNoneInFlight(page: Page, prefix: string, ms = 30_000): Promise<readonly DispatchWire[]> {
  const roomId = (await taskRows(page)).find(r => r.title.startsWith(prefix))?.roomId
  assert.ok(roomId !== undefined, `找不到「${prefix}」任务的 Room`)
  const deadline = Date.now() + ms
  for (;;) {
    const { dispatches } = await callRemote<{ dispatches: readonly DispatchWire[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
    if (dispatches.length > 0 && !dispatches.some(d => IN_FLIGHT.includes(d.state))) return dispatches
    assert.ok(Date.now() < deadline, `「${prefix}」的派工未在 ${String(ms)}ms 内离开在途状态：${JSON.stringify(dispatches)}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

/**
 * 等标题以 `prefix` 开头的任务里已有的派工都不在途（F042-CODE-005：只等 `pending_start` / `submitted`），并断言没有失败 / 取消的。
 * 删项目目录之前用：交付还在途时删目录，交付以 `workspace_unavailable` 失败、项目锁随之解除，后面的断言就不成立了
 * （对照见文末「派出后立即删目录」用例）。
 */
async function waitDispatchesSettled(page: Page, prefix: string, ms = 30_000): Promise<void> {
  const dispatches = await waitNoneInFlight(page, prefix, ms)
  assert.deepEqual(dispatches.filter(d => d.state === 'failed' || d.state === 'cancelled'), [], `「${prefix}」的派工应已结算`)
}

/** 老成员续派：选「实现」（实现之后缺省是验证，会派给新成员）。 */
async function continueMember(page: Page, body: string): Promise<void> {
  await pickMode(page, 'implement')
  await send(page, body, ['p:'])
}

async function openProjects(page: Page): Promise<void> {
  await page.click('[data-rail-item="project"]')
  await page.locator('[data-project-surface]').waitFor({ timeout: 10_000 })
}

/** BUG-20261109002：新建项目对话框——经浏览选目录（BUG-20261201001：没有路径输入框），等选中即检查完成（名称跟随目录名），再创建。 */
async function createProject(page: Page, dir: string): Promise<string> {
  await page.click('[data-project-new]')
  await chooseDir(page, 'create', root, dir)
  await page.locator(`[data-project-new-selected="${dir}"][data-project-new-git]`).waitFor({ timeout: 10_000 })
  await page.click('[data-project-new-submit]')
  const name = path.basename(dir)
  const pick = page.locator(`[data-project-pick]:has-text("${name}")`)
  await pick.waitFor({ timeout: 10_000 })
  const id = await pick.getAttribute('data-project-pick')
  assert.ok(id !== null)
  await page.locator(`[data-project-name]:has-text("${name}")`).waitFor({ timeout: 10_000 })
  return id
}

test('空态 → 选了不能用的目录说明原因 → 建项目；页签按 v2.0 排列且未接入功能禁用（AC-011）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  await page.locator('[data-project-state="empty"]').waitFor({ timeout: 10_000 })
  await page.click('[data-project-new]')
  // BUG-20261201001：没有路径输入框；选主目录本身（范围太大）被拒、写明原因
  await page.locator('[data-dir-picker="create"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-project-new-form] input[data-dir-picker-path], [data-project-new-form] input[data-project-new-path]').count(), 0, '不许粘贴路径')
  await browseTo(page, 'create', root, root)
  await page.locator('[data-project-new-error][data-dir-picker-reason="dangerous_root"]').waitFor({ timeout: 10_000 })
  assert.notEqual((await page.locator('[data-project-new-error]').innerText()).trim(), '')
  assert.equal(await page.locator('[data-project-new-submit]').isDisabled(), true, '被拒的目录不能创建')
  await page.click('[data-project-new-cancel]')
  assert.equal(await page.locator('[data-project-pick]').count(), 0, '被拒的目录不建项目')
  await page.reload()
  await openProjects(page)

  const id = await createProject(page, repoDir('alpha'))
  assert.notEqual(id, '')
  // F056（FR-010 / AC-012 / T030）：项目页签首位新增默认「概览」。
  assert.deepEqual(await page.locator('[data-project-tab]').evaluateAll(els => els.map(e => [e.getAttribute('data-project-tab'), e.getAttribute('aria-disabled')])), [
    ['overview', null], ['files', null], ['knowledge', 'true'], ['skills', 'true'], ['spaces', 'true'], ['settings', null],
  ])
  assert.deepEqual(await page.locator('[data-project-tab]').allTextContents(), ['概览', '文件', '记忆', '默认 Skills', '工作区', '设置'])
  assert.equal(await page.locator('[data-project-tab]:disabled').count(), 3)
  assert.equal(await page.locator('[data-project-home]').isDisabled(), true)
  await page.close()
})

test('文件 tab：不列 .git，按需展开，只读预览，过滤；根外符号链接不可打开（AC-010）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  symlinkSync('/etc/hostname', path.join(root, 'alpha', 'escape'))
  await openProjects(page)
  await page.locator('[data-project-pick]').first().click()
  // F056（FR-010 / AC-012 / T030）：项目默认落到「概览」，显式切到「文件」页签再测文件树。
  await page.click('[data-project-tab="files"]')
  const tree = page.locator('[data-tree]')
  await tree.locator('[data-tree-path="README.md"]').waitFor({ timeout: 10_000 })
  assert.equal(await tree.locator('[data-tree-path=".git"]').count(), 0, '不列 .git')
  assert.equal(await tree.locator('[data-tree-path="src/main.ts"]').count(), 0, '目录按需展开')
  await tree.locator('[data-tree-path="src"]').click()
  await tree.locator('[data-tree-path="src/main.ts"]').click()
  await page.locator('[data-file-preview-body]:has-text("alpha")').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-file-preview] textarea, [data-file-preview] input').count(), 0, '只读，没有编辑入口')
  const code = page.locator('pre[data-file-preview-body]')
  await code.waitFor()
  assert.deepEqual(await code.evaluate(el => [getComputedStyle(el).padding, getComputedStyle(el).fontSize]), ['16px', '13px'])
  assert.ok((await page.locator('[data-file-preview]').boundingBox())!.height < (await page.locator('[data-project-files]').boundingBox())!.height)
  assert.equal(await tree.locator('[data-tree-path="escape"]').isDisabled(), true, '根外链接不可打开')
  assert.match(await tree.locator('[data-tree-path="escape"]').getAttribute('title') ?? '', /项目目录之外/u)
  await page.fill('[data-tree-filter]', 'main')
  await tree.locator('[data-tree-path="README.md"]').waitFor({ state: 'detached', timeout: 5_000 })
  assert.equal(await tree.locator('[data-tree-path="src/main.ts"]').count(), 1, '命中的文件和它的目录留着')
  rmSync(path.join(root, 'alpha', 'escape'))
  await page.close()
})

test('项目菜单的管理页四段；加参考仓后写明只读是约定（AC-001 / AC-011）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  await page.locator('[data-project-pick]').first().click()
  await openProjectManagement(page)
  for (const sel of ['[data-project-info]', '[data-project-repos]', '[data-file-access-note]', '[data-project-manage]']) await page.locator(sel).waitFor({ timeout: 10_000 })
  const primary = page.locator('[data-repo-row][data-repo-role="primary"]')
  await primary.waitFor({ timeout: 10_000 })
  assert.match(await primary.innerText(), /读写/u)
  // F012-CODE-001：还没派过工，主目录可直接改（FR-003、AC-002），不提示换会话。
  await page.click('[data-repo-change][data-repo-change-kind="free"]')
  assert.match(await page.locator('[data-repo-change-warning="free"]').innerText(), /可以直接改/u)
  await page.click('[data-repo-change-cancel]')
  // BUG-20261110003：照基线「＋ 添加参考仓库」在段头。F042 T011：点开的是与新建项目同一个目录选择（选中即检查；BUG-20261201001 起只经浏览选）。
  await page.click('[data-repo-add-open]')
  const beta = repoDir('beta')
  await chooseDir(page, 'add_repo', root, beta)
  await page.click('[data-repo-add]')
  const reference = page.locator('[data-repo-row][data-repo-role="reference"]')
  await reference.waitFor({ timeout: 10_000 })
  assert.match(await reference.innerText(), /只读（约定，不强制）/u) // F042 FR-010 返修：照基线文案
  assert.match(await page.locator('[data-file-access-note]').innerText(), /不强制/u)
  // 再选同一个目录：已是这个项目的参考仓，写明原因（BUG-20261201001 起选不到不存在的目录，改用重复）
  await page.click('[data-repo-add-open]')
  await browseTo(page, 'add_repo', root, beta)
  await page.locator('[data-dir-picker="add_repo"] [data-dir-picker-reason="repo_duplicate"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-repo-add]').isDisabled(), true, '检查不通过不能添加')
  await page.close()
})

test('新建页选项目发送：任务真的带项目；任务头显示并锁定，写明原因（AC-002）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const projects = await callRemote<readonly { project_id: string; title: string }[]>(page, 'orkestProjects/listProjects', { input: {} })
  const alpha = projects.find(p => p.title === 'alpha')
  assert.ok(alpha !== undefined)
  await page.locator('[data-task-new]').click()
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  await page.locator('[data-new-entry-project-menu]').click()
  await page.locator(`[data-new-entry-project="${alpha.project_id}"]`).click()
  assert.match(await page.locator('[data-new-entry-chip="project"]').innerText(), /alpha/u)
  await page.waitForFunction(() => (document.querySelector('[data-new-entry-combo-menu]')?.getAttribute('data-new-entry-combo-menu') ?? '') !== '', undefined, { timeout: 20_000 })
  const goal = `带项目发送 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', goal)
  await page.locator('[data-new-entry-send]').click()
  await page.locator(`[data-task-title]:has-text("${goal.slice(0, 20)}")`).waitFor({ timeout: 20_000 })
  const row = (await taskRows(page)).find(r => r.title.startsWith(goal.slice(0, 20)))
  assert.equal(row?.projectId, alpha.project_id)
  assert.equal(row?.projectLocked, true)
  await page.locator(`[data-task-project-link="${alpha.project_id}"]`).waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-task-project]').getAttribute('title') ?? '', /不能再更换/u)
  assert.equal(await page.locator('[data-task-project-change]').count(), 0, '锁定后不给更换入口')
  await page.locator(`[data-task-project-link="${alpha.project_id}"]`).click()
  await page.locator('[data-project-name]:has-text("alpha")').waitFor({ timeout: 10_000 })
  await page.close()
})

test('无派工的已有任务可在任务头改项目与去掉项目（AC-002）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  const gammaId = await createProject(page, repoDir('gamma'))
  await page.click('[data-rail-item="task"]')
  const projects = await callRemote<readonly { project_id: string; title: string }[]>(page, 'orkestProjects/listProjects', { input: {} })
  const alpha = projects.find(p => p.title === 'alpha')
  assert.ok(alpha !== undefined)
  const goal = `无派工的旧任务 ${String(Date.now())}`
  await newTask(page, goal, alpha.project_id)
  const taskOf = async () => (await taskRows(page)).find(r => r.title.startsWith(goal.slice(0, 20)))
  assert.equal((await taskOf())?.projectId, alpha.project_id)
  assert.equal((await taskOf())?.projectLocked, undefined)
  await page.locator('[data-task-project-change]').click()
  await page.locator(`[data-task-project-option="${gammaId}"]`).click()
  await page.locator(`[data-task-project-link="${gammaId}"]`).waitFor({ timeout: 10_000 })
  assert.equal((await taskOf())?.projectId, gammaId)
  await page.locator('[data-task-project-change]').click()
  await page.getByRole('menuitem', { name: '不归属项目' }).click()
  await page.locator('[data-task-project=""]').waitFor({ timeout: 10_000 })
  assert.equal((await taskOf())?.projectId, undefined, '派工前可以去掉项目')
  await page.close()
})

test('主目录不存在：写明状态，改路径前先提示老成员换新会话，改后恢复（AC-001 / DOC-013）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  // F012-CODE-001：已派过工、主目录还在——不给入口，写明原因（US-002 场景 5）。
  await page.locator('[data-project-pick]:has-text("alpha")').click()
  await openProjectManagement(page)
  await page.locator('[data-repo-change-locked]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-repo-change-locked]').innerText(), /要换目录请新建项目/u)
  assert.equal(await page.locator('[data-repo-change]').count(), 0, '锁定且目录还在：不给改路径')
  // 删目录之前等「带项目发送」那条派工结算：还在交付就删，交付以 workspace_unavailable 失败、锁随之解除（F012 遗留时序竞态）。
  await waitDispatchesSettled(page, '带项目发送')

  // BUG-20261202002：profile 换机后，记录的路径经符号链接仍在、真实路径变了——锁定时只给「改用真实路径」，文件 tab 写清指向哪。
  const alphaReal = path.join(root, 'alpha-real')
  renameSync(path.join(root, 'alpha'), alphaReal)
  symlinkSync(alphaReal, path.join(root, 'alpha'))
  await page.reload()
  await openProjects(page)
  await page.locator('[data-project-pick]:has-text("alpha")').click()
  await page.click('[data-project-tab="files"]')
  await page.locator('[data-project-files]:has-text("经符号链接指向")').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-project-files]').innerText(), /alpha-real[\s\S]*设置/u)
  await openProjectManagement(page)
  const relinked = page.locator('[data-repo-relinked]')
  await relinked.waitFor({ timeout: 10_000 })
  assert.match(await relinked.innerText(), /alpha-real[\s\S]*换一次新会话/u)
  assert.equal(await page.locator('[data-repo-change]').count(), 0, '锁定：仍不给任意改路径')
  assert.equal(await page.locator('[data-repo-change-locked]').count(), 0, '这时给的是「改用真实路径」，不写「不能修改」')
  await page.click(`[data-repo-relink="${alphaReal}"]`)
  await page.locator('[data-repo-change-locked]').waitFor({ timeout: 10_000 })
  assert.equal(await relinked.count(), 0, '落到真实路径后不再提示')
  assert.match(await page.locator('[data-repo-row][data-repo-role="primary"]').innerText(), /alpha-real/u)
  await page.click('[data-project-tab="files"]')
  await page.locator('[data-project-files] [data-tree] [data-tree-path]').first().waitFor({ timeout: 10_000 })

  rmSync(path.join(root, 'alpha'), { force: true })
  rmSync(alphaReal, { recursive: true, force: true })
  await page.reload()
  await openProjects(page)
  await page.locator('[data-project-pick]:has-text("alpha")').click()
  await openProjectManagement(page)
  const primary = page.locator('[data-repo-row][data-repo-role="primary"]')
  await page.locator('[data-repo-row][data-repo-role="primary"][data-repo-status="missing"]').waitFor({ timeout: 10_000 })
  assert.match(await primary.innerText(), /路径不存在/u)
  await page.click('[data-repo-change][data-repo-change-kind="after_missing"]')
  assert.match(await page.locator('[data-repo-change-warning="after_missing"]').innerText(), /换新会话/u)
  const moved = repoDir('alpha-moved')
  await chooseDir(page, 'set_primary', root, moved)
  await page.click('[data-repo-change-submit]')
  await page.locator('[data-repo-row][data-repo-role="primary"][data-repo-status="available"]').waitFor({ timeout: 10_000 })
  assert.match(await primary.innerText(), /alpha-moved/u)

  // 老成员续派：换新会话并写明原因，再派一次事件行还在（AC-005）。
  const task = (await taskRows(page)).find(r => r.title.startsWith('带项目发送'))
  assert.ok(task !== undefined)
  await page.click('[data-rail-item="task"]')
  await page.locator(`[data-task-row="${task.taskId}"]`).click()
  await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 10_000 })
  await continueMember(page, '主目录改过之后续派')
  const note = page.locator('[data-workspace-rotated]')
  await note.waitFor({ timeout: 20_000 })
  assert.match(await note.innerText(), /项目主目录改过，这次换了新会话/u)
  // 等这一条结算再续派：结算会把派工面板的缺省行为改成「检视」，与选「实现」撞在一起就不是续派了。
  await page.locator('[data-dispatch-row]').nth(1).and(page.locator('[data-dispatch-state="settled"]')).waitFor({ timeout: 20_000 })
  await continueMember(page, '之后再派一次')
  await page.locator('[data-dispatch-row]').nth(2).waitFor({ timeout: 20_000 })
  assert.equal(await note.count(), 1, '后续派工之后事件行仍在，且不重复')

  // 「这次给了它什么」写参考仓；移除之后历史派工照常写出名字（AC-008）。
  await openMemberProcess(page.locator('[data-dispatch-row]').first())
  const given = page.locator('[data-given-role="reference_repos"]').first()
  await given.waitFor({ state: 'attached', timeout: 10_000 })
  assert.match(await given.textContent() ?? '', /beta/u)
  const project = (await callRemote<readonly { project_id: string; title: string; references: readonly { repo_id: string }[] }[]>(page, 'orkestProjects/listProjects', { input: {} })).find(p => p.title === 'alpha')
  assert.ok(project?.references[0] !== undefined)
  await callRemote(page, 'orkestProjects/removeRepo', { input: { projectId: project.project_id, repoId: project.references[0].repo_id } })
  await page.reload()
  await page.locator(`[data-task-row="${task.taskId}"]`).click()
  await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 10_000 })
  await openMemberProcess(page.locator('[data-dispatch-row]').first())
  await page.waitForFunction(() => /beta（已移除）/u.test(document.querySelector('[data-given-role="reference_repos"]')?.textContent ?? ''), undefined, { timeout: 10_000 })
  await page.close()
})

test('归档：离开列表、新建页不再可选、归档视图可恢复（AC-001）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  const pick = page.locator('[data-project-pick]:has-text("gamma")')
  const id = await pick.getAttribute('data-project-pick')
  assert.ok(id !== null)
  await pick.click()
  await openProjectManagement(page)
  await page.click('[data-project-archive]')
  await page.locator(`[data-project-pick="${id}"]`).waitFor({ state: 'detached', timeout: 10_000 })
  await page.click('[data-rail-item="task"]')
  await page.locator('[data-task-new]').click()
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  await page.locator('[data-new-entry-project-menu]').click()
  await page.locator('[data-new-entry-project="__no_project__"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-new-entry-project="${id}"]`).count(), 0)
  await page.keyboard.press('Escape')
  await openProjects(page)
  await page.click('[data-project-archived-toggle]')
  await page.locator(`[data-project-pick="${id}"]`).click()
  await openProjectManagement(page)
  await page.click('[data-project-restore]')
  await page.locator('[data-project-archive]').waitFor({ timeout: 10_000 })
  await page.close()
})

test('BUG-20261109002：新建项目对话框——浏览目录、新建文件夹、选中即检查（git / 非 git / 已占用），名称跟随目录、可改，描述写入', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  const browseRoot = path.join(root, 'browse')
  repoDir('browse/delta')
  mkdirSync(path.join(browseRoot, 'plain'), { recursive: true })
  mkdirSync(path.join(browseRoot, '.hidden-dir'), { recursive: true })
  await page.click('[data-project-new]')
  const dialog = page.locator('[data-project-new-form]')
  await dialog.waitFor({ timeout: 10_000 })
  assert.equal(await dialog.getAttribute('data-project-new-mode'), 'browse', '本机宿主是 browse 形态（无 zenity / kdialog）')
  assert.equal(await page.locator('[data-project-new-submit]').isDisabled(), true, '没选目录不能创建')

  // 浏览到那一层：列出子目录，隐藏目录默认不显示；选中卡片写明目录名与所在机器（BUG-20261201001）
  await browseTo(page, 'create', root, browseRoot)
  await page.locator(`[data-project-new-selected="${browseRoot}"][data-project-new-git="none"]`).waitFor({ timeout: 10_000 })
  assert.deepEqual(await page.locator('[data-dir-entry]').evaluateAll(els => els.map(e => e.getAttribute('data-dir-entry'))), ['delta', 'plain'])
  assert.equal(await page.locator('[data-dir-picker="create"] [data-dir-card-name]').innerText(), 'browse')
  assert.equal(await page.locator('[data-dir-picker="create"] [data-dir-card-path]').innerText(), browseRoot)
  assert.match(await page.locator('[data-dir-picker="create"] [data-dir-card-host]').innerText(), new RegExp(`在 ${hostname().replaceAll('.', '\\.')}`, 'u'))
  await page.check('[data-dir-show-hidden]')
  assert.deepEqual(await page.locator('[data-dir-entry]').evaluateAll(els => els.map(e => e.getAttribute('data-dir-entry'))), ['.hidden-dir', 'delta', 'plain'])
  assert.equal(await page.inputValue('[data-project-new-title]'), 'browse', '名称跟随目录名')
  assert.equal(await page.locator('[data-project-new-line="git"][data-tone="warn"]').count(), 1, '不是 git 仓库要提示')
  assert.match(await page.locator('[data-project-new-line="direct"]').innerText(), /直接修改这个目录/u)

  // 点进 git 仓库：名称跟着变，git 判断为仓库根
  await page.click('[data-dir-entry="delta"]')
  await page.locator(`[data-project-new-selected="${path.join(browseRoot, 'delta')}"][data-project-new-git="repo_root"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.inputValue('[data-project-new-title]'), 'delta')
  // 面包屑回到上一层，再新建文件夹：自动进入并选中
  await page.click(`[data-dir-crumb="${browseRoot}"]`)
  await page.locator(`[data-project-new-selected="${browseRoot}"][data-project-new-git]`).waitFor({ timeout: 10_000 })
  await page.click('[data-dir-mkdir]')
  await page.fill('[data-dir-mkdir-name]', 'fresh')
  await page.click('[data-dir-mkdir-confirm]')
  const fresh = path.join(browseRoot, 'fresh')
  await page.locator(`[data-project-new-selected="${fresh}"][data-project-new-git="none"]`).waitFor({ timeout: 10_000 })
  // 用户改过名称后，换目录不再覆盖
  await page.fill('[data-project-new-title]', '新项目甲')
  await page.fill('[data-project-new-description]', '浏览建的项目')
  await page.click(`[data-dir-crumb="${browseRoot}"]`)
  await page.click('[data-dir-entry="delta"]')
  await page.locator(`[data-project-new-selected="${path.join(browseRoot, 'delta')}"][data-project-new-git="repo_root"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.inputValue('[data-project-new-title]'), '新项目甲')
  await page.click('[data-project-new-submit]')
  const pick = page.locator('[data-project-pick]:has-text("新项目甲")')
  await pick.waitFor({ timeout: 10_000 })
  const made = (await callRemote<readonly { project_id: string; title: string; description?: string; primary?: { resolved_path: string } }[]>(page, 'orkestProjects/listProjects', { input: {} }))
    .find(p => p.title === '新项目甲')
  assert.equal(made?.description, '浏览建的项目')
  assert.equal(made?.primary?.resolved_path, path.join(browseRoot, 'delta'))

  // 同一目录再建：选中即标「已占用」并点名，不能创建
  await page.click('[data-project-new]')
  await browseTo(page, 'create', root, path.join(browseRoot, 'delta'))
  await page.locator('[data-project-new-line="in_use"][data-tone="block"]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-project-new-line="in_use"]').innerText(), /新项目甲/u)
  assert.equal(await page.locator('[data-project-new-submit]').isDisabled(), true)
  await page.click('[data-project-new-cancel]')
  await page.close()
})

/**
 * F042-CODE-005 对照（默认跳过；`F042_RACE_CONTROL=1` 与 `ORKEST_E2E=1` 一起设才跑）：「主目录不存在」用例为什么要先 `waitDispatchesSettled` 再删目录。
 * 派出后**立即**删主目录：交付以 `workspace_unavailable` 失败、项目锁随之解除，「锁定且目录还在」那一段就不成立（tasks T018 证据里的 RED）。
 * 本用例断言这一竞态确实发生；哪天它不再发生（交付不再因目录消失而失败、或锁不随失败解除），说明那处等待可以重新评估。
 * 手动开启：`ORKEST_E2E=1 F042_RACE_CONTROL=1 DSH_HOME=$(mktemp -d) ORKEST_E2E_PROFILE=<独立名> node --test e2e/project-workbench.spec.ts`。
 */
const RACE_SKIP = SKIP ?? (process.env.F042_RACE_CONTROL === '1' ? undefined : '对照用例：设 F042_RACE_CONTROL=1 才跑（见注释）')
test('F042-CODE-005 对照：派出后立即删主目录 → 交付以 workspace_unavailable 失败、项目锁解除', { skip: RACE_SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  const dir = repoDir('race-ctl')
  const projectId = await createProject(page, dir)
  await page.click('[data-rail-item="task"]')
  await page.locator('[data-task-new]').click()
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  await page.locator('[data-new-entry-project-menu]').click()
  await page.locator(`[data-new-entry-project="${projectId}"]`).click()
  await page.waitForFunction(() => (document.querySelector('[data-new-entry-combo-menu]')?.getAttribute('data-new-entry-combo-menu') ?? '') !== '', undefined, { timeout: 20_000 })
  const goal = `竞态对照 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', goal)
  await page.locator('[data-new-entry-send]').click()
  rmSync(dir, { recursive: true, force: true }) // 不等派工结算
  await page.locator(`[data-task-title]:has-text("${goal.slice(0, 12)}")`).waitFor({ timeout: 20_000 })
  const dispatches = await waitNoneInFlight(page, goal.slice(0, 12))
  assert.deepEqual(dispatches.map(d => [d.state, d.failure_code]), [['failed', 'workspace_unavailable']], '派出后立即删目录：交付失败')
  const row = (await taskRows(page)).find(r => r.title.startsWith(goal.slice(0, 12)))
  assert.equal(row?.projectLocked, undefined, '交付失败，项目锁随之解除')
  await page.close()
})

test('BUG-20261211012：行内归档和删除，确认后从列表消失但目录保留', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dir = repoDir('删除验收')
  const project = await callRemote<{ project_id: string }>(page, 'orkestProjects/createProject', { input: { path: dir, title: '删除验收', idempotencyKey: 'project-delete-e2e' } })
  await page.click('[data-rail-item="project"]')
  const row = page.locator(`[data-project-pick="${project.project_id}"]`)
  const menu = page.locator(`[data-project-row-menu="${project.project_id}"]`)
  await row.click()
  await menu.click()
  await page.locator('[data-project-quick-archive]').click()
  await row.waitFor({ state: 'detached' })
  await page.click('[data-project-archived-toggle]')
  await row.click()
  await page.locator('[data-project-archived-badge]').waitFor()
  await menu.click()
  page.once('dialog', dialog => dialog.dismiss())
  await page.locator('[data-project-quick-delete]').click()
  assert.equal(await row.count(), 1)
  await menu.click()
  page.once('dialog', async dialog => { assert.match(dialog.message(), /磁盘目录和文件会保留/u); await dialog.accept() })
  await page.locator('[data-project-quick-delete]').click()
  await row.waitFor({ state: 'detached' })
  assert.equal(realpathSync(path.join(dir, 'README.md')), path.join(dir, 'README.md'))
  await page.close()
})
