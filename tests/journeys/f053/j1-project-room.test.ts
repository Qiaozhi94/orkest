/**
 * F053 T901 [TEST] · 旅程 J1 在项目里开独立会话（`US-001`、`AC-002`；`FR-001` / `FR-002` / `DR-001` / `DR-002`）。
 *
 * 建项目 P（主目录 D，带一个参考仓）→ `startRoom({ projectId: P, … })` 建独立会话并 @ 成员 →
 * 首派：进程 cwd = D、派工 `workspace_path` = D、`reference_repo_ids` = P 的参考仓；会话记录 `project_id` = P、没有 `scratch_path`；
 * 草稿根下没有建任何目录、全局目录没被用 → 续派同会话同目录、读得到首派写的文件。
 * 主目录删除后再新建一个 P 的会话：首派以 `workspace_unavailable` 结算（返回值，#13），不拉起进程、不退回草稿目录或全局目录。
 * 对照组：不带项目的独立会话照旧走 F043 草稿目录（`room-<id>`）。
 *
 * 只按 spec / design 的公开契约断言（SDT 双轨：不读产品实现）。`StartRoomInput.projectId` 是 F053 新增的 optional 字段，
 * 现有类型里还没有，这里经 `ProjectRoomInput` 放宽后传入。
 *
 * 执行：`node --test tests/journeys/f053/j1-project-room.test.ts`
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { RepoRef } from '@qiaozhi/orkest-core-domain'

import type { ProjectView } from '../../../packages/core-service/src/project-service.ts'
import { createScratchPort } from '../../../packages/core-service/src/scratch-port.ts'
import { CLAUDE, CODEX, f043Journey, ok, roomScratch } from '../f043/harness.ts'
import type { F043Journey } from '../f043/harness.ts'

type StartRoomInput = Parameters<F043Journey['lifecycle']['startRoom']>[0]
/** F053 IR-001：`startRoom` 多一个 optional `projectId`。 */
type ProjectRoomInput = StartRoomInput & { readonly projectId?: string }

interface Ctx {
  readonly j: F043Journey
  /** 草稿根（真实落盘的草稿端口）。 */
  readonly root: string
  /** 项目主目录 D。 */
  readonly main: string
  readonly project: ProjectView
  readonly reference: RepoRef
  readonly base: string
}

async function withProject(run: (c: Ctx) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f053-j1-')))
  const root = join(base, 'scratch')
  const main = join(base, 'project-main')
  const ref = join(base, 'project-ref')
  mkdirSync(main)
  mkdirSync(ref)
  const j = await f043Journey({ scratch: createScratchPort(() => ({ ok: true, path: root })), fallbackWorkspace: join(base, 'global') })
  try {
    const project = ok(await j.projects.createProject({ title: '甲', path: main, idempotencyKey: 'p' })) as ProjectView
    const reference = ok(await j.projects.addRepo({ projectId: project.project_id, path: ref })) as RepoRef
    await run({ j, root, main, project, reference, base })
  } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
}

const startRoom = (j: F043Journey, input: ProjectRoomInput) => j.lifecycle.startRoom(input as StartRoomInput)

const projectRoom = (j: F043Journey, projectId: string, key: string, refs: readonly string[] = [CODEX.comboRef]) =>
  startRoom(j, { projectId, body: `@成员 ${key}`, mentions: refs.map(comboRef => ({ comboRef })), mode: 'implement', clientMessageId: `c-${key}`, idempotencyKey: key })

/** 草稿根下建过的目录（根不存在 = 一个都没建）。 */
const scratchDirs = (root: string): readonly string[] => existsSync(root) ? readdirSync(root) : []

test('J1.1 带项目新建独立会话：首派在项目主目录、写 workspace_path 与参考仓；会话记 project_id、不写 scratch_path、不建草稿目录（US-001 场景 2、3，FR-002）', () => withProject(async ({ j, root, main, project, reference }) => {
  const started = ok(await projectRoom(j, project.project_id, 'room-1'))
  assert.equal(started.room.task_id, undefined, '独立会话')
  assert.equal(started.room.project_id, project.project_id, '返回的会话记录带 project_id')
  assert.ok(started.send.ok, JSON.stringify(started.send))
  await j.elapse()

  const d = j.reload(started.send.dispatches[0]!.dispatch_id)
  assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  assert.equal(j.room(started.room.room_id).project_id, project.project_id, '会话记录 project_id = P（DR-001）')
  assert.equal(j.executors.calls.start.at(-1)?.workspace, main, 'start.workspace = 项目主目录')
  assert.equal(j.cwdOf(d.dispatch_id), main, '成员进程 cwd = 项目主目录')
  assert.equal(d.workspace_path, main, '派工记录写 workspace_path = 主目录')
  assert.deepEqual(d.reference_repo_ids, [reference.repo_id], '派工记录写当时的参考仓（与项目任务一致）')
  assert.equal(j.room(started.room.room_id).scratch_path, undefined, '项目会话不写 scratch_path')
  assert.deepEqual(scratchDirs(root), [], '草稿根下没有建目录')
  assert.ok(!existsSync(roomScratch(root, started.room.room_id)))
  assert.ok(j.executors.calls.start.every(c => c.workspace !== j.fallbackWorkspace), '不落全局目录')
}))

test('J1.2 项目会话续派：同一成员续用原会话、目录不变、读得到首派写的文件（US-001，FR-002）', () => withProject(async ({ j, root, main, project }) => {
  const started = ok(await projectRoom(j, project.project_id, 'room-1'))
  assert.ok(started.send.ok, JSON.stringify(started.send))
  const roomId = started.room.room_id
  await j.elapse()
  const first = await j.answer(started.send.dispatches[0]!.dispatch_id, '写好了。')
  assert.equal(first.workspace_path, main, `首派在主目录：${first.state} ${first.failure_code ?? ''} ${first.failure_detail ?? ''}`)
  j.memberWrites(first.dispatch_id, 'notes.md', '首派写的\n')
  const firstSession = j.exec(first.dispatch_id)?.executor_session_id
  assert.ok(firstSession)

  const startsBefore = j.executors.calls.start.length
  const next = await j.delivered(roomId, 'm-2', [CODEX.comboRef])
  assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
  assert.equal(j.exec(next.dispatch_id)?.executor_session_id, firstSession, '会话 id 不变')
  assert.equal(j.exec(next.dispatch_id)?.rotated_from_session_id, undefined, '没有换会话')
  assert.equal(j.executors.calls.start.length, startsBefore, '没有重新拉起进程')
  assert.equal(next.workspace_path, main, '续派目录不变')
  assert.equal(j.memberReads(next.dispatch_id, 'notes.md'), '首派写的\n')
  assert.equal(j.room(roomId).scratch_path, undefined)
  assert.deepEqual(scratchDirs(root), [], '续派也不建草稿目录')
}))

test('J1.3 首条消息 @ 两位成员：两位都在项目主目录（spec §3 边界）', () => withProject(async ({ j, root, main, project }) => {
  const started = ok(await projectRoom(j, project.project_id, 'room-1', [CODEX.comboRef, CLAUDE.comboRef]))
  assert.ok(started.send.ok, JSON.stringify(started.send))
  assert.equal(started.send.dispatches.length, 2)
  await j.elapse()
  for (const sent of started.send.dispatches) {
    const d = j.reload(sent.dispatch_id)
    assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
    assert.equal(d.workspace_path, main)
    assert.equal(j.cwdOf(d.dispatch_id), main)
  }
  assert.deepEqual(scratchDirs(root), [])
}))

test('J1.4 主目录删除后新建 P 的会话：首派以 workspace_unavailable 结算，不拉起进程、不退回草稿目录或全局目录（US-001 场景 6）', () => withProject(async ({ j, root, main, project }) => {
  rmSync(main, { recursive: true, force: true })
  const started = ok(await projectRoom(j, project.project_id, 'room-gone'))
  assert.equal(started.room.project_id, project.project_id, '会话照常建出、带项目（目录可用性在交付时判定）')
  assert.ok(started.send.ok, JSON.stringify(started.send))
  await j.elapse()

  const d = j.reload(started.send.dispatches[0]!.dispatch_id)
  assert.deepEqual([d.state, d.failure_code], ['failed', 'workspace_unavailable'], `${d.failure_detail ?? ''}`)
  assert.equal(j.executors.calls.start.length, 0, '不拉起进程')
  assert.equal(d.workspace_path, undefined, '不写一个不可用的目录')
  assert.equal(j.room(started.room.room_id).scratch_path, undefined, '不退回草稿目录')
  assert.deepEqual(scratchDirs(root), [], '草稿根下没有建目录')
  assert.ok(!existsSync(main), '不替用户重建项目主目录')
}))

test('J1.5 对照：不带项目的独立会话照旧走 F043 草稿目录（US-001 场景 4）', () => withProject(async ({ j, root, main }) => {
  const started = ok(await startRoom(j, { body: '@codex 随手聊', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-plain' }))
  assert.equal(started.room.project_id, undefined, '不带项目')
  assert.ok(started.send.ok, JSON.stringify(started.send))
  await j.elapse()
  const d = j.reload(started.send.dispatches[0]!.dispatch_id)
  const dir = roomScratch(root, started.room.room_id)
  assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  assert.equal(d.workspace_path, dir)
  assert.equal(j.cwdOf(d.dispatch_id), dir)
  assert.equal(d.reference_repo_ids, undefined)
  assert.equal(j.room(started.room.room_id).scratch_path, dir)
  assert.equal(j.room(started.room.room_id).project_id, undefined)
  assert.ok(j.executors.calls.start.every(c => c.workspace !== main), '不进任何项目的主目录')
}))
