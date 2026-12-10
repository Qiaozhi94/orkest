/**
 * F047 T904 [TEST] 单测之一（`AC-004`、`FR-004`；#8；兼作 T006 的 verify）—— 逐模型深度目录、组合派生与确定性、派工按组合设定模型与深度、
 * 不在广告列表里的值不可用、带组合续接（续接回执不含 `configOptions`，靠 T018 的 `afterOpen` 采纳）。
 * 验收轨，只依据 spec FR-004 / AC-004 与 design §2 / §4 / §5 的公开约定，不读 F047 产品实现。
 *
 * 被测接口（完整表见 `support/agy-api.ts`）：`profile.ts` 的 `agyProfile(...)` 经 `probe()` / `runtimeInfo()`（`availableModels`、
 * `modelEfforts`，同 F040 IR-001）；`index.ts` 的 `createAgyAdapter({ runner, profileDir, userHome })` → `adapter.open(...)` /
 * `session.continue(prompt, { model, effort })`。组合变体用 core-service 现有的 `catalogOf` / `variantsOf`（每个模型先出「默认深度」变体、
 * 再按 CLI 顺序出各深度），组合引用用 contracts 的 `comboRefOf`。替身的模型目录与各模型深度见 `support/fake-agy.ts`（文件头写明了推定）。
 *
 * 验收轨补充假设：
 * 1. `availableModels` 是 `configOptions` 里 `model` 项的值（不带深度后缀），顺序同 CLI；没有深度项的模型在 `modelEfforts` 里**有键、
 *    `efforts` 为空数组**（读到了「没有深度」，区别于「没读到」的缺键）。
 * 2. 派工开会话时先模型后深度（executor-acp 现有顺序），值原样下发（不翻译成带后缀的 id）。
 * 3. UX-001 的模型**显示名**（「Gemini 4 Neon」）目前没有进组合显示名的通道（`comboLabelOf` 只用模型 id），本文件不断言，已在汇报里列出。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { comboRefOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { catalogOf, variantsOf } from '../../core-service/src/combo-facts-catalog.ts'
import type { IndexModule, ProfileModule } from './support/agy-api.ts'
import { AGY_MODELS, AGY_SESSION_ID, FakeAgyRunner, drain, load, waitFor } from './support/fake-agy.ts'

const temp = (tag: string): string => mkdtempSync(join(tmpdir(), `f047-${tag}-`))

function profileDir(): string {
  const dir = temp('prof')
  const gemini = join(dir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(dir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return dir
}

async function info() {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'T005', ['agyProfile'])
  const profile = agyProfile({ runner: new FakeAgyRunner(), profileDir: profileDir(), userHome: temp('home') })
  return profile.runtimeInfo(await profile.probe())
}

async function adapter() {
  const { createAgyAdapter } = await load<IndexModule>('index.ts', 'T006', ['createAgyAdapter'])
  const runner = new FakeAgyRunner()
  const handle = createAgyAdapter({ runner, profileDir: profileDir(), userHome: temp('home') })
  return { runner, handle }
}

const configSets = (proc: { requests(m: string): { params?: Record<string, unknown> }[] }) =>
  proc.requests('session/set_config_option').map(r => [r.params?.['configId'], r.params?.['value']] as const)

test('FR-004：模型目录取 configOptions 的 model 值，逐模型读出各自的深度；无深度的模型 efforts 为空', async () => {
  const i = await info()
  assert.equal(i.state, 'online', i.reason)
  assert.deepEqual(i.availableModels, AGY_MODELS.map(m => m.value))
  for (const m of AGY_MODELS) {
    assert.ok(i.modelEfforts !== undefined && Object.hasOwn(i.modelEfforts, m.value), `modelEfforts 有 ${m.value}`)
    assert.deepEqual(i.modelEfforts[m.value]?.efforts, m.efforts, `${m.value} 的深度 = CLI 对它广告的集合`)
  }
})

test('AC-004：不同模型深度集合不同时不生成不存在的组合；无深度的模型单列一个组合', async () => {
  const i = await info()
  const variants = variantsOf(catalogOf(i, i.availableModels ?? []))
  const has = (model: string, effort?: string): boolean => variants.some(v => v.model === model && v.effort === effort)
  assert.ok(has('gemini-4-neon', 'xhigh'))
  assert.equal(has('gemini-4-argon', 'xhigh'), false, 'argon 没有 xhigh')
  // F047-CODE-024：真实回执里是 gpt-oss-120b-medium（-medium 是模型名的一部分）且没有深度项（F047-QA006 证据）
  assert.deepEqual(variants.filter(v => v.model === 'gpt-oss-120b-medium'), [{ model: 'gpt-oss-120b-medium' }], '模型名带 -medium 的不被拆成深度：恰一个无深度组合')
  assert.equal(has('gpt-oss-120b-medium', 'medium'), false)
  assert.deepEqual(variants.filter(v => v.model === 'gemini-pro-orchestrator-neon'), [{ model: 'gemini-pro-orchestrator-neon' }], '无深度的模型恰一个组合')
  assert.equal(variants.length, AGY_MODELS.reduce((n, m) => n + 1 + m.efforts.length, 0))
})

test('#8：组合引用确定性派生（executor / config / model / effort），两次探测得到同一组引用', async () => {
  const refs = async (): Promise<string[]> => {
    const i = await info()
    return variantsOf(catalogOf(i, i.availableModels ?? [])).map(v => comboRefOf({ executorId: 'agy', model: v.model, ...(v.effort === undefined ? {} : { effort: v.effort }) }))
  }
  const a = await refs()
  assert.deepEqual(await refs(), a)
  assert.ok(a.includes('agy//gemini-4-neon/high'))
  assert.ok(a.includes('agy//gemini-pro-orchestrator-neon/'))
})

test('AC-004：派工按组合设定模型与深度（session/set_config_option，先模型后深度），之后才发首轮', async () => {
  const { runner, handle } = await adapter()
  const session = await handle.adapter.open({ executionId: 'e1', workspace: temp('ws'), prompt: 'hi', model: 'claude-opus-5-5', effort: 'medium' })
  const events = drain(session.events)
  await waitFor(() => runner.spawns[0]?.proc.requests('session/prompt').length === 1)
  const sets = configSets(runner.spawns[0]!.proc).filter(([id]) => id !== 'mode')
  assert.deepEqual(sets, [['model', 'claude-opus-5-5'], ['thought_level', 'medium']])
  assert.equal(events.some(e => e.kind === 'error'), false)
  await session.dispose()
})

test('AC-004：模型或深度不在 agy 广告的列表里 → 该组合不可用并写明原因，不发首轮、不下发该值', async () => {
  for (const [model, effort, why] of [['gemini-9-ultra', undefined, /gemini-9-ultra/u], ['gemini-4-argon', 'xhigh', /xhigh/u]] as const) {
    const { runner, handle } = await adapter()
    const session = await handle.adapter.open({ executionId: 'e2', workspace: temp('ws'), prompt: 'hi', model, ...(effort === undefined ? {} : { effort }) })
    const events = drain(session.events)
    await waitFor(() => events.some(e => e.kind === 'error'))
    const error = events.find(e => e.kind === 'error') as Extract<ExecutorEvent, { kind: 'error' }>
    assert.match(error.message, /不支持/u)
    assert.match(error.message, why)
    const proc = runner.spawns[0]!.proc
    assert.equal(proc.requests('session/prompt').length, 0)
    assert.equal(configSets(proc).some(([, v]) => v === (effort ?? model)), false, '没广告的值不下发')
    await session.dispose()
  }
})

test('AC-004：续派按轮换组合；不在列表的深度当场 unsupported', async () => {
  const { runner, handle } = await adapter()
  const session = await handle.adapter.open({ executionId: 'e3', workspace: temp('ws'), prompt: 'hi' })
  const events = drain(session.events)
  const proc = runner.spawns[0]!.proc
  const completed = (n: number) => waitFor(() => events.filter(e => e.kind === 'turn_completed').length >= n)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await completed(1)
  await session.continue('again', { model: 'gemini-4-argon', effort: 'low' })
  await waitFor(() => proc.requests('session/prompt').length === 2)
  assert.deepEqual(configSets(proc).filter(([id]) => id !== 'mode').slice(-2), [['model', 'gemini-4-argon'], ['thought_level', 'low']])
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await completed(2)
  await assert.rejects(session.continue('more', { effort: 'xhigh' }), (e: { code?: string }) => e.code === 'unsupported')
  await session.dispose()
})

test('DQ-003 / T018：带组合续接——session/resume 回执不含 configOptions，经 afterOpen 采纳后照样设模型与深度、发首轮（不报 unsupported）', async () => {
  const { runner, handle } = await adapter()
  // 深度取与替身起始深度（high）不同的 low：executor-acp 对「已是当前值」的项不发 set，同值会让 set 序列断言失真（轨 B 2026-11-23 修）
  const session = await handle.adapter.open({ executionId: 'e4', workspace: temp('ws'), prompt: 'what was the codeword?', resumeSessionId: AGY_SESSION_ID, model: 'claude-sonnet-5-5', effort: 'low' })
  const events = drain(session.events)
  const proc = runner.spawns[0]!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1 || events.some(e => e.kind === 'error'))
  assert.deepEqual(events.filter(e => e.kind === 'error'), [])
  assert.equal(proc.requests('session/resume').length, 1, 'resume 优先')
  assert.deepEqual(configSets(proc).filter(([id]) => id !== 'mode'), [['model', 'claude-sonnet-5-5'], ['thought_level', 'low']])
  await session.dispose()
})
