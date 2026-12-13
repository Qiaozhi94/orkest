/**
 * F035 T101–T104：独立验收支架。承接 T010 / T011 / T013 / T015。
 * 沿用 F003 的 coreFixture 与 F007 的插件服务装配；Core、storage-domain、sessions、
 * JSONL、接管事务均用真实实现。替身仅是 CLI 适配器，不修改 Core 的方法或状态。
 * 每次 restart 丢弃宿主 Context，在同目录重开；DSH_HOME 始终指向本旅程临时目录。
 */
import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { capabilityBits, freezeCombo } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'
import * as Core from '@qiaozhi/orkest-core-service'
import * as Shared from '@qiaozhi/orkest-executor-shared'
import type { ExecutorAdapter, ExecutorServiceHost } from '@qiaozhi/orkest-executor-shared'
import type { OrkestTasksRemote, OrkestProjectionRemote, OrkestDispatchRemote, OrkestPolicyRemote, OrkestCoordinatorRemote } from '../../../packages/core-service/src/remote.ts'
import type { Rejection } from '@qiaozhi/orkest-core-service/logic'
import type { ExecutionRef, Dispatch } from '@qiaozhi/orkest-core-domain'
import { coreFixture } from '../../../packages/core-service/tests/support/core.ts'
import { bootRealDomain } from '../../../packages/core-storage/tests/support/real-domain.ts'
import { descriptor, fakeAdapter, fakeSession } from '../../../packages/executor-shared/tests/support/registry-harness.ts'
import type { Mention } from '../f003/harness.ts'

export const REPO = join(import.meta.dirname, '../../..')
export const sessionRequire = createRequire(join(REPO, 'packages/executor-shared/package.json'))
export const CODEX = freezeCombo({ executorId: 'codex', model: 'f035-model' }, { adapter: 'Codex' }).comboRef
export const CLAUDE = freezeCombo({ executorId: 'claude-code', model: 'f035-model' }, { adapter: 'Claude Code' }).comboRef
export const stamp = { at: 1_790_000_000_000, elapsedMs: 0 }

interface SessionPersistence {
  open(id: string, access: 'read'): Promise<{ header: { version: number }; read(offset?: number): Promise<{ events: readonly unknown[] }>; close(): Promise<void> }>
  flush(): Promise<void>
}

export function accepted<T>(value: T | Rejection): T {
  assert.ok(!(typeof value === 'object' && value !== null && 'ok' in value && value.ok === false), JSON.stringify(value))
  return value as T
}

/** 有界等待可见状态；广播返回、固定睡眠或 flush 返回都不当作执行终态。 */
export async function waitFor(predicate: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, `等待可见结果超时：${label}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

export async function createHarness(config: Record<string, unknown> = {}, history?: { root: string; ids: readonly string[]; compression: 'none' | 'zstd' }, profile = false) {
  const home = await mkdtemp(join(tmpdir(), 'orkest-f035-journey-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let base = await coreFixture()
  let current: Awaited<ReturnType<typeof boot>>
  let nextCli = 0
  const opened: { executorId: string; resumeSessionId?: string }[] = []
  const cliByExecution = new Map<string, string>()
  const cliBySession = new Map<string, string>()
  const nativeCalls: unknown[] = []
  const sealedCalls: string[] = []
  const stops: string[] = []
  // F037 T101 / T102：交付窗口的挂起控制——下一次 open 在登记之后挂起，直到放行（只加控制，不改 Core）。
  let openHold: Promise<void> | undefined
  if (history !== undefined) {
    await cp(history.root, join(home, 'sessions'), { recursive: true })
    for (const id of history.ids) cliBySession.set(id, `cli-${id}`)
  }
  let seeded = false

  async function boot() {
    const domain = await bootRealDomain(join(home, 'owned'))
    const ctx = domain.ctx
    try {
      const sessionModule = await import(pathToFileURL(sessionRequire.resolve('@deepseek-ai/dsh-session')).href)
      const jsonlModule = await import(pathToFileURL(sessionRequire.resolve('@deepseek-ai/dsh-session-persistence-jsonl')).href)
      await ctx.plugin(sessionModule.SessionStore)
      await ctx.plugin(jsonlModule, { root: join(home, 'sessions'), compression: history?.compression ?? 'none' })
      // dsh 0.2.2 起 AgentRegistry `inject: ['sessionProjections']`（c3efd4bff8）：缺它时 orkestExecutors 起不来（F052 T020）。
      await ctx.plugin((await import(pathToFileURL(sessionRequire.resolve('@deepseek-ai/dsh-session-projection')).href)).SessionProjectionRegistry)
      await ctx.plugin(AgentRegistry)
      if (history !== undefined && !seeded) {
        const owned = Shared.createOwnedSessionStore(ctx.get('storageDomain') as never, 'local')
        await owned.open()
        for (const id of history.ids) await owned.upsert({ ...Shared.newOwnedSession(id, 'codex', 'local', Date.now(), `cli-${id}`, '/fixture/workspace'), state: 'released' })
        await owned.close()
        seeded = true
      }
      const sharedFork = await ctx.plugin(Shared)
      const executors = ctx.get('orkestExecutors') as ExecutorServiceHost & { releaseAll(): Promise<void> }
      const processes = new Map<string, ReturnType<typeof fakeSession>>()
      for (const executorId of ['codex', 'claude-code']) {
        const modelAdapter = fakeAdapter({ descriptor: descriptor({ id: executorId, capabilities: capabilityBits({ resume: true, stream_events: true, stop: true }) }) })
        const adapter: ExecutorAdapter = {
          ...modelAdapter,
          runtimeInfo: async () => ({ executorId, runtimeId: 'local', state: 'online', observedAt: Date.now(), availableModels: ['f035-model'], defaultModel: 'f035-model' }),
          open: async input => {
            opened.push({ executorId, ...(input.resumeSessionId === undefined ? {} : { resumeSessionId: input.resumeSessionId }) })
            const hold = openHold
            openHold = undefined
            if (hold !== undefined) await hold
            const cliId = input.resumeSessionId ?? `f035-cli-${++nextCli}`
            cliByExecution.set(input.executionId, cliId)
            const fake = fakeSession(executorId)
            // 假 CLI 的 stop 与进程分开：测试控制迟到的停止终态。
            const session = { ...fake, sessionRef: { executorId, sessionId: cliId }, stop: async () => { stops.push(cliId); await fake.stop() } }
            processes.set(cliId, session)
            return session
          },
          openSealed: async input => {
            sealedCalls.push(executorId)
            const session = fakeSession(executorId)
            queueMicrotask(() => {
              void input.onHostToolCall({ toolName: 'recommend', args: { action: 'done', reason: '验收推荐完成' }, via: 'callback' })
                .then(() => { session.emit({ kind: 'turn_completed', ...stamp }) })
            })
            return session
          },
        }
        executors.register(adapter)
        await executors.refresh(executorId)
      }
      for (const name of ['orkestCoreStorage', 'llm', 'agentDefaultModel']) ctx.provide(name)
      ctx.set('orkestCoreStorage', { store: base.store, operations: base.operations })
      ctx.set('llm', {
        listProviders: () => [{ id: 'deepseek' }], listModels: async () => [{ id: 'f035-native' }],
        stream: (input: unknown) => {
          nativeCalls.push(input)
          return (async function* () {
            yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'rec', name: 'recommend', arguments: JSON.stringify({ action: 'done', reason: '验收推荐完成' }) } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      })
      ctx.set('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek', model: 'f035-native' }) })
      const coreFork = profile
        ? await import('./config-profile.ts').then(m => m.mountConfigProfile(ctx, home))
        : await ctx.plugin(Core, { workspace: '/fixture/workspace', scratchRoot: join(home, 'scratch'), ...config })
      const tasks = ctx.get('orkestTasks') as OrkestTasksRemote
      await waitFor(async () => Array.isArray(await tasks.listTasks({})), 'Core 就绪')
      // startup claim 是异步的；夹具先等持久所有权就绪，避免立红后立即拆掉仍在写盘的宿主。
      const facility = ctx.get('storageDomain') as { get(name: string): { table(name: string): { get(id: string): { state: string } | undefined } } | undefined }
      await waitFor(() => [...cliBySession.keys()].every(id => {
        const state = facility.get('orkest_executor')?.table('owned_sessions').get(id)?.state
        return state === 'claimed' || state === 'registered'
      }), '宿主会话所有权就绪')
      return {
        ctx, domain, coreFork, sharedFork, processes, executors, tasks,
        projection: ctx.get('orkestProjection') as OrkestProjectionRemote,
        dispatch: ctx.get('orkestDispatch') as OrkestDispatchRemote,
        policy: ctx.get('orkestPolicy') as OrkestPolicyRemote,
        coordinator: ctx.get('orkestCoordinator') as OrkestCoordinatorRemote,
        persistence: ctx.get('sessionPersistence') as SessionPersistence,
      }
    } catch (error) { await domain.dispose(); throw error }
  }

  try { current = await boot() }
  catch (error) { await base.close(); await rm(home, { recursive: true, force: true }); restoreHome(); throw error }
  function restoreHome() { if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome }

  const h = {
    home, opened, nativeCalls, sealedCalls, stops,
    get ctx(): Context { return current.ctx },
    get services() { return current },
    get store() { return base.store },
    async room(goal = 'F035 旅程') { return accepted(await current.tasks.createTask({ goal, idempotencyKey: `create-${goal}` })) },
    async view(roomId: string) { return accepted(await current.projection.roomView({ roomId })) },
    async execution(roomId: string, dispatchId: string): Promise<ExecutionRef> {
      const exec = (await h.view(roomId)).executions.find(e => e.dispatch_id === dispatchId)
      assert.ok(exec, `派工 ${dispatchId} 应有执行记录`)
      return exec
    },
    async waitForDelivery(roomId: string, dispatchId: string, label = '交付成功'): Promise<void> {
      await waitFor(async () => {
        const view = await h.view(roomId)
        if (view.executions.some(e => e.dispatch_id === dispatchId)) return true
        const dispatch = view.dispatches.find(d => d.dispatch_id === dispatchId)
        if (dispatch?.state === 'failed' || dispatch?.state === 'cancelled') {
          const reason = dispatch.failure_detail === undefined ? '' : `：${dispatch.failure_detail}`
          assert.fail(`派工 ${dispatchId} 已结束（${dispatch.failure_code ?? dispatch.state}）${reason}`)
        }
        return false
      }, label)
    },
    async send(roomId: string, key: string, target: Mention = { comboRef: CODEX }): Promise<Dispatch> {
      const sent = accepted(await current.dispatch.send({ roomId, clientMessageId: key, body: key, mentions: [target], mode: 'discuss' }))
      assert.ok(sent.ok)
      const dispatch = sent.dispatches[0]!
      await h.waitForDelivery(roomId, dispatch.dispatch_id)
      return dispatch
    },
    async process(sessionId: string) {
      let cli = cliBySession.get(sessionId)
      if (cli === undefined) {
        const exec = base.store.list('executions').find(e => e.executor_session_id === sessionId && cliByExecution.has(e.execution_id))
        assert.ok(exec, 'Core 公开存储中的执行与假适配器受理对应')
        cli = cliByExecution.get(exec.execution_id)!
        cliBySession.set(sessionId, cli)
      }
      const session = current.processes.get(cli)
      assert.ok(session, `会话 ${sessionId} 已有假 CLI 进程`)
      return session
    },
    async emit(sessionId: string, event: ExecutorEvent) { (await h.process(sessionId)).emit(event) },
    async ended(roomId: string, dispatchId: string, state = 'completed') {
      await waitFor(async () => (await h.execution(roomId, dispatchId)).observed_state === state, `执行 ${state}`)
      await current.persistence.flush()
    },
    async read(sessionId: string) {
      const handle = await current.persistence.open(sessionId, 'read')
      try { return { header: handle.header, events: (await handle.read(0)).events } }
      finally { await handle.close() }
    },
    /**
     * F037：让下一次 open（锚点已落盘、ExecutionRef 未写）挂起；返回放行函数。旧实例关闭时不放行即模拟交付窗口内崩溃，
     * `opened` 先于挂起登记，可据此等到「确实卡在那一步」。
     */
    holdOpen(): () => void {
      let release!: () => void
      openHold = new Promise<void>(resolve => { release = resolve })
      return () => { release() }
    },
    /** `between`（F037）：旧宿主关闭之后、同目录重开之前执行（如写坏会话日志）。 */
    async restart(between?: () => Promise<void>) {
      await current.persistence.flush()
      await current.coreFork.dispose()
      await current.executors.releaseAll()
      await current.sharedFork.dispose()
      await current.domain.dispose()
      await between?.()
      base = await base.reopen()
      current = await boot()
    },
    async close() {
      try { await current.coreFork.dispose(); await current.executors.releaseAll(); await current.sharedFork.dispose(); await current.domain.dispose(); await base.close() }
      finally { await rm(home, { recursive: true, force: true }); restoreHome() }
    },
  }
  return h
}

export type Harness = Awaited<ReturnType<typeof createHarness>>
