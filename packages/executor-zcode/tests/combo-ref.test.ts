/**
 * F008 FR-009 / AC-007 / 开发期决策 D1 —— zcode 组合只由「执行器 + 深度」构成：
 * 模型段是固定占位 `CLI_DEFAULT_MODEL`，`combo_ref` 走 F002 FR-010 的纯函数、不含模型、无随机量，用户改 zcode 默认模型前后相同；
 * 展示名带「当前默认模型：<名>」（读不到兜底「当前默认模型（未读到）」）；当前默认模型没有所选深度时，拉起之前以 `unsupported`
 * 同步拒绝（交付按 start_rejected 结算），原因带组合 ref、请求的深度、当前默认模型名，并写进日志。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLI_DEFAULT_MODEL, ExecutorServiceError, comboLabelOf, comboRefOf, parseComboRef } from '@qiaozhi/orkest-contracts'

import { harness } from './support/harness.ts'

function readState(modelId: string, label: string, levels: readonly string[]) {
  return () => ({
    modelCatalog: { available: [{ label: 'GLM-5.2', ref: { modelId: 'glm-5.2', providerId: 'bigmodel' } }, { label: 'GLM-4.7', ref: { modelId: 'glm-4.7', providerId: 'bigmodel' } }].map(e => (e.ref.modelId === modelId ? { ...e, label } : e)) },
    settings: { model: { current: { modelId, providerId: 'bigmodel' } }, thoughtLevel: { available: levels.map(value => ({ value, label: value })), defaultLevel: levels[0] } },
  })
}

async function infoWith(modelId: string, label: string, levels: readonly string[]) {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('workspace/readState', readState(modelId, label, levels)); proc.handlers.set('usage/stats', () => ({})) }
  const probe = await h.adapter.probe()
  return { h, info: await h.adapter.runtimeInfo(probe) }
}

test('combo_ref 只由执行器与深度派生：占位模型段、确定性、可逆', () => {
  const ref = comboRefOf({ executorId: 'zcode', model: CLI_DEFAULT_MODEL, effort: 'max' })
  assert.equal(ref, 'zcode//default/max')
  assert.equal(comboRefOf({ executorId: 'zcode', model: CLI_DEFAULT_MODEL, effort: 'max' }), ref, '同输入同输出（无随机量）')
  assert.deepEqual(parseComboRef(ref), { executorId: 'zcode', model: CLI_DEFAULT_MODEL, effort: 'max' })
})

test('用户把 zcode 默认模型从 glm-5.2 改成 glm-4.7：运行时信息给出的组合模型段不变（combo_ref 不变），只有展示名变', async () => {
  const before = await infoWith('glm-5.2', 'GLM-5.2', ['max', 'high', 'nothink'])
  const after = await infoWith('glm-4.7', 'GLM-4.7', ['enabled', 'disabled'])
  assert.deepEqual(before.info.availableModels, [CLI_DEFAULT_MODEL])
  assert.deepEqual(after.info.availableModels, [CLI_DEFAULT_MODEL])
  assert.equal(before.info.defaultModel, CLI_DEFAULT_MODEL)
  assert.equal(before.info.defaultModelLabel, 'GLM-5.2')
  assert.equal(after.info.defaultModelLabel, 'GLM-4.7')
  assert.deepEqual(before.info.modelEfforts, { [CLI_DEFAULT_MODEL]: { efforts: ['max', 'high', 'nothink'], defaultEffort: 'max' } })
  const refOf = (effort?: string) => comboRefOf({ executorId: 'zcode', model: CLI_DEFAULT_MODEL, ...(effort === undefined ? {} : { effort }) })
  assert.equal(refOf(), 'zcode//default/', '默认深度变体的 ref 换模型前后相同（路由偏好仍命中，#8）')
})

test('展示名：「zcode · 当前默认模型：GLM-5.2 · max」；读不到兜底「当前默认模型（未读到）」；其它执行器不受影响', () => {
  const input = { executorId: 'zcode', model: CLI_DEFAULT_MODEL, effort: 'max' }
  assert.equal(comboLabelOf(input, { adapter: 'zcode', cliDefaultModel: 'GLM-5.2' }), 'zcode · 当前默认模型：GLM-5.2 · max')
  assert.equal(comboLabelOf(input, { adapter: 'zcode' }), 'zcode · 当前默认模型（未读到） · max')
  assert.equal(comboLabelOf({ executorId: 'codex', model: 'gpt-5-codex' }, { adapter: 'Codex', cliDefaultModel: 'X' }), 'Codex · gpt-5-codex')
})

test('当前默认模型没有所选深度：拉起之前 unsupported（不拉起进程），原因含组合 ref、请求深度、当前默认模型名，并写进日志', async () => {
  const { h } = await infoWith('glm-4.7', 'GLM-4.7', ['enabled', 'disabled'])
  const before = h.runner.spawns.length
  const warned: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => { warned.push(args.map(String).join(' ')) }
  let error: unknown
  try {
    await h.adapter.open({ executionId: 'e', workspace: '/tmp/ws', prompt: 'x', model: CLI_DEFAULT_MODEL, effort: 'max' })
  } catch (e) {
    error = e
  } finally {
    console.warn = original
  }
  assert.ok(error instanceof ExecutorServiceError)
  assert.equal(error.code, 'unsupported')
  for (const part of ['zcode//default/max', '深度 max', 'GLM-4.7']) {
    assert.ok(error.message.includes(part), `原因缺「${part}」：${error.message}`)
    assert.ok(warned.some(w => w.includes(part)), `日志缺「${part}」`)
  }
  assert.equal(h.runner.spawns.length, before, '拒绝发生在拉起成员之前')
  // 档位里有的深度照常拉起。
  const ok = await h.adapter.open({ executionId: 'e2', workspace: '/tmp/ws', prompt: '', model: CLI_DEFAULT_MODEL, effort: 'enabled' })
  assert.equal(h.runner.spawns.length, before + 1)
  await ok.dispose()
})

test('F008-CODE-005：续派按轮设深度被拒，与拉起路径同口径——原因含组合 ref、请求深度、当前默认模型名，并写进日志；不下发 setThoughtLevel', async () => {
  const { h } = await infoWith('glm-4.7', 'GLM-4.7', ['enabled', 'disabled'])
  const session = await h.adapter.open({ executionId: 'e', workspace: '/tmp/ws', prompt: '', model: CLI_DEFAULT_MODEL, effort: 'enabled' })
  await new Promise(r => setTimeout(r, 30))
  const proc = h.runner.spawns.at(-1)!.proc
  const sentBefore = proc.requests('session/setThoughtLevel').length
  const warned: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => { warned.push(args.map(String).join(' ')) }
  let error: unknown
  try {
    await session.continue('next', { model: CLI_DEFAULT_MODEL, effort: 'max' })
  } catch (e) {
    error = e
  } finally {
    console.warn = original
  }
  assert.ok(error instanceof ExecutorServiceError && error.code === 'unsupported')
  for (const part of ['zcode//default/max', '深度 max', 'GLM-4.7']) {
    assert.ok(error.message.includes(part), `原因缺「${part}」：${error.message}`)
    assert.ok(warned.some(w => w.includes(part)), `日志缺「${part}」`)
  }
  assert.equal(proc.requests('session/setThoughtLevel').length, sentBefore)
  await session.dispose()
})
