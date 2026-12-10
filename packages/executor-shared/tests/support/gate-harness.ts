/**
 * F036 门控的装配夹具：真实 Cordis 上下文 + 真实存储域 + 真实 jsonl 会话持久化（写锁是内核 flock，同进程第二次以写打开同样冲突）。
 *
 * 「Web 服务」用一个最小插件代替：它一启动就像 dsh 自带恢复那样以写方式打开成员会话（`agents.resume` → write open），
 * 并一直持有写句柄。是否 inject `orkestStartupGate` 即补丁给 `webserver` 行做的事。
 * 门控与主行经同一模块实例共享结算信号：每次 {@link bootGate} 先重置。
 */
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import { SessionStore } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'

import * as ExecutorShared from '../../src/index.ts'
import { createOwnedSessionStore, newOwnedSession } from '../../src/owned-session.ts'
import OrkestStartupGate, { CORE_STORAGE_PACKAGE, EXECUTOR_SHARED_PACKAGE, type GateEntryLike } from '../../src/startup-gate.ts'
import { resetStartupGateStateForTest } from '../../src/startup-gate-state.ts'
import { bootRealDomain, type RealDomain } from '../../../core-storage/tests/support/real-domain.ts'

export interface Handle { append(events: readonly unknown[]): Promise<void>; close(): Promise<void> }
export interface Persistence { create(header: unknown): Promise<Handle>; open(id: string, access: 'read' | 'write'): Promise<Handle>; flush(): Promise<void> }

type Ctx = {
  provide(name: string, value?: unknown): void
  plugin(p: unknown, c?: unknown): Promise<unknown> & { dispose(): Promise<void> }
  get(name: string): unknown
}

/** 种「上次运行留下」的成员会话：owned_sessions 记录 + 盘上的会话文件（无人持写锁）。 */
export async function seedSessions(root: string, ids: readonly string[]): Promise<void> {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions') })
    const sessions = ctx.get('sessions') as unknown as { create(id: string, o: unknown): { header: unknown; snapshotEvents(offset: number): readonly unknown[] } }
    const persistence = ctx.get('sessionPersistence') as unknown as Persistence
    for (const id of ids) {
      const session = sessions.create(id, { meta: { cwd: '/workspace' } })
      const handle = await persistence.create(session.header)
      const events = session.snapshotEvents(0)
      if (events.length > 0) await handle.append(events)
      await persistence.flush()
      await handle.close()
    }
  } finally {
    await ctx.fiber.dispose()
  }
  const domain = await bootRealDomain(root)
  const store = createOwnedSessionStore(domain.facility as never, 'local')
  await store.open()
  for (const id of ids) await store.upsert({ ...newOwnedSession(id, 'codex', 'local', 100, `cli-${id}`), state: 'released' })
  await store.close()
  await domain.dispose()
}

/** 另起一个「旧实例」进程上下文持有某会话的写锁（重叠重启）；`release()` 放锁。 */
export async function holdElsewhere(root: string, id: string): Promise<{ release(): Promise<void> }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions') })
  const handle = await (ctx.get('sessionPersistence') as unknown as Persistence).open(id, 'write')
  return { release: async () => { await handle.close(); await ctx.fiber.dispose() } }
}

export interface GateBoot {
  readonly domain: RealDomain
  readonly ctx: Ctx
  /** 截下的 stdout（主行与门控的日志都写 stdout）。 */
  log(): string
  /** 「Web 服务」启动次数与它那次写打开的结论（启动前为 undefined）。 */
  readonly web: { starts: number; outcome?: Promise<string> }
  /** 执行器共享层这一行（可单独卸载 / 重载）。 */
  executor: { dispose(): Promise<void> }
  /** 等某行日志出现（上限 ms）。 */
  until(pattern: RegExp, ms?: number): Promise<void>
  close(): Promise<void>
}

export interface GateBootOptions {
  readonly webInjectsGate?: boolean
  /** loader 配置树；缺省两行都启用。`null` = 不提供 loader。 */
  readonly entries?: readonly GateEntryLike[] | null
  readonly lock?: { acquire(): Promise<{ ok: true } | { ok: false; message: string }> } | null
  /** 额外的宿主服务（如会抛错的 commands）。 */
  readonly services?: Record<string, unknown>
  readonly sessionId?: string
  /** 是否装执行器共享层这一行（缺省装）。 */
  readonly executorRow?: boolean
}

/** 起一个宿主进程：门控行 + 执行器共享层 + 「Web 服务」并发装载（loader 不按行序等待）。 */
export async function bootGate(root: string, options: GateBootOptions = {}): Promise<GateBoot> {
  resetStartupGateStateForTest()
  let log = ''
  const write = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: never[]) => { log += String(chunk); return write(chunk, ...rest) }) as typeof process.stdout.write
  const domain = await bootRealDomain(root)
  const ctx = domain.ctx as unknown as Ctx
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions') })
  ctx.provide('agents', { register: () => () => {}, get: () => undefined, list: () => [] })
  // appReady 永不提交：宿主还在 boot。
  ctx.provide('appReady', { onReady: () => () => {} })
  if (options.entries !== null) {
    const entries = options.entries ?? [
      { options: { name: EXECUTOR_SHARED_PACKAGE }, disabled: false },
      { options: { name: CORE_STORAGE_PACKAGE }, disabled: false },
    ]
    ctx.provide('loader', { entries: () => entries })
  }
  if (options.lock !== null) ctx.provide('orkestInstanceLock', options.lock ?? { acquire: async () => ({ ok: true }) })
  for (const [name, value] of Object.entries(options.services ?? {})) ctx.provide(name, value)

  const sessionId = options.sessionId
  const web: GateBoot['web'] = { starts: 0 }
  let held: Handle | undefined
  const webserver = {
    name: 'fake-webserver',
    ...(options.webInjectsGate === false ? {} : { inject: ['orkestStartupGate'] }),
    apply: (inner: { get(name: string): unknown }) => {
      web.starts += 1
      if (sessionId === undefined) { web.outcome = Promise.resolve('no-session'); return }
      // 页面重连后的第一个会话查询：dsh 自带恢复以写方式打开冷会话，恢复出的 agent 一直持有写句柄。
      const persistence = inner.get('sessionPersistence') as Persistence
      web.outcome = persistence.open(sessionId, 'write').then(
        handle => { held = handle; return 'acquired' },
        (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`,
      )
    },
  }
  // loader 并发装载各行：门控的 init 要等启动 claim 结算，不能先 await 它。
  void ctx.plugin(OrkestStartupGate)
  let executor: { dispose(): Promise<void> } = { dispose: async () => {} }
  if (options.executorRow !== false) {
    const fork = ctx.plugin(ExecutorShared)
    Promise.resolve(fork).catch(() => {})
    executor = fork
  }
  void ctx.plugin(webserver)
  const until = async (pattern: RegExp, ms = 3000): Promise<void> => {
    const end = Date.now() + ms
    while (!pattern.test(log)) {
      if (Date.now() > end) throw new Error(`${ms}ms 内没等到 ${String(pattern)}：\n${log}`)
      await new Promise(r => setTimeout(r, 10))
    }
  }
  return {
    domain, ctx, web, until,
    log: () => log,
    executor,
    close: async () => {
      try {
        await held?.close()
        await domain.dispose()
      } finally {
        process.stdout.write = write
      }
    },
  }
}
