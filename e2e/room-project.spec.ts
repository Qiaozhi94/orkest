/**
 * F053 T903 [TEST]（`US-001` / `US-003`，`AC-006` / `AC-007`；`FR-005` / `FR-006` / `UX-001` / `UX-003`）—— 独立会话归属项目的浏览器旅程：
 * - 会话面「开始一个会话」（独立上下文）有项目选择；选项目发送 → 建出的独立会话属于该项目、首派在项目主目录；
 *   左栏「独立」档里它出现在该项目的分节；再开新建页缺省是上一次在会话页的选择，任务页的缺省不受影响（两个键分开记）；
 * - 项目会话头：有所属项目行、可跳项目面、没有工作目录行；无项目独立会话照旧有工作目录行、没有项目行；
 * - 转成任务确认框写明「新任务属于项目 <名称>」，确认后新任务带项目且已锁定；无项目会话的确认框不写；
 * - 任务内新会话页没有项目选择（项目任务也一样）。
 * 真机 e2e，`ORKEST_E2E=1` 才跑；隔离 `DSH_HOME`、端口避开 18200、`ORKEST_E2E_PROFILE` 用独立名（见 e2e/README.md）：
 *   `pnpm run build:core-service && pnpm run build:artifact && pnpm run build:evidence && pnpm run build:notify && pnpm run build:client`
 *   `ORKEST_E2E=1 DSH_HOME=$(mktemp -d) ORKEST_E2E_PROFILE=orkest-e2e-f053 node --test e2e/room-project.spec.ts`
 *
 * 沿用的既有锚点：`[data-threads-new]`、`[data-new-entry-card]`、`[data-new-entry-chip="project"]`、`[data-new-entry-project-menu]`、
 * `[data-new-entry-project="<projectId>" | "__no_project__"]`、`[data-new-entry-goal]`、`[data-new-entry-send]`、`[data-new-entry-combo-menu]`、
 * `[data-threads-pane] [data-rail-section="project:<projectId>"]`（分节标题 `[data-rail-section-title]`）、`[data-room-row="<roomId>"]`、
 * `[data-room-head="<roomId>"]`、`[data-workspace-line]`、`[data-room-convert]`、`[data-convert-dialog]`、`[data-convert-confirm]`、`[data-room-new]`、
 * `[data-project-surface]`、`[data-project-name]`。
 *
 * **本文件假设、需实现轨对齐的新锚点**（spec 未写死名字）：
 * - 会话头项目行的跳转入口：`[data-room-head="<roomId>"] [data-room-project-link="<projectId>"]`；若会话头直接复用任务头的
 *   `task-project` 只读形态，也接受它的 `[data-task-project-link="<projectId>"]`（只在 `[data-room-head]` 范围内找）。
 * - 转成任务确认框里的项目说明：只按文字断言（对话框内出现「新任务属于项目 <名称>」），不依赖锚点名。
 */
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Page } from 'playwright'

import { resumeTaskRoomDraft, openSoloDraft, lastDispatch, newTask, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, firstComboRef, startSoloRoom } from './support/remote.ts'
import { createProjectDirect } from './support/project-f042.ts'

const env = useEnv()
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orkest-f053-')))
after(() => { rmSync(root, { recursive: true, force: true }) })

function repoDir(name: string): string {
  const dir = path.join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`)
  return dir
}

interface Rejected { readonly ok: false; readonly code: string; readonly message?: string }
const isRejected = (v: unknown): v is Rejected => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false

interface RoomViewWire {
  readonly room: { readonly room_id: string; readonly project_id?: string; readonly task_id?: string } | null
  readonly dispatches: readonly { readonly dispatch_id: string; readonly state: string; readonly workspace_path?: string; readonly failure_code?: string }[]
}
const roomView = (page: Page, roomId: string): Promise<RoomViewWire> => callRemote<RoomViewWire>(page, 'orkestProjection/roomView', { input: { roomId } })

interface TaskRow { readonly taskId: string; readonly roomId?: string; readonly projectId?: string; readonly projectLocked?: true }
const taskRows = (page: Page): Promise<readonly TaskRow[]> => callRemote<readonly TaskRow[]>(page, 'orkestProjection/taskList', { _input: {} })

/** 经 Remote 建一个属于项目的独立会话（F053 IR-001：`startRoom` 的 optional `projectId`）；被拒即抛错并带拒绝码。 */
async function startProjectRoom(page: Page, body: string, projectId: string): Promise<string> {
  const comboRef = await firstComboRef(page)
  const key = randomUUID()
  const out = await callRemote<{ room: { room_id: string } } | Rejected>(page, 'orkestRooms/startRoom', {
    input: { body, mentions: [{ comboRef }], mode: 'discuss', clientMessageId: key, idempotencyKey: key, projectId },
  })
  if (isRejected(out)) throw new Error(`startRoom(projectId=${projectId})：${out.code} ${out.message ?? ''}`)
  return out.room.room_id
}

/** 等这个会话的首条派工离开 pending_start / submitted 之前写下工作目录，返回它。 */
async function firstDispatchOf(page: Page, roomId: string, ms = 30_000): Promise<RoomViewWire['dispatches'][number]> {
  const deadline = Date.now() + ms
  for (;;) {
    const view = await roomView(page, roomId)
    const d = view.dispatches[0]
    if (d !== undefined && (d.workspace_path !== undefined || !['pending_start'].includes(d.state))) return d
    assert.ok(Date.now() < deadline, `会话 ${roomId} 的首条派工未在 ${String(ms)}ms 内交付：${JSON.stringify(view.dispatches)}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

async function openSoloTab(page: Page): Promise<void> {
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
}

async function openSolo(page: Page, roomId: string): Promise<void> {
  await openSoloTab(page)
  await page.locator(`[data-room-row="${roomId}"]`).click()
  await page.locator(`[data-room-head="${roomId}"]`).waitFor({ timeout: 10_000 })
}

async function openSoloEntry(page: Page): Promise<void> {
  await openSoloTab(page)
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
}

async function waitCombo(page: Page): Promise<void> {
  await page.waitForFunction(() => (document.querySelector('[data-new-entry-combo-menu]')?.getAttribute('data-new-entry-combo-menu') ?? '') !== '', undefined, { timeout: 20_000 })
}

/** 会话头的项目跳转入口（见文件头「假设的锚点」）。 */
const roomProjectLink = (page: Page, roomId: string, projectId: string) =>
  page.locator(`[data-room-head="${roomId}"] :is([data-room-project-link="${projectId}"], [data-task-project-link="${projectId}"])`)

/** chip 出现时项目列表可能还在读取（「正在读取项目…」）：等读完再读文字，否则断言撞上读取中的过渡态（合入后首跑实测）。 */
async function projectChipText(page: Page): Promise<string> {
  const chip = page.locator('[data-new-entry-chip="project"]')
  await chip.waitFor({ timeout: 10_000 })
  await page.waitForFunction(() => !(document.querySelector('[data-new-entry-chip="project"]')?.textContent ?? '').includes('正在读取'), undefined, { timeout: 10_000 })
  return chip.innerText()
}

test('AC-007 会话新建页（独立上下文）可选项目；选项目发送 → 会话属于该项目、首派在主目录、独立会话行显示项目名；缺省记住会话页的选择、与任务页分开', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dir = repoDir('solo-alpha')
  const project = await createProjectDirect(page, 'F053 甲', dir)
  await openSoloEntry(page)
  const chip = page.locator('[data-new-entry-chip="project"]')
  await chip.waitFor({ timeout: 10_000 })
  assert.equal(await chip.getAttribute('aria-disabled'), null, '独立上下文的项目选择可用')
  await page.locator('[data-new-entry-project-menu]').click()
  await page.locator('[data-new-entry-project="__no_project__"]').waitFor({ timeout: 10_000 })
  await page.locator(`[data-new-entry-project="${project.project_id}"]`).click()
  assert.match(await chip.innerText(), /F053 甲/u)
  await waitCombo(page)
  const goal = `项目会话 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', goal)
  await page.locator('[data-new-entry-send]').click()

  const row = page.locator(`[data-room-row]:has-text("${goal}")`).first()
  await row.waitFor({ timeout: 20_000 })
  const roomId = await row.getAttribute('data-room-row')
  assert.ok(roomId !== null)
  assert.equal((await roomView(page, roomId)).room?.project_id, project.project_id, '会话记录带所选项目')
  assert.equal((await firstDispatchOf(page, roomId)).workspace_path, dir, '首派在项目主目录')

  // v2.0 按会话类型分节，项目名位于对应会话行。
  await openSoloTab(page)
  const entry = page.locator(`[data-threads-pane] [data-rail-section="sessions"] [data-room-row="${roomId}"]`)
  await entry.waitFor({ timeout: 10_000 })
  assert.match(await entry.locator('small').innerText(), /^F053 甲 · /u)

  // 缺省是上一次在会话页的选择（UX-001）；任务页的缺省不受影响（两处分开记）。
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  assert.match(await projectChipText(page), /F053 甲/u, '会话页记住上一次的项目')
  await page.click('[data-rail-item="task"]')
  await page.locator('[data-task-new]').click()
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  assert.equal(await projectChipText(page), '未归属', '任务页的缺省与会话页分开')
  assert.equal(await page.locator('[data-new-entry-project-menu]').getAttribute('data-new-entry-project-menu'), '')
  await page.close()
})

test('AC-006 项目会话头：所属项目行、可跳项目面、没有工作目录行；无项目独立会话照旧有工作目录行、没有项目行', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dir = repoDir('solo-beta')
  const project = await createProjectDirect(page, 'F053 乙', dir)
  const roomId = await startProjectRoom(page, `会话头项目行 ${String(Date.now())}`, project.project_id)
  await openSolo(page, roomId)
  const link = roomProjectLink(page, roomId, project.project_id)
  await link.waitFor({ timeout: 10_000 })
  assert.match(await link.innerText(), /F053 乙/u)
  assert.match(await link.getAttribute('aria-label') ?? '', /所属项目/u, '项目链接写明所属项目')
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  assert.equal(await page.locator(`[data-room-head="${roomId}"] [data-workspace-line]`).count(), 0, '项目会话没有工作目录行（与项目任务一致）')
  await link.click()
  await page.locator('[data-project-surface]').waitFor({ timeout: 10_000 })
  await page.locator('[data-project-name]:has-text("F053 乙")').waitFor({ timeout: 10_000 })

  // 对照：无项目独立会话。
  const plain = await startSoloRoom(page, `无项目会话头 ${String(Date.now())}`)
  await openSolo(page, plain)
  await page.locator(`[data-room-head="${plain}"] [data-workspace-line="scratch"]`).waitFor({ timeout: 30_000 })
  assert.equal(await page.locator(`[data-room-head="${plain}"] :is([data-room-project-link], [data-task-project-link])`).count(), 0, '无项目会话没有项目行')
  await page.close()
})

test('UX-003 转成任务：确认框写明「新任务属于项目 <名称>」，确认后新任务带项目且已锁定；无项目会话的确认框不写', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dir = repoDir('solo-gamma')
  const project = await createProjectDirect(page, 'F053 丙', dir)
  const roomId = await startProjectRoom(page, `项目会话转任务 ${String(Date.now())}`, project.project_id)
  await openSolo(page, roomId)
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.click('[data-room-menu-toggle]')
  await page.click('[data-room-convert]')
  const dialog = page.locator('[data-convert-dialog]')
  await dialog.waitFor({ timeout: 5_000 })
  assert.match(await dialog.innerText(), /新任务属于项目\s*「?F053 丙」?/u)
  await page.click('[data-convert-confirm]')
  await dialog.waitFor({ state: 'detached', timeout: 10_000 })
  const row = (await taskRows(page)).find(t => t.roomId === roomId)
  assert.ok(row !== undefined, '转出了任务')
  assert.equal(row.projectId, project.project_id, '新任务属于该项目')
  assert.equal(row.projectLocked, true, '已派过工：项目已锁定')

  const plain = await startSoloRoom(page, `无项目转任务 ${String(Date.now())}`)
  await openSolo(page, plain)
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.click('[data-room-menu-toggle]')
  await page.click('[data-room-convert]')
  await dialog.waitFor({ timeout: 5_000 })
  assert.doesNotMatch(await dialog.innerText(), /新任务属于项目/u, '无项目会话不写项目说明')
  await page.close()
})

test('任务内新会话页没有项目选择（项目任务也一样，跟随任务的项目）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const project = await createProjectDirect(page, 'F053 丁', repoDir('task-delta'))
  await newTask(page, `项目任务内新会话 ${String(Date.now())}`, project.project_id)
  await resumeTaskRoomDraft(page)
  await page.locator('[data-room-hero-headline][data-room-draft-note]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-new-entry-chip="project"]').count(), 0, '任务内新会话不另选项目')
  assert.equal(await page.locator('[data-new-entry-project-menu]').count(), 0)
  await page.close()
})
