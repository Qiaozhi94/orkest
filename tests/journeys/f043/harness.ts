/**
 * F043 验收轨（[TEST]）旅程支架：真实 core-storage（临时目录）+ Core 公开服务（派工 / 任务 / 生命周期 / 协调 / 审批策略 / 项目）+ 假执行器。
 *
 * 与 `packages/core-service/tests/support/dispatch-harness.ts` 同一装配，多出两处可注入：
 * - `scratch`：草稿端口（缺省内存假端口，根 `/scratch`；需要真实落盘时注入 `createScratchPort`）；
 * - `fallbackWorkspace`：全局目录（「启动目录」；缺省 `/repo`，T901 用一个真实 git 仓库）。
 *
 * 只按 spec / design 的公开契约断言（SDT 双轨：不读产品实现）。成员「写文件」由测试在执行器收到的工作目录里代写：
 * 进程的 cwd = 该会话 `start` 请求的 `workspace`（续派不再带目录，沿用进程 cwd）。
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ExecutionRef, Room, Task, WorkMode } from '@qiaozhi/orkest-core-domain'
import { ApprovalPolicyService, CoordinatorService, DispatchService, HandoffIntake, LifecycleService, RecommendationLanding, TaskService } from '@qiaozhi/orkest-core-service/logic'
import type { Rejection, SendInput, SendResult } from '@qiaozhi/orkest-core-service/logic'

import { ProjectService } from '../../../packages/core-service/src/project-service.ts'
import type { ScratchPort } from '../../../packages/core-service/src/scratch-port.ts'
import { coreFixture } from '../../../packages/core-service/tests/support/core.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, NATIVE_MEMBER, OPENCODE, ZCODE, at } from '../../../packages/core-service/tests/support/dispatch-harness.ts'
import { FakeExecutors, ManualTimers } from '../../../packages/core-service/tests/support/fake-executors.ts'
import { fakeScratch } from '../../../packages/core-service/tests/support/fake-scratch.ts'
import type { FakeScratch } from '../../../packages/core-service/tests/support/fake-scratch.ts'

export { CLAUDE, CODEX, at }

const COMBOS = new Map([CODEX, CLAUDE, ZCODE, OPENCODE, NATIVE_MEMBER].map(c => [c.comboRef, c]))

export interface JourneyOptions {
  readonly scratch?: ScratchPort
  readonly fallbackWorkspace?: string
}

export type F043Journey = Awaited<ReturnType<typeof f043Journey>>

export async function f043Journey(opts: JourneyOptions = {}) {
  const f = await coreFixture()
  const scratch = opts.scratch ?? fakeScratch()
  const fallbackWorkspace = opts.fallbackWorkspace ?? '/repo'
  const executors = new FakeExecutors()
  executors.setCapabilities('codex', { stop: true, resume: true })
  executors.setCapabilities('claude-code', { stop: true, resume: true })
  const timers = new ManualTimers()
  const comboFacts = async () => DEFAULT_FACTS
  const dispatch = new DispatchService({
    ...f, executors, timers, fallbackWorkspace, scratch, resolveCombo: ref => COMBOS.get(ref), resubscribeDelayMs: 1,
    readSessionEvents: executors.readSessionEvents, readWorkspaceFile: executors.readWorkspaceFile, runtimes: executors, comboFacts,
  })
  const intake = new HandoffIntake({ ...f, comboFacts, isReady: () => dispatch.isReady })
  dispatch.registerHostTools(intake.registration())
  new RecommendationLanding({ ...f, comboFacts, waitIntake: (id: string) => intake.idle(id) }, dispatch).attach()
  dispatch.markReady()
  const coordinator = new CoordinatorService({ ...f, comboFacts }, dispatch)
  coordinator.attach()
  const lifecycle = new LifecycleService({ store: f.store, operations: f.operations, now: f.now, dispatch, coordinator, executors, timeoutMs: 2_000, pollMs: 5, log: () => undefined })
  const tasks = new TaskService(f)
  const policy = new ApprovalPolicyService({ ...f, scopeRootFor: async w => w, fallbackWorkspace })
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: dispatch.lifecycleHost.inQueue })

  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) { await new Promise(r => setTimeout(r, 2)); await dispatch.idle() } }
  const elapse = async (): Promise<void> => { timers.fireAll(); await dispatch.idle(); await settle() }

  let n = 0
  const newTask = async (goal = '随手的任务'): Promise<{ readonly task: Task; readonly room: Room }> => {
    const made = await tasks.createTask({ goal, idempotencyKey: `t-${++n}-${goal}` })
    return made
  }
  const task = (taskId: string): Task => { const t = f.store.get('tasks', taskId); assert.ok(t, `任务不在：${taskId}`); return t }
  const room = (roomId: string): Room => { const r = f.store.get('rooms', roomId); assert.ok(r, `会话不在：${roomId}`); return r }
  const reload = (dispatchId: string): Dispatch => { const d = f.store.get('dispatches', dispatchId); assert.ok(d, `派工不在：${dispatchId}`); return d }
  const exec = (dispatchId: string): ExecutionRef | undefined => f.store.get('executions', executionIdOf(dispatchId))

  const send = (roomId: string, clientMessageId: string, refs: readonly string[] = [CODEX.comboRef], mode: WorkMode = 'implement', extra: Partial<SendInput> = {}): Promise<SendResult> =>
    dispatch.send({ roomId, clientMessageId, body: `@成员 ${clientMessageId}`, mentions: refs.map(comboRef => ({ comboRef })), mode, ...extra })

  /** 派一条（单成员）并让它交付；返回交付后的派工记录（不论成败）。 */
  const delivered = async (roomId: string, clientMessageId: string, refs: readonly string[] = [CODEX.comboRef], mode: WorkMode = 'implement', extra: Partial<SendInput> = {}): Promise<Dispatch> => {
    const r = await send(roomId, clientMessageId, refs, mode, extra)
    assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`)
    await elapse()
    return reload(r.dispatches[0]!.dispatch_id)
  }

  /** 以给定回答结算一条已交付的派工（之后时间前进，续派在它结算之后提交）。 */
  const answer = async (dispatchId: string, text = '做完了。'): Promise<Dispatch> => {
    const e = exec(dispatchId)
    assert.ok(e, `派工未交付：${reload(dispatchId).state} ${reload(dispatchId).failure_code ?? ''} ${reload(dispatchId).failure_detail ?? ''}`)
    executors.writeTurn(e.executor_session_id, e.execution_id, 'completed', text)
    executors.emit(e.executor_session_id, { kind: 'turn_completed', ...at() })
    await settle()
    f.tick()
    return reload(dispatchId)
  }

  /** 派、交付并结算。 */
  const answered = async (roomId: string, clientMessageId: string, refs?: readonly string[], mode?: WorkMode, extra?: Partial<SendInput>): Promise<Dispatch> => {
    const d = await delivered(roomId, clientMessageId, refs, mode, extra)
    return answer(d.dispatch_id)
  }

  /** 会话所在进程的 cwd：拉起该会话的那次 `start` 的 `workspace`（假执行器缺省会话 id = `<executor>:<executionId>`）。 */
  const sessionCwd = (sessionId: string): string | undefined => {
    const call = [...executors.calls.start].reverse().find(c => (c.sessionId ?? `${c.executorId}:${c.executionId ?? 'x'}`) === sessionId)
    return call?.workspace
  }
  /** 这条派工的成员实际在哪个目录干活（会话进程的 cwd）。 */
  const cwdOf = (dispatchId: string): string | undefined => {
    const e = exec(dispatchId)
    return e === undefined ? undefined : sessionCwd(e.executor_session_id)
  }
  /** 成员在自己的 cwd 里写一个文件（真实落盘）。 */
  const memberWrites = (dispatchId: string, name: string, content: string): string => {
    const cwd = cwdOf(dispatchId)
    assert.ok(cwd !== undefined, `派工 ${dispatchId} 没有进程目录`)
    mkdirSync(cwd, { recursive: true })
    const p = join(cwd, name)
    writeFileSync(p, content)
    return p
  }
  /** 成员在自己的 cwd 里读文件；读不到返回 undefined。 */
  const memberReads = (dispatchId: string, name: string): string | undefined => {
    const cwd = cwdOf(dispatchId)
    if (cwd === undefined) return undefined
    const p = join(cwd, name)
    return existsSync(p) ? readFileSync(p, 'utf8') : undefined
  }

  const close = async (): Promise<void> => { dispatch.close(); await f.close() }
  return {
    f, store: f.store, executors, timers, dispatch, coordinator, lifecycle, tasks, policy, projects, scratch, fallbackWorkspace,
    newTask, task, room, reload, exec, send, delivered, answer, answered, elapse, settle, sessionCwd, cwdOf, memberWrites, memberReads, close,
  }
}

/** 草稿目录的约定路径（design §2「作用域键」）。 */
export const taskScratch = (root: string, taskId: string): string => join(root, `task-${taskId}`)
export const roomScratch = (root: string, roomId: string): string => join(root, `room-${roomId}`)

export const ok = <T>(r: T | Rejection): T => {
  assert.ok(!(typeof r === 'object' && r !== null && 'ok' in r && (r as Rejection).ok === false), `被拒：${JSON.stringify(r)}`)
  return r as T
}

/** 内存假端口里「本次新建」（含删除后重建）的次数：按 `prepare` 前后 dirs 的变化计数。 */
export function countingScratch(inner: FakeScratch = fakeScratch()): FakeScratch & { readonly created: string[] } {
  const created: string[] = []
  return Object.assign(Object.create(null) as object, inner, {
    created,
    prepare: async (path: string) => {
      const r = await inner.prepare(path)
      if (r.ok && r.created) created.push(r.path)
      return r
    },
  }) as FakeScratch & { readonly created: string[] }
}
