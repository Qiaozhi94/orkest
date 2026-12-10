/**
 * F015 T101–T104：独立验收支架（SDT 轨B）。从 spec / design 派生，不读实现细节。
 *
 * 沿用 F035 支架的做法：真实 storage-domain、dsh sessions + JSONL、AgentRegistry、executor-shared（含接管事务），Core 经
 * `@qiaozhi/orkest-core-service` 的**构建产物**（`npm run build:core-service`）以插件入口 `apply` 装配——即生产装配。
 * 替身只有 CLI 适配器（不拉进程）。F015 额外接入：
 * - `subprocess`：真实 `@deepseek-ai/dsh-subprocess-local`（Core 的快照后端经 `ctx.subprocess` 跑真实 git，静默失效 #1）；
 * - `attachments`：真实 dsh `attachment-local`（见 {@link loadAttachmentStore}）；
 * - Cordis `loader`：`orkestCapabilities` / `orkestOutputs` 按 loader 条目判定插件身份，Artifact 插件以条目
 *   `@qiaozhi/orkest-artifact` 装载（{@link ./artifact-api.ts}）；
 * - 宿主工具：替身适配器在 `open` 时收下 executor-shared 给的 `onHostToolCall`，成员「调用 handoff」走它——即 Core 在执行器
 *   服务上的真实登记、按会话盖章当前轮次的 executionId（与 F005 旅程同一路径，不绕过受理）。
 *
 * 隔离：每个旅程一个临时 `DSH_HOME`（快照对象库、attachments 都落在它下面），工作区是临时目录里的夹具 Git 仓库；
 * 不起 Web 服务、不碰 18200 端口与日用 `~/.dsh`。重启 = 丢弃宿主 Context，在同目录上重开。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { capabilityBits, freezeCombo } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, HostToolVerdict } from '@qiaozhi/orkest-contracts'
import * as Core from '@qiaozhi/orkest-core-service'
import * as Shared from '@qiaozhi/orkest-executor-shared'
import type { ExecutorAdapter, ExecutorServiceHost } from '@qiaozhi/orkest-executor-shared'
import type { Rejection } from '@qiaozhi/orkest-core-service/logic'
import type { Dispatch, ExecutionRef } from '@qiaozhi/orkest-core-domain'
import type { OrkestDispatchRemote, OrkestProjectionRemote, OrkestProjectsRemote, OrkestTasksRemote } from '../../../packages/core-service/src/remote.ts'
import { coreFixture } from '../../../packages/core-service/tests/support/core.ts'
import { bootRealDomain } from '../../../packages/core-storage/tests/support/real-domain.ts'
import { descriptor, fakeAdapter, fakeSession } from '../../../packages/executor-shared/tests/support/registry-harness.ts'

import { assertDshSrc, dshSrcOf } from '../../../tools/dsh-pin.mjs'
import { ARTIFACT_PACKAGE, loadArtifactModule, resolveInCheckout } from './artifact-api.ts'

export const REPO = join(import.meta.dirname, '../../..')
const sessionRequire = createRequire(join(REPO, 'packages/executor-shared/package.json'))
const coreRequire = createRequire(join(REPO, 'packages/core-service/package.json'))
export const CODEX = freezeCombo({ executorId: 'codex', model: 'f015-model' }, { adapter: 'Codex' }).comboRef
export const CLAUDE = freezeCombo({ executorId: 'claude-code', model: 'f015-model' }, { adapter: 'Claude Code' }).comboRef
export const stamp = { at: 1_790_000_000_000, elapsedMs: 0 }

export function accepted<T>(value: T | Rejection): T {
  assert.ok(!(typeof value === 'object' && value !== null && 'ok' in value && value.ok === false), JSON.stringify(value))
  return value as T
}

/** 有界等待可见状态（不以固定睡眠代替）。 */
export async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, `等待可见结果超时：${label}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

// ------------------------------------------------------------------ 夹具 Git 仓库（测试自己造仓库，用 spawnSync；被测代码的 git 经 ctx.subprocess）

/** 夹具用 git：固定身份、不读用户全局 / 系统配置，失败即抛。 */
export function git(cwd: string, args: readonly string[]): string {
  const r = spawnSync('git', args, {
    cwd, encoding: 'utf8',
    env: {
      ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
    },
  })
  if (r.status !== 0) throw new Error(`fixture git ${args.join(' ')} failed (${r.status}): ${r.stderr}`)
  return r.stdout
}

export function put(root: string, rel: string, content: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), content)
}

export function makeRepo(parent: string, files: Record<string, string>): string {
  const root = join(parent, 'workspace-repo')
  mkdirSync(root, { recursive: true })
  git(root, ['init', '-q', '-b', 'main'])
  for (const [rel, content] of Object.entries(files)) put(root, rel, content)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'init'])
  return root
}

/**
 * 目录下全部条目的「相对路径 → 内容 sha256」（符号链接记目标；目录记 `dir`）；**不看 mtime**——git 经 alternates 刷新仓库对象的
 * mtime 不算改动（design §7 / DQ-002）。`skip` 里的顶层名不进指纹（工作树指纹跳过 `.git`）。
 */
export function fingerprint(dir: string, skip: readonly string[] = [], out = new Map<string, string>(), rel = ''): Map<string, string> {
  for (const d of readdirSync(join(dir, rel), { withFileTypes: true })) {
    if (rel === '' && skip.includes(d.name)) continue
    const r = rel === '' ? d.name : `${rel}/${d.name}`
    const abs = join(dir, r)
    if (d.isSymbolicLink()) out.set(r, `link:${readlinkSync(abs)}`)
    else if (d.isDirectory()) { out.set(`${r}/`, 'dir'); fingerprint(dir, [], out, r) }
    else out.set(r, createHash('sha256').update(readFileSync(abs)).digest('hex'))
  }
  return out
}

export const sha256Hex = (content: string | Uint8Array): string => createHash('sha256').update(content).digest('hex')

// ------------------------------------------------------------------ dsh attachments（真实 attachment-local）

/**
 * 真实的 dsh `attachment-local`（DQ-003：dsh-base 的 `attachment-local` 行装载的同一份）。本仓库目前不把它列为依赖，
 * 先按包名解析（限本检出：实现轨若加了依赖即用它），否则装钉住版本 dsh 检出里**已构建**的 `lib/index.js`（只加载模块，不启动该检出、
 * 不读日用 home）；检出路径只经 `tools/dsh-pin.mjs` 解析（`DSH_SRC` 可覆盖），加载前断言检出的版本（F052 FR-003）。两者都没有时返回 undefined（Core 照常运行，capture 记 store_unavailable）。
 */
export async function loadAttachmentStore(): Promise<unknown> {
  const byName = resolveInCheckout('@deepseek-ai/dsh-attachment-local')
  if (byName !== undefined) return (await import(pathToFileURL(byName).href) as { default: unknown }).default
  const lib = attachmentLocalLib()
  if (!existsSync(lib)) return undefined
  assertDshSrc(dshSrcOf())
  return (await import(pathToFileURL(lib).href) as { default: unknown }).default
}

const attachmentLocalLib = (): string =>
  join(dshSrcOf(), 'packages/attachment/attachment-local/lib/index.js')

/**
 * 远端 CI（干净 runner，`CI=true`）没有钉住版本的 dsh 检出，本仓也不把 dsh 列为依赖：依赖真实 `attachment-local`
 * 的旅程在那里跳过并写明原因（与冒烟 / 浏览器 E2E 同一分工，见 `.github/workflows/ci.yml` 头部）。
 * 本地缺检出**不跳过**——照原样失败，不让门禁静默变成空跑。
 */
export function skipWithoutDshOnCi(): string | false {
  if (process.env.CI !== 'true') return false
  if (resolveInCheckout('@deepseek-ai/dsh-attachment-local') !== undefined || existsSync(attachmentLocalLib())) return false
  return '远端 CI 无钉住版本的 dsh 检出（DSH_SRC）：真实 attachment-local 旅程只在本地 ci:local 跑'
}

// ------------------------------------------------------------------ 支架

export interface HarnessOptions {
  /** 夹具仓库的首次提交内容。 */
  readonly files: Record<string, string>
  /** 启动时是否以 loader 条目装载 Artifact 插件（缺包 → 启动即红）。 */
  readonly artifact?: boolean
}

interface LoaderLike {
  create(options: { name: string; config?: unknown }): Promise<string>
  remove(id: string): void
  import(name: string, getOuterStack?: unknown): Promise<unknown>
}

interface SessionPersistence { flush(): Promise<void> }

export async function createHarness(options: HarnessOptions) {
  const home = await mkdtemp(join(tmpdir(), 'orkest-f015-journey-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const repo = makeRepo(home, options.files)
  let base = await coreFixture()
  const AttachmentStore = await loadAttachmentStore()
  let artifactWanted = options.artifact === true
  let nextCli = 0
  const cliByExecution = new Map<string, string>()
  // F012 旅程：进程实际拉起的目录；卡在 open 里模拟交付窗口（已写 handing_off、还没 submitted）。
  const openWorkspaces = new Map<string, string>()
  const openedWorkspaces: string[] = []
  let openGate: Promise<void> | undefined
  let openEntered = 0
  const hostCallerByCli = new Map<string, (call: { toolName: string; args: unknown; via: 'callback' | 'observed' }) => Promise<HostToolVerdict>>()
  const declaredEvents: unknown[] = []
  const Loader = (await import(pathToFileURL(coreRequire.resolve('@deepseek-ai/cordis-plugin-loader')).href) as { default: unknown }).default

  async function boot() {
    const domain = await bootRealDomain(join(home, 'owned'))
    const ctx = domain.ctx
    try {
      const sessionModule = await import(pathToFileURL(sessionRequire.resolve('@deepseek-ai/dsh-session')).href)
      const jsonlModule = await import(pathToFileURL(sessionRequire.resolve('@deepseek-ai/dsh-session-persistence-jsonl')).href)
      await ctx.plugin(sessionModule.SessionStore)
      await ctx.plugin(jsonlModule, { root: join(home, 'sessions'), compression: 'none' })
      // dsh 0.2.2 起 AgentRegistry `inject: ['sessionProjections']`（c3efd4bff8）：缺它时 orkestExecutors 起不来（F052 T020）。
      await ctx.plugin((await import(pathToFileURL(sessionRequire.resolve('@deepseek-ai/dsh-session-projection')).href)).SessionProjectionRegistry)
      await ctx.plugin(AgentRegistry)
      const mount = ctx as unknown as { plugin(plugin: unknown, config?: unknown): Promise<unknown> }
      await mount.plugin(Loader)
      await mount.plugin(LocalSubprocessRuntime)
      if (AttachmentStore !== undefined) await mount.plugin(AttachmentStore, {})
      const sharedFork = await ctx.plugin(Shared)
      const executors = ctx.get('orkestExecutors') as ExecutorServiceHost & { releaseAll(): Promise<void> }
      const processes = new Map<string, ReturnType<typeof fakeSession>>()
      for (const executorId of ['codex', 'claude-code']) {
        const modelAdapter = fakeAdapter({ descriptor: descriptor({ id: executorId, capabilities: capabilityBits({ resume: true, stream_events: true, stop: true }) }) })
        const adapter: ExecutorAdapter = {
          ...modelAdapter,
          runtimeInfo: async () => ({ executorId, runtimeId: 'local', state: 'online', observedAt: Date.now(), availableModels: ['f015-model'], defaultModel: 'f015-model' }),
          open: async input => {
            const cliId = input.resumeSessionId ?? `f015-cli-${++nextCli}`
            cliByExecution.set(input.executionId, cliId)
            openWorkspaces.set(input.executionId, input.workspace)
            openedWorkspaces.push(input.workspace)
            if (input.onHostToolCall !== undefined) hostCallerByCli.set(cliId, input.onHostToolCall)
            openEntered++
            if (openGate !== undefined) await openGate
            const session = { ...fakeSession(executorId), sessionRef: { executorId, sessionId: cliId } }
            processes.set(cliId, session)
            return session
          },
        }
        executors.register(adapter)
        await executors.refresh(executorId)
      }
      for (const name of ['orkestCoreStorage', 'llm', 'agentDefaultModel']) ctx.provide(name)
      ctx.set('orkestCoreStorage', { store: base.store, operations: base.operations })
      ctx.set('llm', { listProviders: () => [], listModels: async () => [], stream: () => (async function* () { /* 旅程不调原生协调 */ })() })
      ctx.set('agentDefaultModel', { currentSelection: () => undefined })
      ;(ctx as unknown as { on(name: string, fn: (payload: unknown) => void): void }).on('orkest/outputs-declared', payload => { declaredEvents.push(payload) })
      const coreFork = await ctx.plugin(Core, { workspace: repo, scratchRoot: join(home, 'scratch') })
      const tasks = ctx.get('orkestTasks') as OrkestTasksRemote
      await waitFor(async () => Array.isArray(await tasks.listTasks({})), 'Core 就绪')
      const loader = (ctx as unknown as { loader: LoaderLike }).loader
      let artifactEntry: string | undefined
      const mountArtifact = async (): Promise<void> => {
        const mod = await loadArtifactModule()
        const original = loader.import.bind(loader)
        loader.import = async (name, stack) => (name === ARTIFACT_PACKAGE ? mod : original(name, stack))
        artifactEntry = await loader.create({ name: ARTIFACT_PACKAGE })
        await waitFor(() => ctx.get('orkestArtifacts' as never) !== undefined, 'Artifact 插件的 orkestArtifacts 服务就绪')
      }
      if (artifactWanted) await mountArtifact()
      return {
        ctx, domain, coreFork, sharedFork, processes, executors, tasks, loader,
        projection: ctx.get('orkestProjection') as OrkestProjectionRemote,
        dispatch: ctx.get('orkestDispatch') as OrkestDispatchRemote,
        persistence: ctx.get('sessionPersistence') as SessionPersistence,
        mountArtifact,
        unmountArtifact: () => { if (artifactEntry !== undefined) loader.remove(artifactEntry); artifactEntry = undefined },
      }
    } catch (error) { await domain.dispose(); throw error }
  }

  function restoreHome() { if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome }
  let current: Awaited<ReturnType<typeof boot>>
  try { current = await boot() }
  catch (error) { await base.close(); await rm(home, { recursive: true, force: true }); restoreHome(); throw error }

  const h = {
    home, repo, declaredEvents,
    get ctx(): Context { return current.ctx },
    get services() { return current },
    /** 宿主里的一个 Cordis 服务（按名现取，不在时为 undefined）。 */
    service<T>(name: string): T | undefined { return (current.ctx as unknown as { get(n: string): unknown }).get(name) as T | undefined },
    get store() { return base.store },
    /** 工作区快照对象库（design §3：`<DSH_HOME>/orkest/workspace-snapshots`）。 */
    snapshotRoot: join(home, 'orkest', 'workspace-snapshots'),
    /**
     * 建任务。F043 起无项目任务在草稿目录里干活；这里测的是用户仓库的快照安全网，缺省把任务挂到主目录为 {@link repo} 的项目上
     * （项目按幂等键只建一次）。`{ project: false }` = 无项目任务。
     */
    async task(goal: string, opts: { readonly project?: false } = {}) {
      let projectId: string | undefined
      if (opts.project !== false) {
        const projects = h.service<OrkestProjectsRemote>('orkestProjects')
        assert.ok(projects, 'orkestProjects 服务就绪')
        projectId = accepted(await projects.createProject({ title: 'F015 仓库', path: repo, idempotencyKey: 'f015-repo-project' })).project_id
      }
      return accepted(await current.tasks.createTask({ goal, idempotencyKey: `create-${goal}`, ...(projectId === undefined ? {} : { projectId }) }))
    },
    async view(roomId: string) { return accepted(await current.projection.roomView({ roomId })) },
    async execution(roomId: string, dispatchId: string): Promise<ExecutionRef> {
      const exec = (await h.view(roomId)).executions.find(e => e.dispatch_id === dispatchId)
      assert.ok(exec, `派工 ${dispatchId} 应有执行记录`)
      return exec
    },
    /** 发一条派工并等它交给执行器（ExecutionRef 出现 = 前快照已完成或已判定，design §5 交付路径）。 */
    async send(roomId: string, key: string, mode: 'implement' | 'discuss' = 'implement', target = CODEX): Promise<{ dispatch: Dispatch; exec: ExecutionRef }> {
      const sent = accepted(await current.dispatch.send({ roomId, clientMessageId: key, body: key, mentions: [{ comboRef: target }], mode }))
      assert.ok(sent.ok)
      const dispatch = sent.dispatches[0]!
      await waitFor(async () => (await h.view(roomId)).executions.some(e => e.dispatch_id === dispatch.dispatch_id), `派工 ${key} 交付`)
      return { dispatch, exec: await h.execution(roomId, dispatch.dispatch_id) }
    },
    /** F012：至今每次拉起进程用的目录（接管时 open 不带本次执行的 id，只能按次序看）。 */
    openedWorkspaces: (): readonly string[] => openedWorkspaces,
    /** F012：这次执行的进程是在哪个目录拉起的（没拉起即 undefined）。 */
    openWorkspaceOf(executionId: string): string | undefined { return openWorkspaces.get(executionId) },
    /** F012：之后的 open 卡住，直到调用返回的函数；返回值同时给出已进入 open 的次数读取器。 */
    holdOpen(): { readonly release: () => void; readonly entered: () => number } {
      let release = (): void => { /* 下面赋值 */ }
      openGate = new Promise<void>(resolve => { release = () => { openGate = undefined; resolve() } })
      return { release, entered: () => openEntered }
    },
    /** F012：交付窗口内（还没有 ExecutionRef）调用宿主工具 `handoff`。 */
    async handoffInWindow(executionId: string, args: Record<string, unknown>): Promise<HostToolVerdict> {
      const cli = cliByExecution.get(executionId)
      assert.ok(cli, `执行 ${executionId} 已进入 open`)
      const caller = hostCallerByCli.get(cli)
      assert.ok(caller, 'open 入参带 onHostToolCall')
      return caller({ toolName: 'handoff', args, via: 'callback' })
    },
    process(exec: ExecutionRef) {
      const cli = cliByExecution.get(exec.execution_id) ?? [...cliByExecution.entries()].find(([id]) => base.store.get('executions', id)?.executor_session_id === exec.executor_session_id)?.[1]
      assert.ok(cli, `执行 ${exec.execution_id} 有替身 CLI`)
      const session = current.processes.get(cli)
      assert.ok(session, `CLI ${cli} 在当前宿主里有替身进程`)
      return { cli, session }
    },
    async emit(exec: ExecutionRef, event: ExecutorEvent) { h.process(exec).session.emit(event) },
    /** 成员在本轮里调用宿主工具 `handoff`（经 executor-shared 的路由盖章，再进 Core 受理）。 */
    async handoff(exec: ExecutionRef, args: Record<string, unknown>): Promise<HostToolVerdict> {
      const caller = hostCallerByCli.get(h.process(exec).cli)
      assert.ok(caller, 'Core 已在执行器服务上登记宿主工具（open 入参带 onHostToolCall）')
      return caller({ toolName: 'handoff', args, via: 'callback' })
    },
    /** 成员答一句并结束本轮，等执行落 completed。 */
    async finishTurn(roomId: string, exec: ExecutionRef, text = '做完了。') {
      await h.emit(exec, { kind: 'text', delta: text, ...stamp })
      await h.emit(exec, { kind: 'turn_completed', ...stamp })
      await waitFor(async () => (await h.execution(roomId, exec.dispatch_id)).observed_state === 'completed', '执行 completed')
    },
    snapshotRow(executionId: string) { return base.store.get('workspace_snapshots', executionId) },
    /** 等快照行到某个状态且交付件结算完（有声明时）。 */
    async settled(executionId: string, state: string, declared = false) {
      await waitFor(() => {
        const row = h.snapshotRow(executionId)
        return row?.state === state && (!declared || row.declared_settled_at !== undefined)
      }, `快照行 ${executionId} → ${state}${declared ? ' + 交付件已结算' : ''}`)
      return h.snapshotRow(executionId)!
    },
    async flush() { await current.persistence.flush() },
    /** 下一次（及之后的）启动是否装 Artifact 插件。 */
    setArtifact(enabled: boolean) { artifactWanted = enabled },
    /**
     * 重启。`crashCoreFirst`：先停 Core（不再处理执行器事件），再执行 `between`（如让成员在日志里结束本轮），之后才停其余宿主——
     * 模拟「轮次已在日志里结束、Core 没来得及处理」的崩溃。
     */
    async restart(opts: { crashCoreFirst?: () => Promise<void> } = {}) {
      if (opts.crashCoreFirst !== undefined) {
        await current.coreFork.dispose()
        await opts.crashCoreFirst()
        await current.persistence.flush()
      } else {
        await current.persistence.flush()
        await current.coreFork.dispose()
      }
      await current.executors.releaseAll()
      await current.sharedFork.dispose()
      await current.domain.dispose()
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
