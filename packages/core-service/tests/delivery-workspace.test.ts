/**
 * F012 T009（`FR-005` / `FR-006`、`IR-004`、`AC-003` / `AC-004` / `AC-005`；静默失效 #13 / #48）—— 派工的工作目录。
 *
 * 新开会话时解析项目主目录并立刻写进派工；续派沿用选中会话那条派工的记录；主目录改过之后换新会话，
 * 比较发生在判活与接管之前，不在旧目录起进程。无项目任务行为不变、不写字段。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { TaskService } from '../src/logic.ts'
import type { ContextPreview } from '../src/logic.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectView } from '../src/project-service.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, promptOf, reload, sendMode } from './support/mode-harness.ts'
import type { ModeHarness } from './support/mode-harness.ts'

interface Ctx { readonly h: ModeHarness; readonly projects: ProjectService; readonly root: string; readonly main: string; readonly project: ProjectView; dir(name: string): string }

/** 建项目并把支架的任务归进去（首派之前）。 */
async function withProject(run: (c: Ctx) => Promise<void>, opts: { readonly snapshots?: Parameters<typeof dispatchHarness>[0] } = {}): Promise<void> {
  const h = await dispatchHarness(opts.snapshots ?? {})
  h.executors.setCapabilities('codex', { resume: true })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-delivery-')))
  const dir = (name: string): string => { const p = join(root, name); mkdirSync(p, { recursive: true }); return p }
  const main = dir('main')
  const projects = new ProjectService({ store: h.f.store, now: h.f.now, inDispatchQueue: h.dispatch.lifecycleHost.inQueue })
  const made = await projects.createProject({ title: '甲', path: main, idempotencyKey: 'p' })
  if ('ok' in made) throw new Error(made.message)
  const moved = await new TaskService(h.f).setProject({ taskId: h.task.task_id, projectId: made.project_id }, h.dispatch.lifecycleHost.inQueue)
  assert.ok(!('ok' in moved) || (moved as Rejection).ok !== false)
  try { await run({ h, projects, root, main, project: made, dir }) } finally { await h.f.close(); rmSync(root, { recursive: true, force: true }) }
}

const startOf = (h: ModeHarness, index = 0) => h.executors.calls.start[index]

test('F043：无项目新任务 start 用它的草稿目录，写 workspace_path 与任务的 scratch_path，不写 reference_repo_ids', async () => {
  const h = await dispatchHarness()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const scratch = `/scratch/task-${h.task.task_id}`
    assert.equal(startOf(h)?.workspace, scratch)
    assert.equal(d.workspace_path, scratch)
    assert.equal(h.f.store.get('tasks', h.task.task_id)?.scratch_path, scratch)
    assert.equal(d.reference_repo_ids, undefined)
  } finally { await h.f.close() }
})

test('项目任务新开会话：start 在主目录；字段写进派工，含当时的参考仓', () => withProject(async ({ h, projects, main, project, dir }) => {
  const ref = await projects.addRepo({ projectId: project.project_id, path: dir('ref') })
  assert.ok(!('ok' in ref))
  const d = await delivered(h, 'm-1', 'implement')
  assert.equal(startOf(h)?.workspace, main)
  assert.equal(d.workspace_path, main)
  assert.deepEqual(d.reference_repo_ids, [(ref as { repo_id: string }).repo_id])
}))

test('没有参考仓：只写目录，不写空的 reference_repo_ids', () => withProject(async ({ h, main }) => {
  const d = await delivered(h, 'm-1', 'implement')
  assert.equal(d.workspace_path, main)
  assert.equal(d.reference_repo_ids, undefined)
}))

test('新建模式（验证等冷启动）也在主目录', () => withProject(async ({ h, main }) => {
  await answered(h, 'm-1', 'implement', '做完了')
  h.f.tick()
  await sendMode(h, 'm-2', 'verify')
  await h.elapse()
  const starts = h.executors.calls.start
  assert.equal(starts.at(-1)?.workspace, main)
}))

test('主目录不可用：以 workspace_unavailable 结算（返回值），不拉起进程，详情含路径，不退回全局目录', () => withProject(async ({ h, main, root }) => {
  renameSync(main, join(root, 'gone'))
  const r = await h.send('m-1', '@codex 干活')
  assert.ok(r.ok, JSON.stringify(r))
  await h.elapse()
  const d = h.f.store.list('dispatches').at(-1) as Dispatch
  assert.deepEqual([d.state, d.failure_code], ['failed', 'workspace_unavailable'])
  assert.match(d.failure_detail ?? '', new RegExp(main.replaceAll('/', '\\/'), 'u'))
  assert.equal(h.executors.calls.start.length, 0)
  assert.equal(d.workspace_path, undefined)
}))

test('主目录路径变成了文件：同样不可用', () => withProject(async ({ h, main }) => {
  rmSync(main, { recursive: true })
  writeFileSync(main, 'not a directory')
  await h.send('m-1', '@codex 干活')
  await h.elapse()
  assert.equal((h.f.store.list('dispatches').at(-1) as Dispatch).failure_code, 'workspace_unavailable')
  assert.equal(h.executors.calls.start.length, 0)
}))

for (const [name, wreck] of [
  ['项目记录读不到', async (c: Ctx) => { await c.h.f.store.put('tasks', { ...c.h.f.store.get('tasks', c.h.task.task_id)!, project_id: 'prj_gone' }) }],
  ['项目行没了、代码仓行还在（坏记录被备份跳过）', async (c: Ctx) => {
    await c.h.f.store.put('repo_refs', { ...c.project.primary!, repo_id: 'rep_orphan', project_id: 'prj_gone' })
    await c.h.f.store.put('tasks', { ...c.h.f.store.get('tasks', c.h.task.task_id)!, project_id: 'prj_gone' })
  }],
  ['主目录行被移除', async (c: Ctx) => { const p = c.project.primary!; await c.h.f.store.put('repo_refs', { ...p, removed_at: c.h.f.now() }) }],
] as const) {
  test(`任务带 project_id 而解析不出主目录（${name}）：显式失败，不静默退回启动目录（F012-DOC-012）`, () => withProject(async c => {
    await wreck(c)
    await c.h.send('m-1', '@codex 干活')
    await c.h.elapse()
    const d = c.h.f.store.list('dispatches').at(-1) as Dispatch
    assert.equal(d.failure_code, 'workspace_unavailable')
    assert.match(d.failure_detail ?? '', /项目记录不可读/u)
    assert.equal(c.h.executors.calls.start.length, 0)
  }))
}

test('归档项目里的任务照常派工（项目状态不进作用域闸，#40）', () => withProject(async ({ h, projects, project, main }) => {
  await projects.setProjectArchived({ projectId: project.project_id, archived: true })
  const d = await delivered(h, 'm-1', 'implement')
  assert.equal(d.workspace_path, main)
}))

test('续派：沿用选中会话的记录，走 continue，不再解析；重新写进本次派工', () => withProject(async ({ h, main }) => {
  const first = await answered(h, 'm-1', 'implement', '做完了')
  h.f.tick()
  const next = await delivered(h, 'm-2', 'implement')
  assert.equal(h.executors.calls.start.length, 1)
  assert.equal(h.executors.calls.continue.length, 1)
  assert.equal(next.workspace_path, main)
  assert.equal(executionOf(h, next.dispatch_id)?.executor_session_id, executionOf(h, first.dispatch_id)?.executor_session_id)
}))

test('F012-CODE-011：续派已选定会话、写字段之前主目录（原目录已移走）被改——派工记的仍是会话所在目录，不是新主目录', () => withProject(async ({ h, projects, project, dir, main, root }) => {
  const first = await answered(h, 'm-1', 'implement', '做完了')
  h.f.tick()
  renameSync(main, join(root, 'away'))
  const release = h.executors.hold('sessionAlive')
  const entered = h.executors.entered.sessionAlive
  const pending = delivered(h, 'm-2', 'implement')
  for (let i = 0; i < 200 && h.executors.entered.sessionAlive === entered; i++) await new Promise(r => setTimeout(r, 5))
  assert.equal(h.executors.entered.sessionAlive, entered + 1, '已过 FR-006 比较、正在判活（会话已选定）')
  // 原目录不在时改主目录不被锁定挡住；此刻派工还没写 workspace_path。
  const target = dir('elsewhere')
  const changed = await projects.setPrimaryRepo({ projectId: project.project_id, path: target })
  assert.ok(!('ok' in changed), JSON.stringify(changed))
  release()
  const next = await pending
  assert.equal(h.executors.calls.continue.length, 1, '续用原会话')
  assert.equal(next.workspace_path, main, '记的是会话所在目录（沿用选中会话那条派工的记录），不是刚改的主目录')
  assert.equal(executionOf(h, next.dispatch_id)?.executor_session_id, executionOf(h, first.dispatch_id)?.executor_session_id)
}))

test('F012-CODE-003：主目录改过后，预览与交付同口径按新会话估算——此前已在会话里的条目不再标「已在会话中」', () => withProject(async ({ h, projects, project, main, root, dir }) => {
  const first = await answered(h, 'm-1', 'implement', '做完了')
  h.f.tick()
  const goalDelivery = async (): Promise<string | undefined> => {
    const preview = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { participantId: first.target_participant_id }, mode: 'implement' }) as ContextPreview
    assert.ok(preview.ok)
    return preview.groups.find(g => g.role === 'goal')?.items[0]?.delivery
  }
  assert.equal(await goalDelivery(), 'in_session', '对照：主目录没改，续用旧会话')
  renameSync(main, join(root, 'moved'))
  const changed = await projects.setPrimaryRepo({ projectId: project.project_id, path: dir('new-home') })
  assert.ok(!('ok' in changed), JSON.stringify(changed))
  assert.equal(await goalDelivery(), 'rendered', '交付会换新会话全量下发，预览也按全量')
  const next = await delivered(h, 'm-2', 'implement')
  assert.equal(next.context_refs?.find(r => r.role === 'goal')?.delivery, 'rendered', '与交付一致')
}))

test('续派时主目录刚好不可访问但没改过：不换会话，走现有接管路径（不改语义）；参考仓照记', () => withProject(async ({ h, projects, project, dir, main, root }) => {
  const ref = await projects.addRepo({ projectId: project.project_id, path: dir('ref') }) as { repo_id: string }
  const first = await answered(h, 'm-1', 'implement', '做完了')
  h.f.tick()
  renameSync(main, join(root, 'away'))
  const next = await delivered(h, 'm-2', 'implement')
  assert.equal(h.executors.calls.continue.length, 1, '没有因目录不在就换会话')
  assert.equal(next.workspace_path, main)
  assert.deepEqual(next.reference_repo_ids, [ref.repo_id], '续派不查目录，参考仓不因此丢')
  assert.equal(executionOf(h, next.dispatch_id)?.executor_session_id, executionOf(h, first.dispatch_id)?.executor_session_id)
}))

test('主目录改过后续派：换新会话在新目录，写明换自哪个会话；不调 sessionAlive / takeover，不在旧目录起进程', () => withProject(async ({ h, projects, project, main, root, dir }) => {
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const oldSession = executionOf(h, first.dispatch_id)?.executor_session_id
  h.f.tick()
  renameSync(main, join(root, 'moved'))
  const target = dir('new-home')
  const changed = await projects.setPrimaryRepo({ projectId: project.project_id, path: target })
  assert.ok(!('ok' in changed), JSON.stringify(changed))
  h.executors.calls.sessionAlive.length = 0
  h.executors.calls.takeover.length = 0
  const next = await delivered(h, 'm-2', 'implement')
  assert.deepEqual(h.executors.calls.sessionAlive, [], '比较发生在判活之前')
  assert.deepEqual(h.executors.calls.takeover, [], '比较发生在接管之前')
  assert.equal(h.executors.calls.start.at(-1)?.workspace, target)
  assert.equal(next.workspace_path, target)
  const exec = executionOf(h, next.dispatch_id)
  assert.notEqual(exec?.executor_session_id, oldSession)
  assert.equal(exec?.rotated_from_session_id, oldSession)
}))

test('旧目录恢复了也不回去：判的是记录是否等于当前主目录，不是目录在不在', () => withProject(async ({ h, projects, project, main, root, dir }) => {
  await answered(h, 'm-1', 'implement', '做完了')
  h.f.tick()
  const moved = join(root, 'moved')
  renameSync(main, moved)
  const target = dir('new-home')
  assert.ok(!('ok' in await projects.setPrimaryRepo({ projectId: project.project_id, path: target })))
  renameSync(moved, main) // 旧目录又出现了
  const next = await delivered(h, 'm-2', 'implement')
  assert.equal(h.executors.calls.start.at(-1)?.workspace, target)
  assert.equal(next.workspace_path, target)
}))

test('摘要派工遇到主目录改过：session_unavailable，不换新会话（#47）', () => withProject(async ({ h, projects, project, main, root, dir }) => {
  const first = await answered(h, 'm-1', 'implement', '做完了')
  h.f.tick()
  renameSync(main, join(root, 'moved'))
  assert.ok(!('ok' in await projects.setPrimaryRepo({ projectId: project.project_id, path: dir('new-home') })))
  const startsBefore = h.executors.calls.start.length
  const r = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: first.target_participant_id, idempotencyKey: 'rot' }) as { ok: true; dispatch: Dispatch }
  assert.ok(r.ok)
  await h.elapse()
  assert.equal(reload(h, r.dispatch.dispatch_id).failure_code, 'session_unavailable')
  assert.equal(h.executors.calls.start.length, startsBefore)
}))

test('历史派工（没有 workspace_path）续派：不比较，留在原会话（F043 旧工作：全局目录、不回填）', async () => {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { resume: true })
  try {
    const delivered1 = await answered(h, 'm-1', 'implement', '做完了')
    // 旧工作夹具：F043 之前交付的派工没有 workspace_path，任务也没有草稿记录。
    const { workspace_path: _w, ...first } = delivered1
    await h.f.store.put('dispatches', first)
    const { scratch_path: _s, ...task } = h.f.store.get('tasks', h.task.task_id)!
    await h.f.store.put('tasks', task)
    h.f.tick()
    const next = await delivered(h, 'm-2', 'implement')
    assert.equal(h.executors.calls.continue.length, 1)
    assert.equal(next.workspace_path, undefined)
  } finally { await h.f.close() }
})

test('字段早于前快照：before 拿到的派工已带 workspace_path（不能用交付开头取的旧派工，F012-DOC-002）', async () => {
  const seen: (string | undefined)[] = []
  await withProject(async ({ h, main }) => {
    await delivered(h, 'm-1', 'implement')
    assert.deepEqual(seen, [main])
  }, {
    snapshots: {
      snapshots: () => ({
        before: async (d: Dispatch) => { seen.push(d.workspace_path) },
        markHandoff: () => undefined, notDelivered: () => undefined, onExecutionTerminal: () => undefined,
      }) as never,
    },
  })
})

test('选会话期间被撤销：不写字段、不交付', () => withProject(async ({ h }) => {
  await answered(h, 'm-1', 'implement', '做完了')
  h.f.tick()
  const release = h.executors.hold('sessionAlive')
  const sent = await sendMode(h, 'm-2', 'implement')
  const id = sent.dispatch_id
  h.timers.fireAll() // 过启动窗口才进交付；不等到这里，撤销发生在窗口之前，根本走不到选会话
  for (let i = 0; i < 500 && h.executors.entered.sessionAlive === 0; i++) await new Promise(r => setTimeout(r, 2))
  assert.ok(h.executors.entered.sessionAlive > 0, '已经停在选会话里')
  const cancelled = await h.dispatch.cancelPendingStart(id)
  assert.equal((cancelled as Dispatch).state, 'cancelled')
  release()
  await h.elapse()
  await h.dispatch.idle()
  assert.equal(reload(h, id).workspace_path, undefined)
  assert.equal(h.executors.calls.continue.length, 0)
}))

test('参考仓进上下文：首派渲染段落与路径，并有 typed ref；路径不可访问注明且派工照常', () => withProject(async ({ h, projects, project, dir, root }) => {
  const ok = dir('ref-ok')
  const gone = dir('ref-gone')
  await projects.addRepo({ projectId: project.project_id, path: ok })
  await projects.addRepo({ projectId: project.project_id, path: gone })
  renameSync(gone, join(root, 'away'))
  const d = await delivered(h, 'm-1', 'implement')
  const prompt = promptOf(h, d.dispatch_id)
  assert.match(prompt, /参考代码仓/u)
  assert.match(prompt, /不强制/u)
  assert.ok(prompt.includes(`ref-ok：${ok}`), prompt)
  assert.ok(prompt.includes(`ref-gone：${gone}（当前不可访问）`), prompt)
  assert.deepEqual(reload(h, d.dispatch_id).context_refs?.filter(r => r.role === 'reference_repos').map(r => [r.kind, r.delivery]), [['reference_repos', 'rendered']])
  assert.equal(reload(h, d.dispatch_id).state, 'submitted')
}))

test('同一会话路径集不变不重复下发；加了参考仓才再下发；移除后的历史派工仍能查到行', () => withProject(async ({ h, projects, project, dir }) => {
  const first = await projects.addRepo({ projectId: project.project_id, path: dir('r1') }) as { repo_id: string }
  const a = await answered(h, 'm-1', 'implement', '做完了')
  assert.match(promptOf(h, a.dispatch_id), /参考代码仓/u)
  h.f.tick()
  const b = await answered(h, 'm-2', 'implement', '继续')
  assert.doesNotMatch(promptOf(h, b.dispatch_id), /参考代码仓/u, '路径集没变')
  assert.equal(reload(h, b.dispatch_id).context_refs?.find(r => r.role === 'reference_repos')?.delivery, 'in_session')
  h.f.tick()
  await projects.addRepo({ projectId: project.project_id, path: dir('r2') })
  const c = await answered(h, 'm-3', 'implement', '再继续')
  const prompt = promptOf(h, c.dispatch_id)
  assert.match(prompt, /r1：/u)
  assert.match(prompt, /r2：/u)
  await projects.removeRepo({ projectId: project.project_id, repoId: first.repo_id })
  assert.ok(h.f.store.get('repo_refs', first.repo_id)?.removed_at !== undefined)
  assert.ok(reload(h, a.dispatch_id).reference_repo_ids?.includes(first.repo_id), '历史派工的记录不变')
}))

test('消息里粘贴了参考仓路径：不算手工粘贴任务材料（context_manual 不被路径段触发）', () => withProject(async ({ h, projects, project, root }) => {
  // 目录名够长，能达到 context_manual 的比对窗口；否则这条测不到东西。
  const longName = 'reference-repository-with-a-long-enough-directory-name-for-matching'
  const ref = join(root, longName)
  mkdirSync(ref)
  await projects.addRepo({ projectId: project.project_id, path: ref })
  const pasted = `${longName}：${ref}`
  const body = `@codex 看看这个 ${pasted}`
  const start = body.indexOf(pasted)
  const d = await delivered(h, 'm-1', 'implement', undefined, { body, pasteMarks: [{ start, end: start + pasted.length }] })
  assert.match(promptOf(h, d.dispatch_id), new RegExp(longName, 'u'), '路径确实渲染进了上下文')
  assert.equal(reload(h, d.dispatch_id).context_manual, false)
}))
