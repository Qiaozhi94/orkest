/**
 * F033 T032（`FR-010`、`AC-010`）— 宿主就绪后才启动 Core；就绪前全部 Remote 统一返回 `not_ready`。
 *
 * 真实 Cordis Context + 真实 storage-domain（临时目录）+ F002 替身；core-service 装的是**构建产物** `lib/index.js`
 * （Remote 门面含 TC39 装饰器）。`appReady` 由测试提供并手动 commit，模拟 dsh 启动器：
 * - 就绪前：七个 Remote（含 F018 的 orkestPolicy、F012 的 orkestProjects） 的**每个方法**都返回 `not_ready`（stream 打开即抛 `[not_ready]`），零探测、零存储写入、零接管；
 * - 就绪前 dispose（宿主启动失败，如端口冲突）：此后 commit 也不启动，零探测、零写入；
 * - 就绪后启动抛错：打印 `core-service start failed`，接口返回带原因的 `start_failed`，无未处理的 rejection；
 * - 实例锁被另一个实例持有：返回带 pid 与锁文件路径的 `instance_locked`，零探测、零写入；
 * - 重叠重启（F033-CODE-046，BUG-20261006006）：首次被拒 → 等锁期间接口返回 `instance_locked`；拿到锁后就绪、接口放行；
 * - 正常就绪：打印 `core-service ready`，接口放行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

import * as CoreStorage from '@qiaozhi/orkest-core-storage'

import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import { FakeExecutors } from './support/fake-executors.ts'

const LIB = new URL('../lib/index.js', import.meta.url)

type Fn = (input: unknown, extra?: unknown) => unknown
type Svc = Record<string, Fn>

const REMOTES = {
  orkestTasks: 'OrkestTasksRemote', orkestRooms: 'OrkestRoomsRemote', orkestDispatch: 'OrkestDispatchRemote',
  orkestProjection: 'OrkestProjectionRemote', orkestCoordinator: 'OrkestCoordinatorRemote', orkestPolicy: 'OrkestPolicyRemote', orkestProjects: 'OrkestProjectsRemote',
} as const

async function waitFor<T>(get: () => T | undefined, ms = 3000): Promise<T> {
  for (let i = 0; i < ms / 10; i++) { const v = get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error('never became available')
}

function fakeAppReady() {
  const listeners = new Set<() => void>()
  let ready = false
  return {
    service: { onReady(l: () => void) { if (ready) { l(); return () => {} } listeners.add(l); return () => { listeners.delete(l) } } },
    commit() { ready = true; for (const l of listeners) l(); listeners.clear() },
    get listening() { return listeners.size },
  }
}

/** 拦 stdout 里的 `[orkest]` 行（core-service 的就绪 / 失败日志写 stdout）。 */
function captureStdout() {
  const lines: string[] = []
  const original = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (typeof chunk === 'string' && chunk.startsWith('[orkest]')) { lines.push(chunk.trim()); return true }
    return (original as (c: unknown, ...r: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stdout.write
  return { lines, restore: () => { process.stdout.write = original } }
}

interface BootOptions {
  readonly appReady?: ReturnType<typeof fakeAppReady>
  readonly lock?: { acquire(): Promise<{ ok: true } | { ok: false; message: string }>; acquireWithin?(options: { signal: AbortSignal }): Promise<{ ok: true } | { ok: false; message: string }> }
  readonly prepare?: (executors: FakeExecutors) => void
}

async function boot(options: BootOptions = {}) {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  const executors = new FakeExecutors()
  options.prepare?.(executors)
  const probes = { list: 0, local: 0 }
  const list = executors.list.bind(executors)
  const local = executors.local.bind(executors)
  executors.list = async () => { probes.list++; return list() }
  executors.local = async () => { probes.local++; return local() }
  for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
  domain.ctx.set('orkestExecutors', executors)
  domain.ctx.set('orkestRuntimes', executors)
  domain.ctx.set('sessionPersistence', { async open() { return { async read() { return { events: [] } }, async close() {} } } })
  if (options.appReady !== undefined) { domain.ctx.provide('appReady'); domain.ctx.set('appReady', options.appReady.service) }
  if (options.lock !== undefined) { domain.ctx.provide('orkestInstanceLock'); domain.ctx.set('orkestInstanceLock', options.lock) }
  await domain.ctx.plugin(CoreStorage)
  const storage = await waitFor(() => domain.ctx.get('orkestCoreStorage') as unknown as { store: { put: Fn } } | undefined)
  const writes: string[] = []
  const put = storage.store.put.bind(storage.store)
  storage.store.put = ((table: string, record: unknown) => { writes.push(table); return put(table, record) }) as unknown as Fn
  const lib = await import(LIB.href) as Record<string, unknown>
  await domain.ctx.plugin(lib as never, { workspace: '/repo' } as never)
  const services = {} as Record<keyof typeof REMOTES, Svc>
  for (const key of Object.keys(REMOTES) as (keyof typeof REMOTES)[]) services[key] = await waitFor(() => domain.ctx.get(key) as Svc | undefined)
  return { lib, services, executors, probes, writes, dispose: () => domain.dispose(), cleanup: () => tmp.cleanup() }
}

/** 每个 Remote 的全部方法名（从构建产物的类原型上取：新增方法自动纳入）。 */
function methodsOf(lib: Record<string, unknown>, className: string): string[] {
  const proto = (lib[className] as { prototype: Record<string, unknown> }).prototype
  return Object.getOwnPropertyNames(proto).filter(n => n !== 'constructor' && typeof proto[n] === 'function')
}

/** 调一个方法：unary 返回结果；stream 取第一条（拒绝即抛）。 */
async function invoke(svc: Svc, method: string): Promise<{ kind: 'value'; value: unknown } | { kind: 'thrown'; error: unknown }> {
  try {
    const out = svc[method]!.call(svc, { roomId: 'rom_x', taskId: 'tsk_x', dispatchId: 'dsp_x', executionId: 'exe_x', goal: 'g', idempotencyKey: 'k', comboRef: 'x', tier: 'standard', reason: 'user_asked', clientMessageId: 'm', body: 'b', mentions: [] }) as unknown
    if (out !== null && typeof out === 'object' && Symbol.asyncIterator in out) {
      const it = (out as AsyncIterable<unknown>)[Symbol.asyncIterator]()
      const first = await it.next()
      await it.return?.()
      return { kind: 'value', value: first.value }
    }
    return { kind: 'value', value: await out }
  } catch (error) {
    return { kind: 'thrown', error }
  }
}

function assertRejected(r: Awaited<ReturnType<typeof invoke>>, code: string, label: string, message?: RegExp) {
  if (r.kind === 'thrown') {
    const text = String((r.error as Error).message)
    assert.match(text, new RegExp(`^\\[${code}\\]`), `${label}：stream 打开即抛 [${code}]`)
    if (message !== undefined) assert.match(text, message, label)
    return
  }
  const v = r.value as { ok?: unknown; code?: unknown; message?: unknown }
  assert.equal(v?.ok, false, `${label}：返回结构化拒绝`)
  assert.equal(v?.code, code, label)
  if (message !== undefined) assert.match(String(v.message), message, label)
}

test('就绪前：六个 Remote 的每个方法都返回 not_ready；零探测、零存储写入、零接管；commit 后就绪并打印 ready', async () => {
  const appReady = fakeAppReady()
  const out = captureStdout()
  const s = await boot({ appReady })
  try {
    let count = 0
    for (const [key, className] of Object.entries(REMOTES)) {
      const methods = methodsOf(s.lib, className)
      assert.ok(methods.length > 0, `${className} 有方法`)
      for (const method of methods) {
        assertRejected(await invoke(s.services[key as keyof typeof REMOTES], method), 'not_ready', `${key}.${method}`)
        count++
      }
    }
    assert.ok(count >= 30, `覆盖了全部方法（${count} 个）`)
    assert.deepEqual(s.probes, { list: 0, local: 0 }, '就绪前不探测执行器')
    assert.deepEqual(s.writes, [], '就绪前不写存储')
    assert.deepEqual(s.executors.calls.takeover, [], '就绪前不接管')
    assert.ok(!out.lines.includes('[orkest] core-service ready'))
    appReady.commit()
    let task: { ok?: boolean; task?: { task_id: string } } | undefined
    for (let i = 0; i < 300 && task?.task === undefined; i++) {
      task = await s.services.orkestTasks.createTask!({ goal: '补全安装段', idempotencyKey: 'k-ready' }) as typeof task
      if (task?.task === undefined) await new Promise(r => setTimeout(r, 10))
    }
    assert.ok(task?.task?.task_id, '就绪后放行')
    assert.ok(out.lines.includes('[orkest] core-service ready'), out.lines.join('\n'))
    assert.ok(s.probes.list > 0, '就绪后才探测')
  } finally { out.restore(); await s.dispose(); await s.cleanup() }
})

test('就绪前 dispose（宿主启动失败，如端口冲突）：退订就绪信号，此后 commit 也不启动；零探测、零写入', async () => {
  const appReady = fakeAppReady()
  const out = captureStdout()
  const s = await boot({ appReady })
  try {
    assert.equal(appReady.listening, 1)
    await s.dispose()
    assert.equal(appReady.listening, 0, 'dispose 退订就绪信号')
    appReady.commit()
    await new Promise(r => setTimeout(r, 100))
    assert.deepEqual(s.probes, { list: 0, local: 0 })
    assert.deepEqual(s.writes, [])
    assert.ok(!out.lines.some(l => l.includes('core-service ready') || l.includes('start failed')))
  } finally { out.restore(); await s.cleanup() }
})

test('就绪后启动抛错：打印 start failed，此后每个 Remote 返回带原因的 start_failed；无未处理的 rejection', async () => {
  const appReady = fakeAppReady()
  const out = captureStdout()
  const unhandled: unknown[] = []
  const onUnhandled = (e: unknown) => { unhandled.push(e) }
  process.on('unhandledRejection', onUnhandled)
  const s = await boot({ appReady, prepare: e => { e.list = async () => { throw new Error('执行器服务炸了') } } })
  try {
    appReady.commit()
    await waitFor(() => out.lines.find(l => l.startsWith('[orkest] core-service start failed')))
    assert.match(out.lines.find(l => l.includes('start failed')) ?? '', /执行器服务炸了/)
    for (const [key, className] of Object.entries(REMOTES)) {
      for (const method of methodsOf(s.lib, className)) {
        assertRejected(await invoke(s.services[key as keyof typeof REMOTES], method), 'start_failed', `${key}.${method}`, /执行器服务炸了/)
      }
    }
    await new Promise(r => setTimeout(r, 50))
    assert.deepEqual(unhandled, [])
    assert.ok(!out.lines.includes('[orkest] core-service ready'))
  } finally { process.off('unhandledRejection', onUnhandled); out.restore(); await s.dispose(); await s.cleanup() }
})

test('实例锁被另一个实例持有：返回带 pid 与锁文件路径的 instance_locked；零探测、零写入、零接管', async () => {
  const appReady = fakeAppReady()
  const out = captureStdout()
  const message = '另一个 Orkest 实例（pid 4242，锁文件 /data/orkest.lock）正在使用这份数据；确认它已退出后可删除该锁文件'
  const s = await boot({ appReady, lock: { acquire: async () => ({ ok: false, message }) } })
  try {
    appReady.commit()
    await waitFor(() => out.lines.find(l => l.includes('pid 4242')))
    for (const [key, className] of Object.entries(REMOTES)) {
      for (const method of methodsOf(s.lib, className)) {
        assertRejected(await invoke(s.services[key as keyof typeof REMOTES], method), 'instance_locked', `${key}.${method}`, /pid 4242，锁文件 \/data\/orkest\.lock/)
      }
    }
    assert.deepEqual(s.probes, { list: 0, local: 0 })
    assert.deepEqual(s.writes, [])
    assert.deepEqual(s.executors.calls.takeover, [])
  } finally { out.restore(); await s.dispose(); await s.cleanup() }
})

test('F033-CODE-046：首次取锁被拒、旧实例随后放锁 → 等锁期间返回 instance_locked、零探测零写入；拿到锁后就绪、接口放行', async () => {
  const appReady = fakeAppReady()
  const out = captureStdout()
  const message = '另一个 Orkest 实例（pid 4242，锁文件 /data/orkest.lock）正在使用这份数据；确认它已退出后可删除该锁文件'
  let release: () => void = () => {}
  const freed = new Promise<void>(resolve => { release = resolve })
  const waited: AbortSignal[] = []
  const lock = {
    acquire: async () => ({ ok: false as const, message }),
    acquireWithin: async (options: { signal: AbortSignal }) => { waited.push(options.signal); await freed; return { ok: true as const } },
  }
  const s = await boot({ appReady, lock })
  try {
    appReady.commit()
    await waitFor(() => out.lines.find(l => l.includes('等待实例锁')))
    assert.equal(waited.length, 1, '被拒后经 acquireWithin 等锁（带中止信号）')
    assertRejected(await invoke(s.services.orkestProjection, 'taskList'), 'instance_locked', '等锁期间', /pid 4242/)
    assert.deepEqual(s.probes, { list: 0, local: 0 })
    assert.deepEqual(s.writes, [])
    release()
    await waitFor(() => out.lines.find(l => l.includes('core-service ready')))
    const r = await invoke(s.services.orkestProjection, 'taskList')
    assert.equal(r.kind, 'value')
    assert.notEqual((r as { value: { ok?: unknown } }).value?.ok, false, '拿到锁后接口放行')
  } finally { out.restore(); release(); await s.dispose(); await s.cleanup() }
})

test('宿主不提供 appReady（单测 / 旅程）：激活后立即启动', async () => {
  const out = captureStdout()
  const s = await boot()
  try {
    await waitFor(() => out.lines.find(l => l === '[orkest] core-service ready'))
    const rows = await s.services.orkestProjection.taskList!({})
    assert.ok(Array.isArray(rows))
  } finally { out.restore(); await s.dispose(); await s.cleanup() }
})
