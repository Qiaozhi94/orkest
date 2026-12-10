/**
 * F036 T012（`FR-001`, `AC-005`）：门控判定的纯逻辑（`openStartupGate`），逐条对应 design §5 的表与日志。
 * 装配层面的结算点（重试结束、卸载、`apply` 抛错、主行重启）见 `startup-gate-settle.test.ts`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CORE_STORAGE_PACKAGE, EXECUTOR_SHARED_PACKAGE, openStartupGate, STARTUP_GATE_TIMEOUT_MS, type GateEntryLike } from '../src/startup-gate.ts'
import { createStartupGateState } from '../src/startup-gate-state.ts'

const row = (name: string, disabled: unknown = false): GateEntryLike => ({ options: { name }, disabled })
const BOTH = [row(EXECUTOR_SHARED_PACKAGE), row(CORE_STORAGE_PACKAGE)]

function harness(entries: (() => Iterable<GateEntryLike> | undefined) | readonly GateEntryLike[]) {
  const logs: string[] = []
  const state = createStartupGateState()
  let fire: (() => void) | undefined
  const waited: number[] = []
  const deps = {
    state,
    entries: typeof entries === 'function' ? entries : () => entries,
    log: (m: string) => { logs.push(m) },
    // 假时钟：上限只在测试调用 fire() 时到期。
    wait: (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
      waited.push(ms)
      fire = resolve
      signal.addEventListener('abort', () => { resolve() }, { once: true })
    }),
  }
  return { logs, state, deps, waited, fire: () => fire?.() }
}

test('执行器共享层行不存在 → 立即放行，日志写明', async () => {
  const h = harness([row(CORE_STORAGE_PACKAGE)])
  assert.equal(await openStartupGate(h.deps), 'executor-disabled')
  assert.deepEqual(h.logs, ['[orkest] 启动门控放行：执行器共享层未启用'])
  assert.equal(h.state.opened, true)
})

test('执行器共享层行停用（含 disabled 表达式抛错按停用）→ 立即放行', async () => {
  const throwing = { options: { name: EXECUTOR_SHARED_PACKAGE }, get disabled(): boolean { throw new Error('bad !!js') } }
  for (const entries of [[row(EXECUTOR_SHARED_PACKAGE, true), row(CORE_STORAGE_PACKAGE)], [throwing, row(CORE_STORAGE_PACKAGE)]]) {
    const h = harness(entries)
    assert.equal(await openStartupGate(h.deps), 'executor-disabled')
  }
})

test('实例锁服务行不存在或停用 → 立即放行（等就是死锁），日志写明不受保护', async () => {
  for (const entries of [[row(EXECUTOR_SHARED_PACKAGE)], [row(EXECUTOR_SHARED_PACKAGE), row(CORE_STORAGE_PACKAGE, true)]]) {
    const h = harness(entries)
    assert.equal(await openStartupGate(h.deps), 'lock-disabled')
    assert.deepEqual(h.logs, ['[orkest] 启动门控放行：实例锁服务未启用，启动接管不受门控保护'])
  }
})

test('同包多行：只要有一行启用即视为启用（按包名匹配，不按行 id）', async () => {
  const h = harness([row(EXECUTOR_SHARED_PACKAGE, true), row(EXECUTOR_SHARED_PACKAGE), row(CORE_STORAGE_PACKAGE)])
  const opening = openStartupGate(h.deps)
  h.state.settle()
  assert.equal(await opening, 'opened')
})

test('读不到 loader / 读配置树抛错 → 放行（判不出就放行）', async () => {
  const none = harness(() => undefined)
  assert.equal(await openStartupGate(none.deps), 'no-loader')
  assert.match(none.logs[0] ?? '', /启动门控放行：读不到加载器配置树/)
  const broken = harness(() => { throw new Error('boom') })
  assert.equal(await openStartupGate(broken.deps), 'no-loader')
  assert.match(broken.logs[0] ?? '', /启动门控放行：读加载器配置树失败（boom）/)
})

test('两行都启用 → 先记等待行，等结算才开；日志「已打开（等 <n>ms）」', async () => {
  const h = harness(BOTH)
  let resolved = false
  const opening = openStartupGate(h.deps).then(o => { resolved = true; return o })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(resolved, false, '结算前门不开')
  assert.deepEqual(h.logs, ['[orkest] 启动门控等待启动接管结算（上限 150 秒）'])
  assert.deepEqual(h.waited, [STARTUP_GATE_TIMEOUT_MS])
  h.state.settle()
  assert.equal(await opening, 'opened')
  assert.match(h.logs[1] ?? '', /^\[orkest\] 启动门控已打开（等 \d+ms）$/)
  assert.equal(h.state.opened, true)
})

test('150 秒上限（假时钟）到期 → 超时放行，日志写明', async () => {
  const h = harness(BOTH)
  const opening = openStartupGate(h.deps)
  await new Promise(r => setTimeout(r, 0))
  h.fire()
  assert.equal(await opening, 'timed-out')
  assert.equal(h.logs[1], '[orkest] 启动门控超时放行：启动接管在 150 秒内未结算')
  assert.equal(h.state.opened, true)
})

test('打开后保持打开：再次 init 立即完成、不再读配置树、不再等', async () => {
  const h = harness(BOTH)
  const opening = openStartupGate(h.deps)
  h.state.settle()
  await opening
  let read = false
  const again = await openStartupGate({ ...h.deps, entries: () => { read = true; return [] } })
  assert.equal(again, 'already-open')
  assert.equal(read, false)
})

test('门控行自身在等待中卸载 → 结束等待、不标记已打开（宿主启动途中关停不被拖到上限）', async () => {
  const h = harness(BOTH)
  let dispose: () => void = () => {}
  const disposed = new Promise<void>(r => { dispose = r })
  const opening = openStartupGate({ ...h.deps, disposed })
  await new Promise(r => setTimeout(r, 0))
  dispose()
  assert.equal(await opening, 'disposed')
  assert.equal(h.logs[1], '[orkest] 启动门控随卸载结束等待')
  assert.equal(h.state.opened, false)
})
