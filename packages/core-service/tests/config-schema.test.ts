/**
 * F005 T032 / FR-007 / IR-005 / AC-006 — core-service 的配置与可选的 dsh 原生载体（design §4「Core 服务」Config；ADR-0010 决策 7；DOC-081）。
 *
 * - `Config` 是 Schemastery 声明：既有 `workspace` 取值与缺省不变，加 `coordinator.defaultCarrier`；坏值当场被拒；
 * - F035 起协调载体缺省是 profile 承载的 volatile 字段（热生效与写入校验见 `coordinator-volatile-config.test.ts`），不再注册 settings 用户层；
 * - `ctx.llm` 是可选依赖：没有它 core-service 照常装载，`orkestCoordinator` 在，解析到 dsh 原生的协调调用落 `failed(llm_unavailable)`；
 * - `nativeCarrierOf`：缺省路由取 `agentDefaultModel`，只收 recommend 的 tool-call 块，error 结束视为载体失败。
 *
 * 插件级用例装的是构建产物（与 plugin-wiring.test.ts 同一前提：先 build）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

import * as CoreStorage from '@qiaozhi/orkest-core-storage'

import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import { parseComboRef } from '@qiaozhi/orkest-contracts'

import { Config, DEFAULT_CARRIER_PATTERN, DEFAULT_KEY_PREFIX, defaultCarrierOf, defaultTierOf, keyPrefixOf } from '../src/config.ts'
import { RECOMMEND_TOOL } from '../src/coordinator-call.ts'
import { nativeCarrierOf } from '../src/llm-carrier.ts'
import type { LlmLike } from '../src/llm-carrier.ts'
import { FakeExecutors } from './support/fake-executors.ts'

const LIB = new URL('../lib/index.js', import.meta.url)

test('Config：Schemastery 声明，workspace 取值与缺省不变；coordinator.defaultCarrier 是 volatile 字段，非组合引用当场被拒', () => {
  const empty = Config({})
  assert.equal(empty.workspace, undefined, 'workspace 缺省仍是 undefined（装载时取 process.cwd()）')
  assert.equal(defaultCarrierOf(empty), undefined, '未设置 = dsh 原生缺省')
  const set = Config({ workspace: '/repo', coordinator: { defaultCarrier: 'codex//gpt-5-codex/' } } as never)
  assert.equal(set.workspace, '/repo')
  assert.equal(typeof set.coordinator?.defaultCarrier?.get, 'function', 'volatile：插件拿到的是可 .get() 的引用')
  assert.equal(defaultCarrierOf(set), 'codex//gpt-5-codex/')
  assert.equal(defaultCarrierOf(Config({ coordinator: { defaultCarrier: '  ' } } as never)), undefined, '纯空白 = dsh 原生缺省')
  assert.throws(() => Config({ workspace: 1 } as never))
  assert.throws(() => Config({ coordinator: { defaultCarrier: 2 } } as never))
  assert.throws(() => Config({ coordinator: { defaultCarrier: '随便写的' } } as never), '不是执行组合引用 → 写入前即拒（原 validateSettings）')
})

test('F013 T007（FR-002、IR-001）：tasks.keyPrefix 与 approval.defaultTier 是 volatile 字段，缺省同现状，坏值当场被拒', () => {
  const empty = Config({})
  assert.equal(keyPrefixOf(empty), DEFAULT_KEY_PREFIX)
  assert.equal(DEFAULT_KEY_PREFIX, 'ATL')
  assert.equal(defaultTierOf(empty), 'auto', '未设置的新建默认档为自动')
  assert.equal(defaultTierOf(Config({ approval: { defaultTier: 'standard' } } as never)), 'standard', '保留显式设置的标准档')
  const set = Config({ tasks: { keyPrefix: 'WEB' }, approval: { defaultTier: 'strict' } } as never)
  assert.equal(typeof set.tasks?.keyPrefix?.get, 'function', 'volatile：可 .get()')
  assert.equal(typeof set.approval?.defaultTier?.get, 'function', 'volatile：可 .get()')
  assert.equal(keyPrefixOf(set), 'WEB')
  assert.equal(defaultTierOf(set), 'strict')
  for (const bad of ['', 'a b', 'A-B', '1AB', 'ABCDEFGHIJK', '中文']) assert.throws(() => Config({ tasks: { keyPrefix: bad } } as never), bad)
  for (const ok of ['A', 'Atl', 'X9', 'ABCDEFGHIJ']) assert.equal(keyPrefixOf(Config({ tasks: { keyPrefix: ok } } as never)), ok)
  assert.throws(() => Config({ approval: { defaultTier: 'yolo' } } as never))
})

test('F013-CODE-007：keyPrefixOf 读到不合规的值（绕过 schema 写进 volatile 引用）按缺省，并打一行日志带读到的值', () => {
  const warns: string[] = []
  const bad = { tasks: { keyPrefix: { get: () => '1x' } } } as never
  assert.equal(keyPrefixOf(bad, m => { warns.push(m) }), DEFAULT_KEY_PREFIX)
  assert.equal(warns.length, 1)
  assert.match(warns[0] ?? '', /"1x"/u)
  assert.equal(keyPrefixOf(Config({ tasks: { keyPrefix: 'WEB' } } as never), m => { warns.push(m) }), 'WEB')
  assert.equal(keyPrefixOf(Config({}), m => { warns.push(m) }), DEFAULT_KEY_PREFIX)
  assert.equal(warns.length, 1, '合规与未设置不打日志')
})

test('F035：DEFAULT_CARRIER_PATTERN 与 parseComboRef 结论一致（空 / 纯空白另算「用原生缺省」）', () => {
  const samples = [
    'codex/cli-login/gpt-5-codex/medium', 'codex//gpt-5-codex/', 'claude-code/cli-login/claude-sonnet-4-5/high', 'a/b/c/d',
    'opencode//openai%2Fgpt-5/', 'x/%E4%B8%AD/m/', 'codex/c/m', 'codex/c/m/e/f', '/c/m/e', 'codex/c//e', '随便写的', 'a/b/c/%ZZ', 'a/b%/c/d', 'a/b/c/d/',
  ]
  for (const ref of samples) assert.equal(DEFAULT_CARRIER_PATTERN.test(ref), parseComboRef(ref) !== undefined, ref)
  for (const blank of ['', ' ', '\t']) assert.ok(DEFAULT_CARRIER_PATTERN.test(blank), JSON.stringify(blank))
})

test('F035-CODE-002：百分号转义的接受集合与 decodeURIComponent 逐一一致（单 / 双字节穷举，三 / 四字节抽样）', () => {
  const hex = (n: number): string => `%${n.toString(16).padStart(2, '0').toUpperCase()}`
  const agree = (escape: string): void => {
    const ref = `codex//m${escape}/`
    assert.equal(DEFAULT_CARRIER_PATTERN.test(ref), parseComboRef(ref) !== undefined, escape)
    assert.equal(DEFAULT_CARRIER_PATTERN.test(ref.toLowerCase()), parseComboRef(ref.toLowerCase()) !== undefined, escape.toLowerCase())
  }
  for (let a = 0; a < 256; a++) {
    agree(hex(a))
    for (let b = 0; b < 256; b++) agree(hex(a) + hex(b))
  }
  // 三 / 四字节：每个首字节配续字节边界值与非续字节，覆盖过长编码（E0 80、F0 80）、代理区（ED A0）与越界（F4 90）。
  const edges = [0x00, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xff]
  for (let lead = 0xe0; lead <= 0xff; lead++) {
    for (const x of edges) for (const y of edges) {
      agree(hex(lead) + hex(x) + hex(y))
      for (const z of edges) agree(hex(lead) + hex(x) + hex(y) + hex(z))
    }
  }
  assert.throws(() => Config({ coordinator: { defaultCarrier: 'codex//%FF/' } } as never), '检视方反例：非法 UTF-8 写入前即拒')
})

function fakeLlm(chunks: readonly unknown[]): LlmLike & { seen: unknown[] } {
  const seen: unknown[] = []
  return {
    seen,
    listProviders: () => [{ id: 'deepseek' }],
    listModels: async () => [{ id: 'deepseek-v4' }, { id: 'deepseek-v4-flash' }],
    stream: options => { seen.push(options); return (async function* () { for (const c of chunks) yield c as never })() },
  }
}

test('nativeCarrierOf：路由 = provider × model；缺省路由取 agentDefaultModel；只收 recommend 的 tool-call 块；error 结束抛错；没有 llm → 不可用', async () => {
  const args = { action: 'done', reason: 'r' }
  const llm = fakeLlm([
    { type: 'block-end', index: 0, block: { type: 'text', text: '先想想' } },
    { type: 'block-end', index: 1, block: { type: 'tool-call', id: 't1', name: 'recommend', arguments: JSON.stringify(args) } },
    { type: 'block-end', index: 2, block: { type: 'tool-call', id: 't2', name: 'recommend', arguments: '{"action":"next_member"}' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const carrier = nativeCarrierOf({ llm: () => llm, defaultModel: () => ({ currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-v4' }) }) })
  assert.equal(carrier.available?.(), true)
  assert.deepEqual(await carrier.routes(), { routes: [{ provider: 'deepseek', model: 'deepseek-v4' }, { provider: 'deepseek', model: 'deepseek-v4-flash' }], unlisted: [] })
  assert.deepEqual(await carrier.defaultRoute(), { provider: 'deepseek', model: 'deepseek-v4' })
  const out = await carrier.recommend({ route: { provider: 'deepseek', model: 'deepseek-v4' }, system: 's', prompt: 'p', tool: RECOMMEND_TOOL, signal: new AbortController().signal })
  assert.deepEqual(out, { toolArgs: args }, '取第一次 recommend 调用')
  const sent = llm.seen[0] as { tools: { name: string; parameters: unknown }[]; system: string; messages: { role: string; content: { text: string }[] }[] }
  assert.deepEqual(sent.tools.map(t => t.name), ['recommend'], '只带 recommend 一个工具')
  assert.deepEqual(sent.tools[0]!.parameters, RECOMMEND_TOOL.inputSchema)
  assert.deepEqual([sent.system, sent.messages[0]!.role, sent.messages[0]!.content[0]!.text], ['s', 'user', 'p'])

  const silent = nativeCarrierOf({ llm: () => fakeLlm([{ type: 'finish', reason: { kind: 'stop' } }]), defaultModel: () => undefined })
  assert.deepEqual(await silent.recommend({ route: { provider: 'd', model: 'm' }, system: '', prompt: '', tool: RECOMMEND_TOOL, signal: new AbortController().signal }), {})
  assert.equal(await silent.defaultRoute(), undefined, '没有缺省模型设置 → 没有缺省路由')
  const broken = nativeCarrierOf({ llm: () => fakeLlm([{ type: 'finish', reason: { kind: 'error', message: '401' } }]), defaultModel: () => undefined })
  await assert.rejects(broken.recommend({ route: { provider: 'd', model: 'm' }, system: '', prompt: '', tool: RECOMMEND_TOOL, signal: new AbortController().signal }), /401/u)

  const absent = nativeCarrierOf({ llm: () => undefined, defaultModel: () => undefined })
  assert.equal(absent.available?.(), false)
  assert.deepEqual(await absent.routes(), { routes: [], unlisted: [] })
})

test('F005-CODE-025 / 029：nativeCarrierOf 某个 provider 列模型出错 → 其余 provider 的路由照常列出，出错的记为「未列出」，不静默当成「没有这个模型」', async () => {
  const llm = {
    ...fakeLlm([]),
    listProviders: () => [{ id: 'deepseek' }, { id: 'broken' }],
    listModels: async (id: string) => { if (id === 'broken') throw new Error('503'); return [{ id: 'deepseek-v4' }] },
  }
  const carrier = nativeCarrierOf({ llm: () => llm, defaultModel: () => undefined })
  assert.deepEqual(await carrier.routes(), { routes: [{ provider: 'deepseek', model: 'deepseek-v4' }], unlisted: ['broken'] })
})

type Svc = Record<string, (input: unknown) => Promise<unknown>>

async function boot(options: { config?: Record<string, unknown> } = {}) {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  const executors = new FakeExecutors()
  for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
  domain.ctx.set('orkestExecutors', executors)
  domain.ctx.set('orkestRuntimes', executors)
  domain.ctx.set('sessionPersistence', { async open() { return { async read() { return { events: [] } }, async close() {} } } })
  await domain.ctx.plugin(CoreStorage)
  await domain.ctx.plugin(await import(LIB.href), { workspace: '/repo', ...options.config })
  let coordinator: Svc | undefined
  for (let i = 0; i < 300 && coordinator === undefined; i++) { coordinator = domain.ctx.get('orkestCoordinator') as Svc | undefined; if (coordinator === undefined) await new Promise(r => setTimeout(r, 10)) }
  if (coordinator === undefined) { await domain.dispose(); await tmp.cleanup(); assert.fail('orkestCoordinator 服务没有注册') }
  const tasks = domain.ctx.get('orkestTasks') as Svc
  // F033 FR-010：Remote 激活即注册，Core 启动完成前统一 not_ready——等到放行再用。
  for (let i = 0; i < 300 && !Array.isArray(await tasks.listTasks!({})); i++) await new Promise(r => setTimeout(r, 10))
  const { room } = await tasks.createTask!({ goal: 'g', idempotencyKey: 'k' }) as { room: { room_id: string } }
  const ask = (key: string) => coordinator!.askCoordinator!({ roomId: room.room_id, reason: 'user_asked', idempotencyKey: key }) as Promise<{ outcome: string; failure_reason?: string; carrier_combo_ref: string }>
  return { coordinator, ask, close: async () => { await domain.dispose(); await tmp.cleanup() } }
}

test('没有 ctx.llm：core-service 照常装载、orkestCoordinator 在；解析到 dsh 原生的协调调用落 failed(llm_unavailable)', async () => {
  const s = await boot()
  try {
    const call = await s.ask('a')
    assert.deepEqual([call.outcome, call.failure_reason], ['failed', 'llm_unavailable'])
    assert.match(call.carrier_combo_ref, /^dsh-native\//u)
  } finally { await s.close() }
})

test('协调载体缺省：组合配置生效（profile 承载的 Config）', async () => {
  const composed = await boot({ config: { coordinator: { defaultCarrier: 'codex/cli-login/gpt-5-codex/medium' } } })
  try {
    assert.equal((await composed.ask('a')).carrier_combo_ref, 'codex/cli-login/gpt-5-codex/medium')
  } finally { await composed.close() }
})
