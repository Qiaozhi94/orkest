/**
 * F033 T035（`FR-012`、`AC-012`）— 退出预算：执行器 dispose 一律可等待、单个有上限；`releaseAll` 并行、总时长有上限。
 *
 * dsh 收到 SIGTERM 后给整个应用 5 秒（`process-shutdown.ts`），超时强退；Orkest 各插件的关闭总时长不超过 3 秒。
 * 卡住的适配器 dispose 不得拖住其它会话的释放，也不得让卸载超过预算——超限留一行可读日志，照常往下走。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'

import { assertAgentFace } from '../src/agent.ts'
import { DISPOSE_TIMEOUT_MS, ExecutorRegistry, RELEASE_ALL_TIMEOUT_MS } from '../src/registry.ts'
import type { ExecutorAdapter } from '../src/types.ts'
import { descriptor, fakeSession, fakeStore } from './support/registry-harness.ts'

/** 每次 open 都给一个新会话；dispose 耗时由 `disposeMs` 决定（`Infinity` = 永不结束）。 */
function slowAdapter(disposeMs: number) {
  const sessions: ReturnType<typeof fakeSession>[] = []
  const adapter: ExecutorAdapter = {
    descriptor: descriptor(),
    async probe() { return { executorId: 'codex', state: 'online', capabilities: {}, reasons: {}, observedAt: 1 } },
    async runtimeInfo() { return { executorId: 'codex', runtimeId: 'local', state: 'online', observedAt: 1 } },
    async open() {
      const s = fakeSession()
      const dispose = s.dispose.bind(s)
      s.dispose = async () => {
        if (disposeMs === Infinity) await new Promise<never>(() => {})
        await new Promise(r => setTimeout(r, disposeMs))
        await dispose()
      }
      sessions.push(s)
      return s
    },
  }
  return { adapter, sessions }
}

function registry(adapter: ExecutorAdapter, options: { disposeTimeoutMs?: number; releaseAllTimeoutMs?: number; releaseSession?: () => Promise<void> } = {}) {
  const logs: string[] = []
  const released: string[] = []
  let n = 0
  const r = new ExecutorRegistry({
    runtimeId: 'local',
    parentCtx: new Context(),
    agents: { register(agent) { assertAgentFace(agent as never); return () => {} } },
    sessions: { create: id => ({ id, header: { id, version: 1, cwd: null }, snapshotEvents: () => [], append: () => undefined }) as never },
    store: fakeStore(),
    releaseSession: async id => { await options.releaseSession?.(); released.push(id) },
    now: () => 1_700_000_000_000,
    newId: () => `exec-${String(++n)}`,
    log: m => { logs.push(m) },
    ...(options.disposeTimeoutMs === undefined ? {} : { disposeTimeoutMs: options.disposeTimeoutMs }),
    ...(options.releaseAllTimeoutMs === undefined ? {} : { releaseAllTimeoutMs: options.releaseAllTimeoutMs }),
  })
  r.register(adapter)
  return { r, logs, released }
}

async function startN(r: ExecutorRegistry, n: number): Promise<void> {
  for (let i = 0; i < n; i++) await r.start({ executorId: 'codex', workspace: '/w', prompt: `p${i}` })
}

test('预算常量：单个适配器 dispose 上限 2 秒，releaseAll 总上限 3 秒', () => {
  assert.equal(DISPOSE_TIMEOUT_MS, 2000)
  assert.equal(RELEASE_ALL_TIMEOUT_MS, 3000)
})

test('releaseAll 并行：3 个会话各 dispose 300ms，总耗时约 300ms 而不是 900ms；全部释放写所有权', async () => {
  const { adapter } = slowAdapter(300)
  const { r, released } = registry(adapter)
  await startN(r, 3)
  const t0 = Date.now()
  await r.releaseAll()
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 700, `并行释放（实际 ${elapsed}ms）`)
  assert.equal(released.length, 3)
})

test('单个 dispose 卡住：等到上限即放弃并记日志，其余会话照常释放（含卡住那个的写所有权）', async () => {
  const stuck = slowAdapter(Infinity)
  const { r, logs, released } = registry(stuck.adapter, { disposeTimeoutMs: 150 })
  await startN(r, 2)
  const t0 = Date.now()
  await r.releaseAll()
  const elapsed = Date.now() - t0
  assert.ok(elapsed >= 140 && elapsed < 1000, `等约 150ms（实际 ${elapsed}ms）`)
  assert.equal(released.length, 2, '卡住的 dispose 不阻断释放写所有权')
  assert.ok(logs.some(l => l.includes('dispose') && l.includes('超时')), logs.join('\n'))
})

test('releaseAll 总上限：释放步骤整体卡住时到点返回并记日志（不让卸载挂住）', async () => {
  const { adapter } = slowAdapter(0)
  const { r, logs } = registry(adapter, { releaseAllTimeoutMs: 200, releaseSession: () => new Promise<never>(() => {}) })
  await startN(r, 2)
  const t0 = Date.now()
  await r.releaseAll()
  const elapsed = Date.now() - t0
  assert.ok(elapsed >= 190 && elapsed < 1000, `到总上限返回（实际 ${elapsed}ms）`)
  assert.ok(logs.some(l => l.includes('releaseAll') && l.includes('超时')), logs.join('\n'))
})
