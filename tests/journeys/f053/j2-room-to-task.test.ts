/**
 * F053 T902 [TEST] · 旅程 J2 项目会话转成任务（`US-002`、`AC-003`；`FR-003` / `DR-004` / `NFR-002`）。
 *
 * P 的独立会话派工、成员在主目录 D 写文件 → `linkToNewTask` → 新任务 `project_id = P`、不写 `scratch_path`，且已锁定
 * （再调改项目的入口 `setProject` 被拒 `task_project_locked`）；会话记录本身不改 → 续派同一成员：执行器会话 id 不变、
 * 不重新拉起进程、`workspace_path` 仍为 D、读得到转换前写的文件。
 * 转换前先把 P 归档：新任务仍带 P、续派照常（US-002 场景 3）。
 * 无项目会话转换与 F043 一致：新任务记会话的 `scratch_path`、无 `project_id`（US-002 场景 4）。
 * 转换阶段重做一致（NFR-002）：转成任务的每一次存储写之前「崩溃」一次，同键重放后终态与不崩溃时相同、新任务带 P。
 *
 * 只按 spec / design 的公开契约断言（SDT 双轨：不读产品实现）。`StartRoomInput.projectId` 是 F053 新增的 optional 字段，
 * 现有类型里还没有，这里经 `ProjectRoomInput` 放宽后传入。
 *
 * 执行：`node --test tests/journeys/f053/j2-room-to-task.test.ts`
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import type { ProjectView } from '../../../packages/core-service/src/project-service.ts'
import { createScratchPort } from '../../../packages/core-service/src/scratch-port.ts'
import { CODEX, f043Journey, ok, roomScratch } from '../f043/harness.ts'
import type { F043Journey } from '../f043/harness.ts'

type StartRoomInput = Parameters<F043Journey['lifecycle']['startRoom']>[0]
/** F053 IR-001：`startRoom` 多一个 optional `projectId`。 */
type ProjectRoomInput = StartRoomInput & { readonly projectId?: string }

interface Ctx {
  readonly j: F043Journey
  readonly root: string
  readonly main: string
  readonly project: ProjectView
  /** 另一个未归档项目（用来试「改项目」被锁定拒绝）。 */
  readonly other: ProjectView
}

async function withProject(run: (c: Ctx) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f053-j2-')))
  const root = join(base, 'scratch')
  const main = join(base, 'project-main')
  const otherMain = join(base, 'other-main')
  mkdirSync(main)
  mkdirSync(otherMain)
  const j = await f043Journey({ scratch: createScratchPort(() => ({ ok: true, path: root })), fallbackWorkspace: join(base, 'global') })
  try {
    const project = ok(await j.projects.createProject({ title: '甲', path: main, idempotencyKey: 'p' })) as ProjectView
    const other = ok(await j.projects.createProject({ title: '乙', path: otherMain, idempotencyKey: 'q' })) as ProjectView
    await run({ j, root, main, project, other })
  } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
}

const startRoom = (j: F043Journey, input: ProjectRoomInput) => j.lifecycle.startRoom(input as StartRoomInput)

/** P 的独立会话：首派交付并结算，成员在自己的 cwd 写一个文件。返回会话 id、首派、执行器会话 id。 */
async function projectRoomWorked(j: F043Journey, projectId: string, main: string): Promise<{ readonly roomId: string; readonly first: Dispatch; readonly session: string }> {
  const started = ok(await startRoom(j, { projectId, body: '@codex 在仓库里写草稿', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
  assert.ok(started.send.ok, JSON.stringify(started.send))
  await j.elapse()
  const first = await j.answer(started.send.dispatches[0]!.dispatch_id, '草稿写好了。')
  assert.equal(first.workspace_path, main, `转换前首派在项目主目录：${first.state} ${first.failure_code ?? ''} ${first.failure_detail ?? ''}`)
  j.memberWrites(first.dispatch_id, 'draft.md', '转换前写的\n')
  const session = j.exec(first.dispatch_id)?.executor_session_id
  assert.ok(session)
  return { roomId: started.room.room_id, first, session }
}

/** 续派同一成员：续用原会话、不拉起进程、目录不变、读得到转换前写的文件。 */
async function continuesSameSession(j: F043Journey, roomId: string, session: string, main: string): Promise<void> {
  const startsBefore = j.executors.calls.start.length
  const next = await j.delivered(roomId, 'm-2', [CODEX.comboRef])
  assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
  assert.equal(j.exec(next.dispatch_id)?.executor_session_id, session, '执行器会话 id 不变（不换新会话）')
  assert.equal(j.exec(next.dispatch_id)?.rotated_from_session_id, undefined, '没有换会话')
  assert.equal(j.executors.calls.start.length, startsBefore, '没有重新拉起进程')
  assert.equal(next.workspace_path, main, '工作目录不变')
  assert.equal(j.memberReads(next.dispatch_id, 'draft.md'), '转换前写的\n')
}

const scratchDirs = (root: string): readonly string[] => existsSync(root) ? readdirSync(root) : []

test('J2.1 项目会话转成任务：新任务带 P 且已锁定、不写 scratch_path；续派同一成员续用原会话、目录不变（US-002 场景 1、2，FR-003）', () => withProject(async ({ j, root, main, project, other }) => {
  const { roomId, session } = await projectRoomWorked(j, project.project_id, main)

  const { task, room } = ok(await j.lifecycle.linkToNewTask({ roomId, goal: '把仓库里的草稿做完', idempotencyKey: 'link-1' }))
  assert.deepEqual([room.room_id, room.task_id], [roomId, task.task_id])
  assert.equal(task.project_id, project.project_id, '返回的新任务带会话的项目')
  assert.equal(j.task(task.task_id).project_id, project.project_id, '任务记录 project_id = P')
  assert.equal(j.task(task.task_id).scratch_path, undefined, '项目会话转来的任务不写 scratch_path（DR-004）')
  assert.equal(j.room(roomId).project_id, project.project_id, '会话记录本身不改')

  // 已锁定：改项目（换成另一个项目）被拒。
  const moved = await j.tasks.setProject({ taskId: task.task_id, projectId: other.project_id }, j.dispatch.lifecycleHost.inQueue)
  assert.equal((moved as { code?: string }).code, 'task_project_locked', `改项目应被拒：${JSON.stringify(moved)}`)
  assert.equal(j.task(task.task_id).project_id, project.project_id, '被拒后项目不变')

  await continuesSameSession(j, roomId, session, main)
  assert.deepEqual(scratchDirs(root), [], '全程没有建草稿目录')
}))

test('J2.2 转换前项目已归档：新任务仍带 P，续派照常（US-002 场景 3）', () => withProject(async ({ j, main, project }) => {
  const { roomId, session } = await projectRoomWorked(j, project.project_id, main)
  ok(await j.projects.setProjectArchived({ projectId: project.project_id, archived: true }))

  const { task } = ok(await j.lifecycle.linkToNewTask({ roomId, goal: '归档项目里的会话转任务', idempotencyKey: 'link-1' }))
  assert.equal(j.task(task.task_id).project_id, project.project_id, '归档不影响随迁')
  assert.equal(j.task(task.task_id).scratch_path, undefined)
  await continuesSameSession(j, roomId, session, main)
}))

test('J2.3 对照：无项目会话转成任务与 F043 一致（任务记会话的 scratch_path、无 project_id）（US-002 场景 4）', () => withProject(async ({ j, root }) => {
  const started = ok(await startRoom(j, { body: '@codex 随手写', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-plain' }))
  assert.ok(started.send.ok, JSON.stringify(started.send))
  await j.elapse()
  const first = await j.answer(started.send.dispatches[0]!.dispatch_id)
  const dir = roomScratch(root, started.room.room_id)
  assert.equal(first.workspace_path, dir)
  const session = j.exec(first.dispatch_id)?.executor_session_id
  assert.ok(session)
  j.memberWrites(first.dispatch_id, 'draft.md', '转换前写的\n')

  const { task } = ok(await j.lifecycle.linkToNewTask({ roomId: started.room.room_id, goal: '无项目转任务', idempotencyKey: 'link-1' }))
  assert.equal(j.task(task.task_id).project_id, undefined, '不带项目')
  assert.equal(j.task(task.task_id).scratch_path, dir, '草稿目录随迁（F043 FR-002）')
  await continuesSameSession(j, started.room.room_id, session, dir)
}))

// ---------------------------------------------------------------- NFR-002：转换阶段重做一致

type Store = F043Journey['store']

/** 在第 k 次存储写之前抛错一次（模拟崩溃）；替换的是支架里各服务共用的那个存储对象的 `put`。 */
function armCrash(store: Store): { arm(k: number): void; disarm(): void; count(): number } {
  const put = store.put.bind(store)
  let countdown: number | undefined
  let writes = 0
  ;(store as { put: Store['put'] }).put = (async (table: Parameters<Store['put']>[0], record: Parameters<Store['put']>[1]) => {
    if (countdown !== undefined) {
      writes++
      if (--countdown === 0) { countdown = undefined; throw new Error(`崩溃于第 ${String(writes)} 次写（${String(table)}）`) }
    }
    return put(table, record)
  }) as Store['put']
  return { arm: k => { countdown = k; writes = 0 }, disarm: () => { countdown = undefined }, count: () => writes }
}

async function linkScenario(crashAt?: number): Promise<{ readonly writes: number; readonly state: unknown }> {
  let out: { writes: number; state: unknown } | undefined
  await withProject(async ({ j, root, main, project }) => {
    const { roomId } = await projectRoomWorked(j, project.project_id, main)
    const crash = armCrash(j.store)
    const input = { roomId, goal: '重做一致', idempotencyKey: 'link-redo' }
    crash.arm(crashAt ?? Number.MAX_SAFE_INTEGER)
    const first = await j.lifecycle.linkToNewTask(input).then(r => r, (e: unknown) => e)
    const writes = crash.count()
    crash.disarm()
    if (crashAt !== undefined) {
      assert.ok(first instanceof Error, `第 ${String(crashAt)} 次写应当崩溃：${JSON.stringify(first)}`)
      ok(await j.lifecycle.linkToNewTask(input)) // 同键重放接着做
    }
    const linked = j.room(roomId).task_id
    const tasks = j.store.list('tasks')
    const scratchOf = (path: string | undefined): string | null => path === undefined ? null : path === roomScratch(root, roomId) ? 'room-scratch' : path
    out = {
      writes,
      state: {
        tasks: tasks.length,
        linked: linked !== undefined,
        project: linked === undefined ? 'unlinked' : j.task(linked).project_id === project.project_id ? 'P' : String(j.task(linked).project_id),
        scratch: linked === undefined ? 'unlinked' : scratchOf(j.task(linked).scratch_path),
        roomProject: j.room(roomId).project_id === project.project_id ? 'P' : String(j.room(roomId).project_id),
      },
    }
  })
  assert.ok(out)
  return out
}

test('J2.4 转成任务的每一次写之前崩溃、同键重放：终态与不崩溃时一致，新任务带 P、无 scratch_path（NFR-002）', async () => {
  const baseline = await linkScenario()
  assert.deepEqual(baseline.state, { tasks: 1, linked: true, project: 'P', scratch: null, roomProject: 'P' }, '不崩溃时：一个任务、会话关联到它、带 P、无草稿目录、会话记录不改')
  assert.ok(baseline.writes > 0)
  for (let k = 1; k <= baseline.writes; k++) assert.deepEqual((await linkScenario(k)).state, baseline.state, `第 ${String(k)} 次写崩溃后重放`)
})
