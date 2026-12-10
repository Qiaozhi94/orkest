/**
 * F003 T037 — F002 对 F003 的补充（F003 design §4「T037 对 F002 的补充要求」①–⑤）。
 *
 * ① start / continue 都写锚点 `user/message`，`source.rpcId = executionId`；
 * ② 请求可带调用方预分配的 `executionId`，原样用作回执与锚点；
 * ③ 锚点先于把 prompt 交给 CLI **落盘**（写锚点 → flush → 交付）：日志里没有锚点 ⇒ CLI 没收到这一轮；
 * ④ 幂等指纹纳入 `executionId`：同键不同 `executionId` → 结构化拒绝；
 * ⑤ 插件激活即对全部 OwnedSession（含 `released`）只 claim，不受 `takeoverOnBoot` 门控，单个失败不阻塞。
 *
 * 「落盘」在这里的可观测形态：`flush()` resolve 时会话里已有的事件视为 durable（上游 SessionHandle
 * 文档：append 只是尽力而为，只有 flush resolve 才保证挺过崩溃）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { Context } from '@deepseek-ai/cordis'
import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { ExecutorRegistry } from '../src/registry.ts'
import { claimOnActivation } from '../src/takeover.ts'
import { fakeAdapter, fakeSession, fakeStore } from './support/registry-harness.ts'
import { takeoverHarness } from './support/takeover-harness.ts'

interface Appended { readonly type: string; readonly data: Record<string, unknown> }

/** 按顺序记账的会话 + 持久化：journal 记录 append / flush / open / deliver 的先后。 */
function journaled(options: { flushThrows?: unknown; openGate?: Promise<void>; openThrows?: unknown } = {}) {
  const journal: string[] = []
  const appended: Appended[] = []
  let durable: Appended[] = []
  const session = fakeSession()
  const realContinue = session.continue.bind(session)
  session.continue = async (prompt: string) => {
    journal.push(`deliver(anchor durable=${hasAnchor(durable)})`)
    await realContinue(prompt)
  }
  const adapter = fakeAdapter({ session, ...(options.openGate === undefined ? {} : { openGate: options.openGate }), ...(options.openThrows === undefined ? {} : { openThrows: options.openThrows }) })
  const realOpen = adapter.open.bind(adapter)
  adapter.open = async input => {
    journal.push(`open(anchor durable=${hasAnchor(durable)})`)
    return realOpen(input)
  }
  const flush = async (): Promise<void> => {
    if (options.flushThrows !== undefined) throw options.flushThrows
    durable = [...appended]
    journal.push('flush')
  }
  const persistence = {
    async create() { return { async append() {}, flush, async close() {} } },
    flush,
  }
  const registry = new ExecutorRegistry({
    runtimeId: 'local',
    parentCtx: new Context(),
    agents: { register: () => () => undefined },
    sessions: {
      create(id) {
        return {
          id,
          header: { id, version: 1, cwd: null },
          snapshotEvents: () => [],
          append: (type: string, data: unknown) => {
            appended.push({ type, data: data as Record<string, unknown> })
            if (type === 'user/message') journal.push(`append user/message rpcId=${rpcIdOf(data)}`)
          },
        }
      },
    },
    store: fakeStore(),
    persistence,
    now: () => 1_700_000_000_000,
    newId: () => 'svc-generated',
  })
  registry.register(adapter)
  return { registry, journal, appended, durable: () => durable, adapter, session }
}

function rpcIdOf(data: unknown): string | undefined {
  return ((data as { source?: { rpcId?: string } }).source)?.rpcId
}

function hasAnchor(events: readonly Appended[]): boolean {
  return events.some(e => e.type === 'user/message' && rpcIdOf(e.data) !== undefined)
}

const START = { executorId: 'codex', workspace: '/w', prompt: '补全安装段' }

// ------------------------------------------------ ① ② ③ start 路径

test('①② start：回执用调用方给的 executionId，日志写锚点 user/message 且 rpcId = executionId', async () => {
  const h = journaled()
  const accepted = await h.registry.start({ ...START, executionId: 'exe_pre' })
  assert.equal(accepted.executionId, 'exe_pre')
  const anchors = h.appended.filter(e => e.type === 'user/message')
  assert.equal(anchors.length, 1)
  assert.equal(rpcIdOf(anchors[0]?.data), 'exe_pre')
  const idx = h.appended.findIndex(e => e.type === 'user/message')
  assert.equal(h.appended[idx + 1]?.type, 'turn/start', '锚点之后紧跟该轮的 turn/start，可唯一定位')
})

test('③ start：写锚点 → flush → 才把 prompt 交给 CLI（open 时锚点已 durable）', async () => {
  const h = journaled()
  await h.registry.start({ ...START, executionId: 'exe_pre' })
  assert.deepEqual(h.journal, ['append user/message rpcId=exe_pre', 'flush', 'open(anchor durable=true)'])
})

test('③ start：在交给 CLI 之前卡住（模拟此刻崩溃）时，日志里已有 durable 锚点', async () => {
  let release!: () => void
  const h = journaled({ openGate: new Promise<void>(r => { release = r }) })
  const pending = h.registry.start({ ...START, executionId: 'exe_pre' })
  await new Promise(r => setTimeout(r, 5))
  assert.ok(hasAnchor(h.durable()), 'CLI 收到 prompt 的那一刻锚点已落盘')
  release()
  await pending
})

test('③ start：锚点落盘失败 → 拒绝启动，CLI 从未收到 prompt（没有锚点 ⇒ 没有交付）', async () => {
  const h = journaled({ flushThrows: new Error('disk full') })
  await assert.rejects(h.registry.start({ ...START, executionId: 'exe_pre' }))
  assert.equal(h.adapter.opened.length, 0)
})

test('start 未给 executionId：服务生成的 id 同样写进锚点（锚点总是存在）', async () => {
  const h = journaled()
  const accepted = await h.registry.start(START)
  assert.equal(rpcIdOf(h.appended.find(e => e.type === 'user/message')?.data), accepted.executionId)
})

test('start 在 CLI 拒绝时：已写的锚点轮次被关闭（写 turn/end），不留悬空的打开轮', async () => {
  const h = journaled({ openThrows: new ExecutorServiceError({ code: 'session_busy', message: 'busy' }) })
  await assert.rejects(h.registry.start({ ...START, executionId: 'exe_pre' }))
  const types = h.appended.map(e => e.type)
  assert.ok(types.indexOf('turn/end') > types.indexOf('user/message'), types.join(','))
})

// ------------------------------------------------ ① ② ③ continue 路径

test('①②③ continue：回执与锚点都用调用方的 executionId；锚点 durable 之后才投递', async () => {
  const h = journaled()
  const { sessionId } = await h.registry.start({ ...START, executionId: 'exe_1' })
  h.journal.length = 0
  const accepted = await h.registry.continue({ sessionId, prompt: '再加卸载段', executionId: 'exe_2' })
  assert.equal(accepted.executionId, 'exe_2')
  assert.deepEqual(h.journal, ['append user/message rpcId=exe_2', 'flush', 'deliver(anchor durable=true)'])
  assert.deepEqual(h.appended.filter(e => e.type === 'user/message').map(e => rpcIdOf(e.data)), ['exe_1', 'exe_2'], '两轮锚点各自可唯一定位')
})

test('③ continue：锚点落盘失败 → 拒绝续派，CLI 没有收到这一轮', async () => {
  const flushState = { fail: false }
  const h = journaled()
  const { sessionId } = await h.registry.start({ ...START, executionId: 'exe_1' })
  const reg = h.registry as unknown as { deps: { persistence: { flush(): Promise<void> } } }
  const realFlush = reg.deps.persistence.flush
  reg.deps.persistence.flush = async () => { if (flushState.fail) throw new Error('disk full'); return realFlush() }
  flushState.fail = true
  await assert.rejects(h.registry.continue({ sessionId, prompt: 'x', executionId: 'exe_2' }))
  assert.deepEqual(h.session.prompts, [])
})

// ------------------------------------------------ ④ 指纹

test('④ 同一幂等键配不同 executionId → 结构化拒绝，而不是返回旧回执', async () => {
  const h = journaled()
  await h.registry.start({ ...START, executionId: 'exe_a', idempotencyKey: 'k1' })
  await assert.rejects(
    h.registry.start({ ...START, executionId: 'exe_b', idempotencyKey: 'k1' }),
    (e: unknown) => e instanceof ExecutorServiceError && e.code === 'not_deliverable',
  )
  const same = await h.registry.start({ ...START, executionId: 'exe_a', idempotencyKey: 'k1' })
  assert.equal(same.executionId, 'exe_a')
  assert.equal(h.adapter.opened.length, 1, '同键同 executionId 仍合并，不起第二个进程')
})

// ------------------------------------------------ ⑤ 激活即 claim

test('⑤ 激活即 claim：含 released 的全部 OwnedSession 都取得写所有权，之后 stock resume 被拒', async () => {
  const h = takeoverHarness()
  h.seed('s-open', 'registered')
  h.seed('s-released', 'released')
  const outcomes = await claimOnActivation(h.deps)
  assert.deepEqual(outcomes.map(o => `${o.sessionId}=${o.state}`).sort(), ['s-open=claimed', 's-released=claimed'])
  await assert.rejects(h.persistence.open('s-released', 'write'), '写所有权已被本插件持有：stock resume 取写句柄被明确拒绝')
  assert.equal(h.registeredAgents(), 0, '只 claim 不注册 agent')
})

test('⑤ 单个会话 claim 失败只让它失败（fail loud 进日志），其余照常 claim，整体不抛', async () => {
  const h = takeoverHarness()
  h.seed('s-bad', 'released')
  h.seed('s-good', 'released')
  h.persistence.holdElsewhere('s-bad')
  const outcomes = await claimOnActivation(h.deps)
  assert.deepEqual(outcomes.map(o => `${o.sessionId}=${o.state}`).sort(), ['s-bad=failed', 's-good=claimed'])
  assert.ok(h.logs.some(l => l.includes('s-bad') && l.includes('claim failed')))
})

test('⑤ 插件激活不再受 takeoverOnBoot 门控（该键只作兼容保留）', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  assert.equal(/takeoverOnBoot\s*===\s*true/.test(src), false, 'claim 不得再被 takeoverOnBoot 门控')
  assert.match(src, /claimOnActivation\(/)
})

test('start 的首轮事件落进锚点那一轮：锚点 → 唯一的 turn/start → assistant → turn/end（补测：变异存活项）', async () => {
  const h = journaled()
  await h.registry.start({ ...START, executionId: 'exe_pre' })
  h.session.emit({ kind: 'text', delta: '安装段已补全', at: 1, elapsedMs: 1 })
  h.session.emit({ kind: 'turn_completed', at: 2, elapsedMs: 2 })
  await new Promise(r => setTimeout(r, 10))
  const types = h.appended.map(e => e.type)
  const anchor = types.indexOf('user/message')
  const end = types.indexOf('turn/end')
  assert.ok(anchor >= 0 && end > anchor, types.join(','))
  const between = types.slice(anchor + 1, end)
  assert.equal(between.filter(t => t === 'turn/start').length, 1, '锚点与 turn/end 之间只有一个 turn/start')
  assert.ok(between.includes('assistant/message'), '回答落在锚点那一轮里')
})
