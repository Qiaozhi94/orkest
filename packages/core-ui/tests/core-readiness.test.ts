/**
 * BUG-20261012001 —— dsh 运行前置缺失（Core 服务行停在 pending）时，工作台不得静默停在「正在读取任务…」：
 * 网关答 `gateway/service-unavailable` 即判 Core 不可用，按 dsh 插件清单点名缺的行；恢复后自动重读任务列表。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { readFileSync } from 'node:fs'

import { createCoreReadiness, diagnoseCore, diagnosisLines, isServiceUnavailable } from '../src/client/core-readiness.ts'
import type { InventoryEntry } from '../src/client/core-readiness.ts'
import { RemoteCallError } from '../src/client/data/api.ts'

const unavailable = new RemoteCallError('orkestProjection.executors', { code: 'gateway/service-unavailable', message: 'typert gateway: orkestProjection/executors: active Service "orkestProjection" is unavailable' })
const entry = (moduleName: string, fiberPhase: InventoryEntry['fiberPhase'], enabled = true): InventoryEntry => ({ entryId: moduleName.replace('@qiaozhi/', ''), moduleName, enabled, fiberPhase })

test('只有网关的 service-unavailable 才算 Core 不可用；门控拒绝、断线等不算', () => {
  assert.equal(isServiceUnavailable(unavailable), true)
  assert.equal(isServiceUnavailable(new RemoteCallError('x', { ok: false, code: 'not_ready', message: 'Core 启动中' })), false)
  assert.equal(isServiceUnavailable(new Error('socket closed')), false)
  assert.equal(isServiceUnavailable(undefined), false)
})

test('诊断：Core 行在等依赖，点名缺的执行器共享层（没装 / 停用 / 失败 / 自己也在等）', () => {
  const core = entry('@qiaozhi/orkest-core-service', 'pending')
  const storage = entry('@qiaozhi/orkest-core-storage', 'active')
  assert.deepEqual(diagnoseCore([core, storage]), {
    inventoryKnown: true,
    core: 'pending',
    missing: [{ moduleName: '@qiaozhi/orkest-executor-shared', services: ['orkestExecutors', 'orkestRuntimes'], problem: 'absent' }],
  })
  assert.equal(diagnoseCore([core, storage, entry('@qiaozhi/orkest-executor-shared', null, false)]).missing[0]?.problem, 'disabled')
  assert.equal(diagnoseCore([core, storage, entry('@qiaozhi/orkest-executor-shared', 'failed')]).missing[0]?.problem, 'failed')
  assert.equal(diagnoseCore([core, storage, entry('@qiaozhi/orkest-executor-shared', 'pending')]).missing[0]?.problem, 'pending')
  // 提供者都在：不点名任何行（缺的是 dsh 自己的服务，按通用说明处理）。
  assert.deepEqual(diagnoseCore([core, storage, entry('@qiaozhi/orkest-executor-shared', 'active')]).missing, [])
})

test('诊断：Core 行本身没装 / 失败；清单读不到时只给通用说明', () => {
  assert.equal(diagnoseCore([]).core, 'absent')
  assert.equal(diagnoseCore([entry('@qiaozhi/orkest-core-service', 'failed')]).core, 'failed')
  assert.deepEqual(diagnoseCore(undefined), { inventoryKnown: false, core: 'unknown', missing: [] })
})

/** 手动推进的计时器：只记录最近一次排期。 */
function manualTimer() {
  let pending: (() => void) | undefined
  return {
    schedule: (fn: () => void) => { pending = fn; return () => { if (pending === fn) pending = undefined } },
    fire: async () => { const fn = pending; pending = undefined; fn?.(); await new Promise(r => setImmediate(r)) },
    get armed() { return pending !== undefined },
  }
}

test('探测：不可用 → 弹出诊断并定时重探；恢复 → ready、重读任务列表、停止重探', async () => {
  const timer = manualTimer()
  let down = true
  let recovered = 0
  const readiness = createCoreReadiness({
    probe: async () => { if (down) throw unavailable },
    inventory: async () => [entry('@qiaozhi/orkest-core-service', 'pending'), entry('@qiaozhi/orkest-core-storage', 'active')],
    onRecovered: () => { recovered++ },
    schedule: timer.schedule,
  })
  assert.equal(readiness.get().status, 'checking')
  readiness.start()
  await new Promise(r => setImmediate(r))
  const s = readiness.get()
  assert.equal(s.status, 'unavailable')
  assert.equal(s.status === 'unavailable' && s.diagnosis.missing[0]?.moduleName, '@qiaozhi/orkest-executor-shared')
  assert.equal(timer.armed, true)
  await timer.fire()
  assert.equal(readiness.get().status, 'unavailable')
  down = false
  await timer.fire()
  assert.equal(readiness.get().status, 'ready')
  assert.equal(recovered, 1)
  assert.equal(timer.armed, false)
  readiness.dispose()
})

test('探测：一开始就可用 → ready，不重读、不排期；其它错误不弹窗、稍后重探', async () => {
  const timer = manualTimer()
  let recovered = 0
  const ok = createCoreReadiness({ probe: async () => undefined, inventory: async () => undefined, onRecovered: () => { recovered++ }, schedule: timer.schedule })
  ok.start()
  await new Promise(r => setImmediate(r))
  assert.equal(ok.get().status, 'ready')
  assert.equal(recovered, 0)
  assert.equal(timer.armed, false)

  let fail: unknown = new Error('socket closed')
  const flaky = createCoreReadiness({ probe: async () => { if (fail !== undefined) throw fail }, inventory: async () => undefined, onRecovered: () => undefined, schedule: timer.schedule })
  flaky.start()
  await new Promise(r => setImmediate(r))
  assert.equal(flaky.get().status, 'checking')
  assert.equal(timer.armed, true)
  fail = undefined
  await timer.fire()
  assert.equal(flaky.get().status, 'ready')

  // Core 答了门控拒绝（启动中 / 实例锁）：服务在，不弹窗、不再重探。
  const gated = createCoreReadiness({ probe: async () => { throw new RemoteCallError('x', { ok: false, code: 'not_ready', message: 'Core 启动中' }) }, inventory: async () => undefined, onRecovered: () => undefined, schedule: timer.schedule })
  gated.start()
  await new Promise(r => setImmediate(r))
  assert.equal(gated.get().status, 'ready')
  assert.equal(timer.armed, false)
})

test('recheck：插件变化后重探，ready 之后 Core 被拔掉也会再弹出', async () => {
  const timer = manualTimer()
  let down = false
  const readiness = createCoreReadiness({ probe: async () => { if (down) throw unavailable }, inventory: async () => [], onRecovered: () => undefined, schedule: timer.schedule })
  const seen: string[] = []
  readiness.subscribe(() => { seen.push(readiness.get().status) })
  readiness.start()
  await new Promise(r => setImmediate(r))
  down = true
  readiness.recheck()
  await new Promise(r => setImmediate(r))
  assert.deepEqual(seen, ['ready', 'unavailable'])
  const s = readiness.get()
  assert.equal(s.status === 'unavailable' && s.diagnosis.core, 'absent')
  readiness.dispose()
  assert.equal(timer.armed, false)
})

test('弹窗文案：点名缺的行与它提供的服务；Core 行本身的问题排在最前；点不了名时给日志指引', () => {
  assert.deepEqual(diagnosisLines(diagnoseCore([entry('@qiaozhi/orkest-core-service', 'pending'), entry('@qiaozhi/orkest-core-storage', 'active')])),
    ['@qiaozhi/orkest-executor-shared（提供 orkestExecutors、orkestRuntimes）：当前 profile 没装这一行'])
  assert.match(diagnosisLines(diagnoseCore([]))[0] ?? '', /Core 服务行（@qiaozhi\/orkest-core-service）不在当前 profile 里/)
  assert.match(diagnosisLines(diagnoseCore(undefined))[0] ?? '', /读不到 dsh 插件清单/)
  assert.match(diagnosisLines(diagnoseCore([entry('@qiaozhi/orkest-core-service', 'pending'), entry('@qiaozhi/orkest-core-storage', 'active'), entry('@qiaozhi/orkest-executor-shared', 'active')]))[0] ?? '', /dsh 自带的服务/)
})

test('接线：客户端入口建检测器、Remote 就绪即探测、插件变化即重探；工作面按状态弹阻断窗', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  const index = read('index.ts')
  assert.match(index, /workbenchHost\.readiness = readiness/)
  assert.match(index, /connection\.set\(\{ api, store \}\)\s*\n\s*readiness\.start\(\)/)
  assert.match(index, /invalidation\.subscribe\(\(\) => \{ readiness\.recheck\(\) \}\)/)
  assert.match(index, /store\.retryTaskList\(\)/)
  const workbench = read('workbench.tsx')
  assert.match(workbench, /readiness\.status === 'unavailable' && <CoreUnavailableDialog/)
  // 阻断只盖工作面（工作面根是定位容器），不用整页 Modal：首启时 dsh 自己的声明框与设置 / 插件管理要能点。
  assert.match(workbench, /data-orkest-workbench="" style=\{\{ position: 'relative'/)
  const dialog = read('views/core-unavailable-dialog.tsx')
  assert.match(dialog, /position: 'absolute', inset: 0/)
  assert.doesNotMatch(dialog, /<Modal\b/)
})
