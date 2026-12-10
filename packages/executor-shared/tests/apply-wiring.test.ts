/**
 * 经 `apply` 装配 executor-shared（真实 Cordis 上下文 + 真实存储域）的接线断言——单测各自的纯函数守不住「接上了没有」。
 *
 * - F033-CODE-036：启动 claim 在锁服务可用时就执行，**不等 appReady**（这里的 appReady 永不提交）；
 * - F033-CODE-028：执行器存储域（orkest_executor）持锁后才打开；锁被拒时不打开（被拒实例不碰数据根）；
 * - F033-CODE-029：卸载时只 claim、未接管的写句柄被释放（句柄关闭、记录置 released）；
 * - F033-CODE-037（BUG-20261006006）：不自带查锁的读写路径（注册表 start 落 owned_sessions）同样被存储闸拦住。
 *
 * 「claim 跑了没有」以存储域被打开为准：claim 的第一步是列出 owned_sessions，而存储域按需打开。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import * as ExecutorShared from '../src/index.ts'
import { createOwnedSessionStore, newOwnedSession } from '../src/owned-session.ts'
import { capabilityBits } from '@qiaozhi/orkest-contracts'

import type { CommandDefinitionLike } from '../src/command.ts'
import { descriptor, fakeAdapter } from './support/registry-harness.ts'
import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'

const UNIT = 'orkest_executor'

async function harness(lock: { acquire(): Promise<{ ok: true } | { ok: false; message: string }> } | undefined, options: { seed?: string; seedExecutor?: string; persistence?: unknown; sessions?: unknown; commands?: unknown } = {}) {
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  if (options.seed !== undefined) {
    const seeding = createOwnedSessionStore(domain.facility as never, 'local')
    await seeding.open()
    await seeding.upsert(newOwnedSession(options.seed, options.seedExecutor ?? 'codex', 'local', 100, `cli-${options.seed}`))
    await seeding.close()
  }
  const opens: string[] = []
  const facility = domain.facility as unknown as { open(spec: { name: string }): Promise<unknown> }
  const original = facility.open.bind(facility)
  facility.open = spec => { opens.push(spec.name); return original(spec) }
  const ctx = domain.ctx as unknown as { provide(name: string, value?: unknown): void; plugin(p: unknown, c?: unknown): Promise<unknown> }
  ctx.provide('agents', { register: () => () => {}, get: () => undefined, list: () => [] })
  ctx.provide('sessions', options.sessions ?? { get: () => undefined, list: () => [] })
  // appReady 永不提交：宿主还在 boot（Web 服务已在监听）。
  ctx.provide('appReady', { onReady: () => () => {} })
  if (lock !== undefined) ctx.provide('orkestInstanceLock', lock)
  if (options.persistence !== undefined) ctx.provide('sessionPersistence', options.persistence)
  if (options.commands !== undefined) ctx.provide('commands', options.commands)
  const fork = await ctx.plugin(ExecutorShared) as { dispose(): Promise<void> | void }
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 10)) }
  return { opens, settle, root: tmp.root, domain, fork, close: async () => { await domain.dispose(); await tmp.cleanup() } }
}

test('F033-CODE-036：锁服务在、appReady 未提交 → 启动 claim 已执行（执行器存储域已打开）', async () => {
  const h = await harness({ acquire: async () => ({ ok: true }) })
  try {
    await h.settle()
    assert.ok(h.opens.includes(UNIT), `就绪前已 claim：${JSON.stringify(h.opens)}`)
  } finally { await h.close() }
})

test('F033-CODE-028：锁被另一个实例持有 → 执行器存储域不打开（不 claim、不碰数据根）', async () => {
  const h = await harness({ acquire: async () => ({ ok: false, message: '另一个 Orkest 实例（pid 1）正在使用这份数据' }) })
  try {
    await h.settle()
    assert.equal(h.opens.includes(UNIT), false, `被拒：${JSON.stringify(h.opens)}`)
  } finally { await h.close() }
})

test('F033-CODE-037：锁被拒时，经执行器服务 start（落 owned_sessions、自身不查锁）同样不打开执行器存储域——存储闸在装配层生效', async () => {
  // start 要建 dsh 会话：给最小的 sessions.create（形状同 registry-harness），其余照装配夹具。
  const sessions = {
    get: () => undefined, list: () => [],
    create: (id: string) => ({ id, header: { id, version: 1, cwd: null }, snapshotEvents: () => [], append: () => undefined }),
  }
  const h = await harness({ acquire: async () => ({ ok: false, message: '另一个 Orkest 实例（pid 1）正在使用这份数据' }) }, { sessions })
  try {
    await h.settle()
    const executors = (h.domain.ctx as unknown as { get(name: string): ExecutorShared.ExecutorServiceHost }).get('orkestExecutors')
    executors.register(fakeAdapter())
    await assert.rejects(executors.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' }), /存储域未打开/)
    assert.equal(h.opens.includes(UNIT), false, `被拒实例不碰数据根：${JSON.stringify(h.opens)}`)
  } finally { await h.close() }
})

test('F033-CODE-029：卸载时释放只 claim、未接管的写句柄——句柄关闭、记录置 released', async () => {
  const closed: string[] = []
  const persistence = {
    open: async (id: string) => ({ header: { id, version: 1 }, inheritedEventCount: 0, read: async () => ({ events: [], eventState: 'detached' }), append: async () => {}, close: async () => { closed.push(id) } }),
  }
  const tmp = await tempRoot()
  try {
    const h = await harness({ acquire: async () => ({ ok: true }) }, { seed: 'ses_idle', persistence })
    await h.settle()
    // 只卸载 executor-shared（插件停用 / 重载）：宿主整体退出时 dsh 的存储域插件会并行关掉全部域，那是上游边界。
    await h.fork.dispose()
    assert.deepEqual(closed, ['ses_idle'], '写句柄已关闭')
    await h.domain.dispose()
    const again = await bootRealDomain(h.root)
    const store = createOwnedSessionStore(again.facility as never, 'local')
    await store.open()
    assert.equal((await store.get('ses_idle'))?.state, 'released', '记录置 released')
    await store.close()
    await again.dispose()
  } finally { await tmp.cleanup() }
})

test('BUG-20261007008：宿主整体关停（根上下文 dispose，存储域插件并行卸载）——只 claim 的会话照样释放、记录置 released', async () => {
  const closed: string[] = []
  // 写句柄关得慢一点：释放还没写记录时，storage-domain 的 closeAll() / storage-json 的 close() 已经并行开始。
  const persistence = {
    open: async (id: string) => ({ header: { id, version: 1 }, inheritedEventCount: 0, read: async () => ({ events: [], eventState: 'detached' }), append: async () => {}, close: async () => { await new Promise(r => setTimeout(r, 100)); closed.push(id) } }),
  }
  const logs: string[] = []
  const write = process.stdout.write.bind(process.stdout)
  ;(process.stdout as { write: unknown }).write = (chunk: unknown, ...rest: unknown[]) => { logs.push(String(chunk)); return (write as (...a: unknown[]) => boolean)(chunk, ...rest) }
  const tmp = await tempRoot()
  try {
    const h = await harness({ acquire: async () => ({ ok: true }) }, { seed: 'ses_idle', persistence })
    await h.settle()
    await h.domain.dispose()
    assert.deepEqual(closed, ['ses_idle'], '写句柄已关闭')
    assert.deepEqual(logs.filter(l => /is closed|not open/u.test(l)), [], '释放没有撞上已关闭的存储域')
    const again = await bootRealDomain(h.root)
    const store = createOwnedSessionStore(again.facility as never, 'local')
    await store.open()
    assert.equal((await store.get('ses_idle'))?.state, 'released', '记录置 released')
    await store.close()
    await again.dispose()
  } finally { (process.stdout as { write: unknown }).write = write; await tmp.cleanup() }
})

test('F018 T015：经装配的服务面跨实例接管——opts 的审批档经锁闸、接管编排、index 注入的 open 到达适配器', async () => {
  const persistence = {
    open: async (id: string) => ({ header: { id, version: 1 }, inheritedEventCount: 0, read: async () => ({ events: [], eventState: 'detached' }), append: async () => {}, close: async () => {} }),
  }
  const h = await harness({ acquire: async () => ({ ok: true }) }, { seed: 'ses_tier', persistence })
  try {
    await h.settle()
    const executors = (h.domain.ctx as unknown as { get(name: string): ExecutorShared.ExecutorServiceHost }).get('orkestExecutors')
    // 拉起即失败：只看入参到没到，不走后续挂载。
    const adapter = fakeAdapter({ openThrows: new Error('用例在拉起处停下') })
    executors.register(adapter)
    await assert.rejects(executors.takeover('ses_tier', { approvalTier: 'strict' }), /用例在拉起处停下/)
    assert.equal((adapter.opened[0] as { approvalTier?: string; resumeSessionId?: string }).approvalTier, 'strict')
    assert.equal((adapter.opened[0] as { resumeSessionId?: string }).resumeSessionId, 'cli-ses_tier')
  } finally {
    await h.fork.dispose()
    await h.close()
  }
})

test('F008-CODE-006：/orkest-takeover 命令同样过 resume 能力闸——resume 为 false 的会话返回 unsupported，不拉起进程', async () => {
  const persistence = {
    open: async (id: string) => ({ header: { id, version: 1 }, inheritedEventCount: 0, read: async () => ({ events: [], eventState: 'detached' }), append: async () => {}, close: async () => {} }),
  }
  const definitions: CommandDefinitionLike[] = []
  const commands = { register: (definition: CommandDefinitionLike) => { definitions.push(definition); return () => {} } }
  const h = await harness({ acquire: async () => ({ ok: true }) }, { seed: 'ses_cmd', seedExecutor: 'zcode', persistence, commands })
  try {
    await h.settle()
    const executors = (h.domain.ctx as unknown as { get(name: string): ExecutorShared.ExecutorServiceHost }).get('orkestExecutors')
    const adapter = fakeAdapter({ descriptor: descriptor({ id: 'zcode', ownerPackage: '@qiaozhi/orkest-executor-zcode', protocolFamily: 'zcode_app_server', capabilities: capabilityBits({ stream_events: true }) }) })
    executors.register(adapter)
    const command = definitions.find(d => d.name === 'orkest-takeover')
    assert.ok(command !== undefined, '装配时注册了接管命令')
    const result = await command.handler({ rawInput: 'ses_cmd' } as never) as { kind: string; text: string }
    assert.equal(result.kind, 'error')
    assert.match(result.text, /接管 ses_cmd 失败：.*接管续接/u)
    assert.equal(adapter.opened.length, 0, '能力闸先于拉起：不为续不了的会话拉起进程')
  } finally {
    await h.fork.dispose()
    await h.close()
  }
})
