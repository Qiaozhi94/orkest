/**
 * F036 T012（`FR-001`, `AC-005`, `AC-006`）：门控的放行与结算点经装配逐条成立（真实 Cordis + 真实写锁，夹具见 `support/gate-harness.ts`）。
 *
 * - 直接放行：执行器共享层未装 / 锁服务行停用 → Web 服务照常启动；
 * - 首轮有冲突 → 冲突重试接上之后门才开（重叠重启）；
 * - 主行卸载、主行 `apply` 抛错 → 结算，门不必等满上限；
 * - 主行重启 → 门控与 Web 服务都不重启，门控不再等（打开后保持打开）。
 * 纯判定逻辑（loader 读不到、150 秒上限的假时钟等）见 `startup-gate.test.ts`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import * as ExecutorShared from '../src/index.ts'
import { CORE_STORAGE_PACKAGE, EXECUTOR_SHARED_PACKAGE } from '../src/startup-gate.ts'
import { bootGate, holdElsewhere, seedSessions } from './support/gate-harness.ts'
import { tempRoot } from '../../core-storage/tests/support/real-domain.ts'

const S = 'ses_f036_settle'
const count = (text: string, pattern: RegExp): number => text.split('\n').filter(l => pattern.test(l)).length
const gateLines = /\[orkest\] 启动门控/

test('执行器共享层未装（loader 无该行）→ 门控直接放行，Web 服务照常启动', async () => {
  const tmp = await tempRoot()
  try {
    const h = await bootGate(tmp.root, { executorRow: false, entries: [{ options: { name: CORE_STORAGE_PACKAGE }, disabled: false }] })
    try {
      await h.until(/启动门控放行：执行器共享层未启用/)
      for (let i = 0; i < 100 && h.web.starts === 0; i++) await new Promise(r => setTimeout(r, 10))
      assert.equal(h.web.starts, 1, 'Web 服务启动')
    } finally { await h.close() }
  } finally { await tmp.cleanup() }
})

test('锁服务行停用 → 门控直接放行（不等 appReady 之后的 claim，避免死锁），Web 服务照常启动', async () => {
  const tmp = await tempRoot()
  try {
    const h = await bootGate(tmp.root, {
      lock: null,
      entries: [{ options: { name: EXECUTOR_SHARED_PACKAGE }, disabled: false }, { options: { name: CORE_STORAGE_PACKAGE }, disabled: true }],
    })
    try {
      await h.until(/启动门控放行：实例锁服务未启用，启动接管不受门控保护/)
      for (let i = 0; i < 100 && h.web.starts === 0; i++) await new Promise(r => setTimeout(r, 10))
      assert.equal(h.web.starts, 1)
    } finally { await h.close() }
  } finally { await tmp.cleanup() }
})

test('首轮有冲突（旧实例未放锁）→ 门等冲突重试接上才开，Web 服务的写打开被拒', async () => {
  const tmp = await tempRoot()
  try {
    await seedSessions(tmp.root, [S])
    const old = await holdElsewhere(tmp.root, S)
    const h = await bootGate(tmp.root, { sessionId: S })
    try {
      await h.until(new RegExp(`启动接管：${S}=failed`))
      await new Promise(r => setTimeout(r, 300))
      assert.equal(h.web.starts, 0, '重试期间门不开')
      assert.doesNotMatch(h.log(), /启动门控已打开/)
      await old.release()
      await h.until(/启动门控已打开（等 \d+ms）/, 5000)
      const log = h.log()
      assert.ok(log.indexOf(`启动接管重试：${S}=claimed`) >= 0 && log.indexOf(`启动接管重试：${S}=claimed`) < log.indexOf('启动门控已打开'), log)
      for (let i = 0; i < 100 && h.web.outcome === undefined; i++) await new Promise(r => setTimeout(r, 10))
      assert.match(await h.web.outcome ?? '', /^rejected: /)
    } finally { await h.close() }
  } finally { await tmp.cleanup() }
})

test('主行卸载（锁一直拿不到、claim 未跑）→ 结算，门打开', async () => {
  const tmp = await tempRoot()
  try {
    const h = await bootGate(tmp.root, { lock: { acquire: () => new Promise(() => {}) } })
    try {
      await h.until(/启动门控等待启动接管结算/)
      await new Promise(r => setTimeout(r, 50))
      assert.equal(h.web.starts, 0)
      await h.executor.dispose()
      await h.until(/启动门控已打开（等 \d+ms）/)
      for (let i = 0; i < 100 && h.web.starts === 0; i++) await new Promise(r => setTimeout(r, 10))
      assert.equal(h.web.starts, 1)
    } finally { await h.close() }
  } finally { await tmp.cleanup() }
})

test('主行 apply 在接线完成前抛错 → 结算，门打开（不等满 150 秒）', async () => {
  const tmp = await tempRoot()
  try {
    const commands = { register: () => { throw new Error('commands 坏了') } }
    const h = await bootGate(tmp.root, { lock: { acquire: () => new Promise(() => {}) }, services: { commands } })
    try {
      await h.until(/启动门控已打开（等 \d+ms）/)
      assert.doesNotMatch(h.log(), /启动接管：/, 'claim 从未跑过')
    } finally { await h.close() }
  } finally { await tmp.cleanup() }
})

test('门打开后主行重启：门控与 Web 服务都不重启，新一轮 claim 照跑、门控不再等', async () => {
  const tmp = await tempRoot()
  try {
    await seedSessions(tmp.root, [S])
    const h = await bootGate(tmp.root)
    try {
      await h.until(/启动门控已打开（等 \d+ms）/)
      for (let i = 0; i < 100 && h.web.starts === 0; i++) await new Promise(r => setTimeout(r, 10))
      const gateBefore = count(h.log(), gateLines)
      // 主行重启 = loader 卸下这一行再装回（配置变更 / 依赖重载）。
      await h.executor.dispose()
      const again = h.ctx.plugin(ExecutorShared)
      await h.until(/启动接管：[\s\S]*启动接管：/)
      assert.equal(h.web.starts, 1, 'Web 服务没有重启')
      assert.equal(count(h.log(), gateLines), gateBefore, '门控没有重启、没有再记日志')
      await again.dispose()
    } finally { await h.close() }
  } finally { await tmp.cleanup() }
})

test('F036-CODE-002：门控行在等待中卸载（宿主启动途中关停）→ 真实 Cordis 的卸载检测结束等待，不拖到 150 秒上限', async () => {
  const tmp = await tempRoot()
  try {
    // loader 列出两行都启用，但执行器共享层这一行不装：启动 claim 永不结算，门控一直等。
    const h = await bootGate(tmp.root, { executorRow: false })
    await h.until(/启动门控等待启动接管结算/)
    const started = Date.now()
    await h.close()
    assert.ok(Date.now() - started < 2000, `卸载 ${Date.now() - started}ms 内结束`)
    assert.match(h.log(), /\[orkest\] 启动门控随卸载结束等待/)
    assert.doesNotMatch(h.log(), /启动门控已打开|超时放行/)
  } finally { await tmp.cleanup() }
})
