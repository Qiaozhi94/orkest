/**
 * T015 — `orkestTasks`：Task 的唯一写 owner（spec FR-001 / IR-001）。
 *
 * - 创建任务即建主 Room 与用户参与者（FR-002）；不创建 Coordinator 参与者（ADR-0011）。
 * - 幂等：全部 id 由创建请求的幂等键确定性派生；每条记录「已有就保留、没有才写」，所以重复提交与
 *   中途崩溃后的重试都得到同一组对象，已写记录不被改写。幂等记录最后写，作为「创建已完成」的标记。
 * - 同一幂等键配不同目标或不同初始审批档 → 结构化拒绝（调用方 bug，当场说出来）。初始档记在幂等记录上（F018-CODE-006）：
 *   任务的当前档用户可改，拿它比会误拒原请求的重试、放过不同请求；只写了 Task 就崩溃（还没有幂等记录）时退而比 Task 上的档。
 *   同键创建按任务 id 排进 task-writes 的串行链（与改档 / 置顶同链），并发提交不交错（F018-CODE-006 Round 2）。
 * - **不提供 `work_state` 写接口**：F003 列表状态只由 Dispatch / ExecutionRef 派生（spec §5）。
 * - F009 `setFlags`：只改置顶 / 收藏两个既有字段与 `updated_at`（不是状态写接口），整条经 `CoreStore.put` 写入。
 * - F033 `setTitle`（行菜单「重命名」，FR-009）：只改既有字段 `title` 与 `updated_at`；trim 后为空 = 清除、回退到目标首行。
 *   与 `setFlags` 按 taskId 共用串行链。「最近活动」排序不读 `updated_at`，改名不会把任务顶到前面。
 * - F018 `createTask` 写入所选审批档（缺省 `standard`）与默认两条红线的**副本**（FR-001 / FR-007）：写入后用户删光即保持空数组，
 *   不再补默认（读时缺省补默认只对 F018 之前的旧任务成立，见 core-domain `taskRedLines`）。改档 / 改红线在 approval-policy.ts，
 *   与这里的置顶 / 改名共用同一条按任务的串行链（task-writes.ts）。
 */
import { APPROVAL_TIERS, DEFAULT_APPROVAL_TIER, DEFAULT_RED_LINES, taskProjectLocked, currentGoalRevision, firstGoalOf, goalRevisionIdOf, lifecycleEventIdOf, planGoalChange, taskCreationIdsOf } from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier, Room, Task } from '@qiaozhi/orkest-core-domain'

import type { CoreDeps } from './deps.ts'
import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { ensureUserParticipant, putIfAbsent } from './room-writer.ts'
import { taskWritable } from './scope-gate.ts'
import { putNewTask, serializeTaskWrite } from './task-writes.ts'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

/** F012：建任务时项目不可用。`createChecked` / `startTask` 把它转成结构化拒绝；`createTask` 原样抛（调用方传错就当场说出来）。 */
export class ProjectTargetError extends Error {
  readonly rejection: Rejection
  constructor(rejection: Rejection) { super(rejection.message); this.rejection = rejection }
}

/** 任务能不能归到这个项目：不传 = 无项目，总可以。 */
export function projectTargetRejection(store: Pick<CoreStore, 'get'>, projectId: string | undefined): Rejection | undefined {
  if (projectId === undefined) return undefined
  const project = store.get('projects', projectId)
  if (project === undefined || project.deleted_at !== undefined) return reject('project_not_found', '项目不存在或已删除')
  return project.state === 'archived' ? reject('project_archived', `项目「${project.title}」已归档，不能接收新任务`) : undefined
}

export class TaskService {
  private readonly deps: CoreDeps

  constructor(deps: CoreDeps) {
    this.deps = deps
  }

  async createTask(input: { goal: string; projectId?: string; idempotencyKey: string; approvalTier?: ApprovalTier }): Promise<{ task: Task; room: Room }> {
    if (input.approvalTier !== undefined && !(APPROVAL_TIERS as readonly unknown[]).includes(input.approvalTier)) {
      throw new Error(`unknown approval tier "${String(input.approvalTier)}"`)
    }
    const ids = taskCreationIdsOf(input.idempotencyKey)
    // 同一幂等键的创建排进该任务的串行链：「读已有 → 比对 → 写」整段不与同键的另一次创建交错（F018-CODE-006 Round 2）
    return serializeTaskWrite(this.deps.store, ids.task_id, () => createOnce(this.deps, input, ids))
  }

  /** F012：「仅创建」的 Remote 入口。项目不可用返回拒绝，不抛错；同键异参的冲突也转成拒绝（新建页要显示它）。 */
  async createChecked(input: { goal: string; projectId?: string; idempotencyKey: string; approvalTier?: ApprovalTier }): Promise<{ task: Task; room: Room } | Rejection> {
    if (input.projectId !== undefined && typeof input.projectId !== 'string') return reject('invalid_input', 'projectId 必须是字符串')
    try {
      return await this.createTask(input)
    } catch (error) {
      if (error instanceof ProjectTargetError) return error.rejection
      if (this.getTask(taskCreationIdsOf(input.idempotencyKey).task_id) !== undefined) return reject('idempotency_conflict', '这个新建请求已用于另一个目标或项目；请清空输入后重新写')
      throw error
    }
  }

  /** F012：`startTask` 的零写入预检。这个请求已经建好过就不再校验：项目后来归档了，原请求的重试照样要补齐。 */
  projectPrecheck(idempotencyKey: string, projectId: string | undefined): Rejection | undefined {
    if (this.deps.store.get('idempotency', taskCreationIdsOf(idempotencyKey).idempotency_key) !== undefined) return undefined
    return projectTargetRejection(this.deps.store, projectId)
  }

  /**
   * F012 FR-004：改任务的项目或去掉项目。锁定后拒绝，否则同一任务的成员会分散到两个目录。
   * 判定在派工队列内（`pending_start` 在其内写入，排在前面的首派看得到），写入再经任务链；获取顺序只有「派工队列 → 任务链」。
   */
  setProject(input: { readonly taskId: string; readonly projectId?: string }, inDispatchQueue: <T>(task: () => Promise<T>) => Promise<T>): Promise<Task | Rejection> {
    if (input.projectId !== undefined && typeof input.projectId !== 'string') return Promise.resolve(reject('invalid_input', 'projectId 必须是字符串'))
    const { store, now } = this.deps
    return inDispatchQueue(() => serializeTaskWrite(store, input.taskId, async () => {
      const task = store.get('tasks', input.taskId)
      if (task === undefined) return reject('task_not_found', '任务不存在')
      const closed = taskWritable(store, input.taskId)
      if (closed !== undefined) return closed
      if (task.project_id === input.projectId) return task
      const target = projectTargetRejection(store, input.projectId)
      if (target !== undefined) return target
      if (taskProjectLocked({ dispatches: store.list('dispatches'), rooms: store.list('rooms') }, input.taskId)) return reject('task_project_locked', '任务已派过工，成员已在原目录工作，不能更换项目')
      const { project_id: _old, ...rest } = task
      const next: Task = { ...rest, ...(input.projectId === undefined ? {} : { project_id: input.projectId }), updated_at: now() }
      await store.put('tasks', next)
      return next
    }))
  }

  /** F009 FR-009 / IR-004：置顶 / 收藏。只改传入的字段；任务不存在 → `task_not_found`。 */
  setFlags(taskId: string, flags: { readonly pinned?: boolean; readonly starred?: boolean }): Promise<Task | Rejection> {
    // F009-CODE-021：Remote 入参不经类型检查——先在业务边界校验，非法入参给 typed 拒绝，而不是让 CoreStore 的 schema 抛 ZodError。
    const invalid = invalidFlagsOf(taskId, flags)
    if (invalid !== undefined) return Promise.resolve({ ok: false, code: 'invalid_input', message: invalid })
    return serializeTaskWrite(this.deps.store, taskId, () => writeFlags(this.deps, taskId, flags))
  }

  /**
   * F038（DR-001 / Q-003）：启动对账之后、门开之前逐任务迁移 `starred → pinned`。单个任务失败不阻塞（记日志）：
   * 记录写失败 → 该任务不动、下次启动重试；记录已写而置顶写失败 → 该任务漏迁、不重试（宁可漏迁也不覆盖用户意图）。
   */
  async migrateStarredToPinned(): Promise<void> {
    for (const t of this.deps.store.list('tasks')) {
      if (this.deps.isClosed?.() === true) return
      try {
        await migrateTaskStarredToPinned(this.deps, t.task_id)
      } catch (error) {
        const phase = error instanceof StarMigrationError ? error.phase : undefined
        console.error(phase === 'pin'
          ? `[orkest] F038 置顶迁移：任务 ${t.task_id} 的迁移记录已写、置顶没写进去——该任务漏迁，之后不会重试（宁可漏迁也不覆盖用户意图）`
          : `[orkest] F038 置顶迁移：任务 ${t.task_id} 的迁移记录没写进去——任务未改动，下次启动重试`, error)
      }
    }
  }

  /** F033 FR-009：重命名。非法入参 → `invalid_input`；任务不存在 → `task_not_found`；都不抛。 */
  setTitle(taskId: string, title: string): Promise<Task | Rejection> {
    if (typeof taskId !== 'string' || taskId === '') return Promise.resolve({ ok: false, code: 'invalid_input', message: 'taskId 必须是非空字符串' })
    if (typeof title !== 'string') return Promise.resolve({ ok: false, code: 'invalid_input', message: 'title 必须是字符串（清除标题传空串）' })
    return serializeTaskWrite(this.deps.store, taskId, () => writeTitle(this.deps, taskId, title.trim()))
  }

  /**
   * F011 FR-007：改目标——带期望版本（版本不符 `goal_conflict`，别处已改过），任务链内现读现写：先补写当前版本、再写新版本
   * （版本记录写入后不改，putIfAbsent），Task 指向新版本，最后记 `goal_changed{from,to}`。正文没变不出新版本。
   */
  setGoal(taskId: string, goal: string, expectedRevision: number): Promise<Task | Rejection> {
    const text = typeof goal === 'string' ? goal.trim() : ''
    if (text === '') return Promise.resolve({ ok: false, code: 'invalid_input', message: '目标不能为空' })
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) return Promise.resolve({ ok: false, code: 'invalid_input', message: 'expectedRevision 须是正整数' })
    return serializeTaskWrite(this.deps.store, taskId, () => writeGoal(this.deps, taskId, text, expectedRevision))
  }

  /**
   * F011-CODE-001：启动续做——每个改过目标的任务续完中断的改目标、补写缺的 goal_changed 事件（幂等）。
   * 各任务在自己的串行链里做，不与并发的改目标交错。
   */
  async healGoalEvents(): Promise<void> {
    for (const t of this.deps.store.list('tasks')) {
      const pendingNext = this.deps.store.get('task_goals', goalRevisionIdOf(t.task_id, currentGoalRevision(t) + 1)) !== undefined
      if (currentGoalRevision(t) <= 1 && !pendingNext) continue
      await serializeTaskWrite(this.deps.store, t.task_id, async () => {
        const fresh = this.deps.store.get('tasks', t.task_id)
        if (fresh !== undefined) await finishPendingGoal(this.deps, fresh)
      })
    }
  }

  getTask(taskId: string): Task | undefined {
    return this.deps.store.get('tasks', taskId)
  }

  listTasks(): readonly Task[] {
    return this.deps.store.list('tasks')
  }
}

/** 一次创建（已在该任务的串行链里）：读已有 → 比对目标与初始档 → 逐条「已有就保留、没有才写」。 */
async function createOnce(deps: CoreDeps, input: { goal: string; projectId?: string; idempotencyKey: string; approvalTier?: ApprovalTier }, ids: ReturnType<typeof taskCreationIdsOf>): Promise<{ task: Task; room: Room }> {
  const { store, now } = deps
  const existing = store.get('tasks', ids.task_id)
  // F011 FR-008：比第 1 版目标——目标改过之后，原请求的重试不被误判冲突。
  if (existing !== undefined && firstGoalOf(existing, store.list('task_goals')) !== input.goal) {
    throw new Error(`idempotency key "${input.idempotencyKey}" was already used for a task with a different goal`)
  }
  const record = store.get('idempotency', ids.idempotency_key)
  const originalTier = record !== undefined ? record.approval_tier : existing?.approval_tier
  // F013 DOC-009：幂等只比显式档——不带档的重试命中原记录、沿用原档，不拿当前默认档去比（改了默认档也不误判冲突）。
  if (existing !== undefined && input.approvalTier !== undefined && originalTier !== undefined && originalTier !== input.approvalTier) {
    throw new Error(`idempotency key "${input.idempotencyKey}" was already used for a task with a different approval tier`)
  }
  // F013 DR-002 / #49：只有真正新建、且请求不带档时才读默认档，并显式写进记录；命中原记录沿用原档。
  const tier = input.approvalTier ?? (existing === undefined ? deps.defaultTier?.() ?? DEFAULT_APPROVAL_TIER : originalTier ?? DEFAULT_APPROVAL_TIER)
  // F012 DR-008：比创建时的项目（记在幂等记录上），不比任务当前值：改过项目之后，原请求的重试不误判。
  const originalProject = record !== undefined ? record.project_id : existing?.project_id
  if (existing !== undefined && originalProject !== input.projectId) {
    throw new Error(`idempotency key "${input.idempotencyKey}" was already used for a task in a different project`)
  }
  if (existing === undefined) {
    const target = projectTargetRejection(store, input.projectId)
    if (target !== undefined) throw new ProjectTargetError(target)
  }
  const at = now()
  const project = input.projectId === undefined ? {} : { project_id: input.projectId }
  // F013（DR-001）：已在本任务的任务链内，再进全局编号链取号并写记录（幂等命中不取号）。
  const task = await putNewTask(store, {
    task_id: ids.task_id, goal: input.goal, lifecycle: 'open', work_state: 'idle',
    pinned: false, starred: false, created_at: at, updated_at: at, ...project,
    approval_tier: tier, red_lines: DEFAULT_RED_LINES.map(r => ({ ...r })),
  }, deps.keyPrefix, () => {
    // 项目软删也在编号链内判关联，防止建任务与删除并发时留下不可见项目。
    const refused = projectTargetRejection(store, input.projectId)
    if (refused !== undefined) throw new ProjectTargetError(refused)
  })
  const room = await putIfAbsent(store, 'rooms', ids.room_id, {
    room_id: ids.room_id, task_id: ids.task_id, title: firstLine(input.goal), state: 'active', created_at: at, // F012 DR-006：Room 不再写 project_id，归属只读有效任务
  })
  await ensureUserParticipant(deps, room.room_id)
  await putIfAbsent(store, 'idempotency', ids.idempotency_key, {
    idempotency_key: ids.idempotency_key, kind: 'create_task', object_id: ids.task_id, created_at: at, approval_tier: tier, ...project,
  })
  return { task, room }
}

function invalidFlagsOf(taskId: unknown, flags: unknown): string | undefined {
  if (typeof taskId !== 'string' || taskId === '') return 'taskId 必须是非空字符串'
  if (typeof flags !== 'object' || flags === null) return '旗标必须是对象'
  const f = flags as Record<string, unknown>
  if (f.pinned === undefined && f.starred === undefined) return '至少给出 pinned 或 starred 之一'
  for (const k of ['pinned', 'starred'] as const) if (f[k] !== undefined && typeof f[k] !== 'boolean') return `${k} 必须是布尔值`
  return undefined
}

/** setGoal 的一次读-改-写（已在该任务的串行链里）。 */
async function writeGoal(deps: CoreDeps, taskId: string, goal: string, expected: number): Promise<Task | Rejection> {
  const { store, now } = deps
  const found = store.get('tasks', taskId)
  if (found === undefined) return { ok: false, code: 'task_not_found', message: `任务不存在：${taskId}` }
  // F011-CODE-001：上一次改目标写了 N+1 版记录、没来得及推进指针就中断——版本记录写入即已受理，先把那次请求续完，
  // 不能用新正文占同一个版本号（否则交付冻结的正文与 Task 指针分裂）。
  const current = await finishPendingGoal(deps, found)
  // 续完的正是同一请求（期望版本 N、正文相同、续到 N+1）：就是本次请求的结果，按成功返回。
  if (currentGoalRevision(found) === expected && currentGoalRevision(current) === expected + 1 && current.goal === goal) return current
  if (currentGoalRevision(current) !== expected) return { ok: false, code: 'goal_conflict', message: `目标已被改成第 ${String(currentGoalRevision(current))} 版：请看过最新目标后再改` }
  if (current.goal === goal) return current
  const plan = planGoalChange(current, store.list('task_goals'), goal, now())
  for (const r of plan.records) await putIfAbsent(store, 'task_goals', r.id, r)
  await store.put('tasks', plan.task)
  const eventId = lifecycleEventIdOf(goalRevisionIdOf(taskId, plan.to), 0)
  await putIfAbsent(store, 'lifecycle_events', eventId, { event_id: eventId, kind: 'goal_changed', task_id: taskId, actor: 'user', at: plan.task.updated_at, detail: { from: plan.from, to: plan.to } })
  return plan.task
}

/** 第 r 版的 goal_changed 事件（确定性 id，补写幂等）。 */
async function ensureGoalEvent(deps: CoreDeps, taskId: string, revision: number, at: string): Promise<void> {
  if (revision <= 1) return
  const eventId = lifecycleEventIdOf(goalRevisionIdOf(taskId, revision), 0)
  await putIfAbsent(deps.store, 'lifecycle_events', eventId, { event_id: eventId, kind: 'goal_changed', task_id: taskId, actor: 'user', at, detail: { from: revision - 1, to: revision } })
}

/**
 * F011-CODE-001：续完中断的改目标——当前版本 N 之后已有 N+1 版记录（写入即受理），把 Task 指针推进到它并补写事件；
 * 再顺手补齐当前版本缺的事件（指针已推进、事件未写的中断）。返回续完后的 Task。
 */
async function finishPendingGoal(deps: CoreDeps, task: Task): Promise<Task> {
  const { store } = deps
  let current = task
  for (;;) {
    const next = store.get('task_goals', goalRevisionIdOf(current.task_id, currentGoalRevision(current) + 1))
    if (next === undefined) break
    current = { ...current, goal: next.goal, goal_revision: next.revision, updated_at: next.set_at }
    await store.put('tasks', current)
  }
  await ensureGoalEvent(deps, current.task_id, currentGoalRevision(current), store.get('task_goals', goalRevisionIdOf(current.task_id, currentGoalRevision(current)))?.set_at ?? current.updated_at)
  return current
}

/** setTitle 的一次读-改-写：空串即去掉 `title` 字段（不写空串），列表标题回退到目标首行。 */
async function writeTitle(deps: CoreDeps, taskId: string, title: string): Promise<Task | Rejection> {
  const { store, now } = deps
  const current = store.get('tasks', taskId)
  if (current === undefined) return { ok: false, code: 'task_not_found', message: `任务不存在：${taskId}` }
  const { title: _old, ...rest } = current
  const next: Task = { ...rest, ...(title === '' ? {} : { title }), title_source: 'manual', updated_at: now() }
  await store.put('tasks', next)
  return next
}

/** setFlags 的一次读-改-写（模块函数：TaskService 原型上只留公开接口，IR-001 的结构断言按原型方法列举）。 */
async function writeFlags(deps: CoreDeps, taskId: string, flags: { readonly pinned?: boolean; readonly starred?: boolean }): Promise<Task | Rejection> {
  const { store, now } = deps
  const current = store.get('tasks', taskId)
  if (current === undefined) return { ok: false, code: 'task_not_found', message: `任务不存在：${taskId}` }
  // F038（DR-001）：改任一标记之前，若该任务尚无迁移记录，先在同一写串行链内补写；记录写失败则整个操作失败、标记不变。
  if (!migrationRecordExists(store, taskId)) await writeMigrationRecord(deps, taskId)
  const next: Task = {
    ...current,
    ...(flags.pinned === undefined ? {} : { pinned: flags.pinned }),
    ...(flags.starred === undefined ? {} : { starred: flags.starred }),
    updated_at: now(),
  }
  await store.put('tasks', next)
  return next
}

/** F038（DR-001 / Q-003）：逐任务迁移记录的键（确定性、path-safe）。 */
export function starMigrationKey(taskId: string): string {
  return `f038_starred_to_pinned_${taskId}`
}

const STAR_MIGRATION_KIND = 'f038_starred_to_pinned'

/** F038：该任务的迁移记录是否已存在（存在即「迁移不再碰它」）。 */
function migrationRecordExists(store: Pick<CoreStore, 'get'>, taskId: string): boolean {
  return store.get('idempotency', starMigrationKey(taskId)) !== undefined
}

/** F038：写迁移记录（「先记录后改标记」的不变量；写失败即抛出，调用方按失败处理）。 */
async function writeMigrationRecord(deps: CoreDeps, taskId: string): Promise<void> {
  await deps.store.put('idempotency', { idempotency_key: starMigrationKey(taskId), kind: STAR_MIGRATION_KIND, object_id: taskId, created_at: deps.now() })
}

/**
 * F038（DR-001）逐任务迁移（在该任务的写串行链内）：已有记录 → 跳过；否则先写记录、重读任务、`starred && !pinned` 才置顶。
 * 记录写失败 → 任务不动（下次启动重试）；记录已写而置顶写失败 → 该任务漏迁、不重试。
 * 未收藏的任务也写记录：记录 = 这个任务已考察过，此后迁移与用户写都不再按 `starred` 动它；这与「非 starred 不置顶」不矛盾——
 * 记录只标记「已考察」，不表达「已置顶」。代价：每次启动仍遍历全部任务、在写串行链里查一次记录（命中即跳过），不是「不再逐个读它」。
 * 失败按阶段区分（`StarMigrationError.phase`），调用方据此记不同的日志——两种阶段的重试语义相反。
 */
export async function migrateTaskStarredToPinned(deps: CoreDeps, taskId: string): Promise<void> {
  await serializeTaskWrite(deps.store, taskId, async () => {
    if (migrationRecordExists(deps.store, taskId)) return
    try { await writeMigrationRecord(deps, taskId) } catch (cause) { throw new StarMigrationError('record', taskId, cause) }
    const task = deps.store.get('tasks', taskId)
    if (task !== undefined && task.starred === true && task.pinned !== true) {
      try { await deps.store.put('tasks', { ...task, pinned: true, updated_at: deps.now() }) } catch (cause) { throw new StarMigrationError('pin', taskId, cause) }
    }
  })
}

/** 迁移某任务失败的阶段：`record` = 迁移记录没写进去（下次启动重试）；`pin` = 记录已写、置顶没写进去（漏迁，不重试）。 */
export class StarMigrationError extends Error {
  readonly phase: 'record' | 'pin'
  constructor(phase: 'record' | 'pin', taskId: string, cause: unknown) {
    super(`置顶迁移失败（任务 ${taskId}，阶段 ${phase}）`, { cause })
    this.name = 'StarMigrationError'
    this.phase = phase
  }
}

function firstLine(text: string): string {
  return (text.split('\n')[0] ?? '').trim()
}
