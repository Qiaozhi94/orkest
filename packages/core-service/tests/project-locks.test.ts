/**
 * F012 T006（`FR-004`、`AC-002`）—— 任务的项目何时可改。锁定从派工事实派生，判定在派工队列内，所以和首派的竞争用真实队列测。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'
import ts from 'typescript'

import { TaskService } from '../src/logic.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectView } from '../src/project-service.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
interface Ctx { readonly h: H; readonly tasks: TaskService; readonly projects: ProjectService; project(name: string): Promise<ProjectView>; setProject(taskId: string, projectId?: string): ReturnType<TaskService['setProject']> }

async function withCtx(run: (c: Ctx) => Promise<void>): Promise<void> {
  const h = await dispatchHarness()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-locks-')))
  const projects = new ProjectService({ store: h.f.store, now: h.f.now, inDispatchQueue: h.dispatch.lifecycleHost.inQueue })
  const tasks = new TaskService(h.f)
  const project = async (name: string): Promise<ProjectView> => {
    const path = join(root, name)
    mkdirSync(path)
    const made = await projects.createProject({ title: name, path, idempotencyKey: `p-${name}` })
    if ('ok' in made) throw new Error(made.message)
    return made
  }
  const setProject: Ctx['setProject'] = (taskId, projectId) => tasks.setProject({ taskId, ...(projectId === undefined ? {} : { projectId }) }, h.dispatch.lifecycleHost.inQueue)
  try { await run({ h, tasks, projects, project, setProject }) } finally { await h.f.close(); rmSync(root, { recursive: true, force: true }) }
}

const code = (v: unknown): string | undefined => ((v as Rejection).ok === false ? (v as Rejection).code : undefined)
const send = (h: H, roomId: string, id = 'm-1') => h.dispatch.send({ roomId, clientMessageId: id, body: '@codex 干活', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', modeSource: 'user' })

test('没有派工时：可改项目、可去掉项目；不存在 / 已归档的目标拒绝；任务不存在', () => withCtx(async ({ h, tasks, projects, project, setProject }) => {
  const { task } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
  const a = await project('a')
  assert.equal(code(await setProject(task.task_id, a.project_id)), undefined)
  assert.equal(h.f.store.get('tasks', task.task_id)?.project_id, a.project_id)
  assert.equal(code(await setProject(task.task_id)), undefined)
  assert.equal(h.f.store.get('tasks', task.task_id)?.project_id, undefined)
  assert.equal(code(await setProject(task.task_id, 'prj_none')), 'project_not_found')
  await projects.setProjectArchived({ projectId: a.project_id, archived: true })
  assert.equal(code(await setProject(task.task_id, a.project_id)), 'project_archived')
  assert.equal(code(await setProject('tsk_none', a.project_id)), 'task_not_found')
  assert.equal(code(await tasks.setProject({ taskId: task.task_id, projectId: 42 as never }, h.dispatch.lifecycleHost.inQueue)), 'invalid_input')
}))

test('任务已提交过派工：拒绝，记录不变；设回同一个项目是空操作', () => withCtx(async ({ h, tasks, project, setProject }) => {
  const a = await project('a')
  const b = await project('b')
  const { task, room } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k', projectId: a.project_id })
  await send(h, room.room_id)
  await h.dispatch.idle?.()
  const before = h.f.store.get('tasks', task.task_id)
  assert.equal(code(await setProject(task.task_id, b.project_id)), 'task_project_locked')
  assert.equal(code(await setProject(task.task_id)), 'task_project_locked')
  assert.equal(code(await setProject(task.task_id, a.project_id)), undefined, '没有变化不算改')
  assert.deepEqual(h.f.store.get('tasks', task.task_id), before)
}))

for (const [name, over] of [
  ['交付结果不明', { state: 'failed', failure_code: 'delivery_unknown' }],
  ['转成任务前的派工（快照没有 task_id）', { state: 'settled', submitted_at: '2026-09-23T09:00:00.000Z', task_id: undefined }],
] as const) {
  test(`锁定也包括：${name}`, () => withCtx(async ({ h, tasks, project, setProject }) => {
    const a = await project('a')
    const { task, room } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
    const d = {
      dispatch_id: 'dsp_1', room_id: room.room_id, origin: 'user', target_participant_id: 'par_1', combo_snapshot: {}, instruction: 'i', context_sources: [],
      adoption: 'pending', idempotency_key: 'idm_1', created_at: '2026-09-23T09:00:00.000Z', task_id: task.task_id, ...over,
    } as unknown as Dispatch
    await h.f.store.put('dispatches', d)
    assert.equal(code(await setProject(task.task_id, a.project_id)), 'task_project_locked')
  }))
}

test('交付前就失败的派工：结算后解除锁定', () => withCtx(async ({ h, tasks, project, setProject }) => {
  const a = await project('a')
  const { task, room } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
  await h.f.store.put('dispatches', {
    dispatch_id: 'dsp_1', room_id: room.room_id, task_id: task.task_id, origin: 'user', target_participant_id: 'par_1', combo_snapshot: {}, instruction: 'i', context_sources: [],
    adoption: 'pending', idempotency_key: 'idm_1', created_at: '2026-09-23T09:00:00.000Z', state: 'failed', failure_code: 'start_interrupted',
  } as unknown as Dispatch)
  assert.equal(code(await setProject(task.task_id, a.project_id)), undefined)
}))

test('作用域闸：任务已关闭不能改项目（taskWritable）', () => withCtx(async ({ h, tasks, project, setProject }) => {
  const a = await project('a')
  const { task } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
  await h.f.store.put('tasks', { ...task, lifecycle: 'closed' })
  assert.equal(code(await setProject(task.task_id, a.project_id)), 'task_closed')
}))

test('并发：首派排在前面 → 改项目被拒；改项目排在前面 → 首派时已是新项目（真实派工队列）', () => withCtx(async ({ h, tasks, project, setProject }) => {
  const a = await project('a')
  const first = await tasks.createTask({ goal: 'g', idempotencyKey: 'k1' })
  const [sent, change] = await Promise.all([send(h, first.room.room_id), setProject(first.task.task_id, a.project_id)])
  assert.ok(sent.ok, JSON.stringify(sent))
  assert.equal(code(change), 'task_project_locked')
  const second = await tasks.createTask({ goal: 'g', idempotencyKey: 'k2' })
  const [change2, sent2] = await Promise.all([setProject(second.task.task_id, a.project_id), send(h, second.room.room_id, 'm-2')])
  assert.equal(code(change2), undefined)
  assert.ok(sent2.ok, JSON.stringify(sent2))
  assert.equal(h.f.store.get('tasks', second.task.task_id)?.project_id, a.project_id)
}))

/** 持任务链 / Room 链的回调里出现这些名字，就是反向嵌套：派工队列 → 任务链是唯一允许的顺序。 */
const FORBIDDEN = new Set(['inQueue', 'inDispatchQueue', 'queue', 'lifecycleHost'])
function reverseNestingIn(text: string): string[] {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out: string[] = []
  const scan = (node: ts.Node, owner: string): void => {
    if (ts.isIdentifier(node) && FORBIDDEN.has(node.text)) out.push(`${owner}: ${node.text}`)
    ts.forEachChild(node, child => { scan(child, owner) })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === 'serializeTaskWrite' || node.expression.text === 'serializeRoomWrite')) {
      for (const arg of node.arguments) if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) scan(arg.body, node.expression.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

test('结构断言：持任务链 / Room 链的回调不进派工队列（获取顺序只有「派工队列 → 任务链」，否则死锁）', () => {
  const src = new URL('../src/', import.meta.url)
  const hits = readdirSync(src).filter(f => f.endsWith('.ts')).flatMap(f => reverseNestingIn(readFileSync(new URL(f, src), 'utf8')).map(h => `${f} ${h}`))
  assert.deepEqual(hits, [])
  assert.deepEqual(reverseNestingIn('serializeTaskWrite(store, id, async () => { await host.inQueue(() => work()) })'), ['serializeTaskWrite: inQueue'], '门禁自测')
  assert.deepEqual(reverseNestingIn('serializeRoomWrite(store, id, () => this.queue.run(work))'), ['serializeRoomWrite: queue'], '门禁自测')
})

// ---- F053 T006（`FR-004`、`AC-004`）：项目下只有独立会话派过工，主目录同样锁定。

test('F053：项目下只有已派工的独立会话 → 改主目录被拒；派工只是 proposed / 交付前失败 → 不锁', () => withCtx(async ({ h, projects, project }) => {
  const p = await project('a')
  const nextPath = (name: string): string => { const dir = join(realpathSync(tmpdir()), `f053-lock-${name}-${process.pid}-${Date.now()}`); mkdirSync(dir); return dir }
  await h.f.store.put('rooms', { room_id: 'rom_solo', project_id: p.project_id, title: 'solo', state: 'active', created_at: h.f.now() })
  const seed = async (id: string, over: Partial<Dispatch>): Promise<void> => h.f.store.put('dispatches', {
    dispatch_id: id, room_id: 'rom_solo', origin: 'user', target_participant_id: 'par_1', combo_snapshot: {}, instruction: 'i', context_sources: [], adoption: 'pending',
    state: 'settled', idempotency_key: `idm_${id}`, created_at: h.f.now(), ...over,
  } as Dispatch)
  await seed('dsp_proposed', { state: 'proposed' })
  await seed('dsp_failed', { state: 'failed', failure_code: 'start_interrupted' })
  const free = nextPath('free')
  try {
    assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: free })), undefined, '还没有决定性派工：可改')
    await seed('dsp_sub', { submitted_at: h.f.now() })
    const blocked = nextPath('blocked')
    try {
      assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: blocked })), 'project_workspace_locked')
      const row = (await projects.listRepos({ projectId: p.project_id })).find(r => r.role === 'primary')
      assert.equal(row?.primary_locked, true, 'listRepos 的锁定标记同一谓词')
    } finally { rmSync(blocked, { recursive: true, force: true }) }
  } finally { rmSync(free, { recursive: true, force: true }) }
}))

test('F053：别的项目的独立会话派过工，不锁本项目', () => withCtx(async ({ h, projects, project }) => {
  const a = await project('a')
  const b = await project('b')
  await h.f.store.put('rooms', { room_id: 'rom_b', project_id: b.project_id, title: 'b', state: 'active', created_at: h.f.now() })
  await h.f.store.put('dispatches', {
    dispatch_id: 'dsp_b', room_id: 'rom_b', origin: 'user', target_participant_id: 'par_1', combo_snapshot: {}, instruction: 'i', context_sources: [], adoption: 'pending',
    state: 'settled', idempotency_key: 'idm_b', created_at: h.f.now(), submitted_at: h.f.now(),
  } as Dispatch)
  const target = join(realpathSync(tmpdir()), `f053-lock-other-${process.pid}-${Date.now()}`)
  mkdirSync(target)
  try { assert.equal(code(await projects.setPrimaryRepo({ projectId: a.project_id, path: target })), undefined) } finally { rmSync(target, { recursive: true, force: true }) }
}))
