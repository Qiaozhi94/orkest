/**
 * F015 T013：`orkestOutputs` / `orkestFacets` 写入服务（spec FR-008 / FR-009 / IR-003 / DR-002 / DR-003；design §4；AC-010）。
 *
 * 在真实 Cordis loader 上判定调用方（与 orkestCapabilities 同法：条目名 `cordis:<name>`）：
 * - 只有登记了对应 `output.kind` / `task.facet` 贡献的能力能写；没登记能力、kind 不在声明里、能力不兼容 → 拒绝；
 * - OutputRef 的 `target_ref` 必须带 `@<rev>`（持久引用，架构纪律四）；同一 `target_ref` 重复创建返回同一条；
 * - facet 的 owner 由 Core 填，按主键 upsert；Core 未就绪（存储不可用）→ not_ready。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type { Plugin } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { FacetEnvelope, KnownPluginCapability, OutputRef, OutputsRejection, PluginCapabilityDescriptor } from '@qiaozhi/orkest-contracts'
import { outputRefIdOf } from '@qiaozhi/orkest-core-domain'

import { OrkestCapabilities } from '../src/capabilities.ts'
import { OrkestFacets, OrkestOutputs } from '../src/outputs-service.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'

const CATALOG: readonly KnownPluginCapability[] = [
  { id: 'artifact', package: 'cordis:artifact', viewKey: 'resources', tab: '资源', installHint: '资源视图由 Artifact 提供，当前未安装' },
]
const DESCRIPTOR: PluginCapabilityDescriptor = {
  id: 'artifact', version: '0.1.0', owner_package: 'cordis:artifact', contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
  contributions: [{ name: 'resources', kind: 'task.view', required: true }, { name: 'artifact', kind: 'output.kind', required: true }, { name: 'artifact.count', kind: 'task.facet', required: false }],
}

type Svc = { orkestOutputs: OrkestOutputs; orkestFacets: OrkestFacets; orkestCapabilities: OrkestCapabilities }
const calls = new Map<string, (svc: Svc) => Promise<unknown>>()
const results = new Map<string, unknown>()

/** 激活后按 key 执行一段写入的测试插件（可选先登记能力）。 */
function plugin(key: string, register: PluginCapabilityDescriptor | undefined): Plugin.Object {
  return {
    inject: ['orkestCapabilities', 'orkestOutputs', 'orkestFacets'],
    apply(ctx: Context) {
      const svc = ctx as unknown as Svc
      if (register !== undefined) svc.orkestCapabilities.register(register)
      const run = calls.get(key)
      if (run !== undefined) void run(svc).then(r => { results.set(key, r) }, e => { results.set(key, e) })
    },
  }
}

async function harness(storeReady = true) {
  calls.clear(); results.clear()
  const f: CoreFixture = await coreFixture()
  const ctx = new Context()
  await ctx.plugin(Loader)
  const loader = (ctx as unknown as { loader: { builtins: Record<string, unknown>; create(o: object): Promise<string> } }).loader
  await ctx.plugin(OrkestCapabilities, { catalog: CATALOG })
  await ctx.plugin(OrkestOutputs, { store: () => (storeReady ? f.store : undefined), now: f.now })
  await ctx.plugin(OrkestFacets, { store: () => (storeReady ? f.store : undefined), now: f.now })
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 5)) }
  await settle()
  return { f, loader, settle, close: async () => { await ctx.fiber.dispose(); await f.close() } }
}

const CREATE = { kind: 'artifact', target_ref: 'artifact:art_x@2', title: 'plan.md', task_id: 'tsk_1', dispatch_id: 'dsp_1', source_path: 'docs/plan.md' }

test('登记了 output.kind 的能力能创建 OutputRef：owner 由 Core 判定、id 由 target_ref 派生；重复创建返回同一条', async () => {
  const h = await harness()
  try {
    calls.set('a', async svc => [await svc.orkestOutputs.create(CREATE), await svc.orkestOutputs.create({ ...CREATE, title: '改名不生效' })])
    h.loader.builtins.artifact = plugin('a', DESCRIPTOR)
    await h.loader.create({ name: 'cordis:artifact' })
    await h.settle()
    const [first, again] = results.get('a') as [OutputRef, OutputRef]
    assert.equal(first.id, outputRefIdOf('artifact:art_x@2'))
    assert.equal(first.owner_capability, 'artifact')
    assert.equal(first.source_path, 'docs/plan.md', 'F016：来源路径随 OutputRef 落盘（optional）')
    assert.deepEqual(again, first)
    assert.deepEqual(h.f.store.get('outputs', first.id), first)
  } finally { await h.close() }
})

test('拒绝：没登记能力（owner_mismatch）、kind 不在声明里（kind_not_registered）、浮动引用（floating_ref）', async () => {
  const h = await harness()
  try {
    calls.set('stranger', async svc => svc.orkestOutputs.create(CREATE))
    calls.set('a', async svc => [
      await svc.orkestOutputs.create({ ...CREATE, kind: 'evidence' }),
      await svc.orkestOutputs.create({ ...CREATE, target_ref: 'artifact:art_x' }),
    ])
    h.loader.builtins.stranger = plugin('stranger', undefined)
    h.loader.builtins.artifact = plugin('a', DESCRIPTOR)
    await h.loader.create({ name: 'cordis:stranger' })
    await h.loader.create({ name: 'cordis:artifact' })
    await h.settle()
    assert.equal((results.get('stranger') as OutputsRejection).code, 'owner_mismatch')
    const [kind, floating] = results.get('a') as [OutputsRejection, OutputsRejection]
    assert.equal(kind.code, 'kind_not_registered')
    assert.equal(floating.code, 'floating_ref')
    assert.equal(h.f.store.list('outputs').length, 0)
  } finally { await h.close() }
})

test('契约版本不兼容的能力不能写（capability_unavailable）', async () => {
  const h = await harness()
  try {
    calls.set('a', async svc => svc.orkestOutputs.create(CREATE))
    h.loader.builtins.artifact = plugin('a', { ...DESCRIPTOR, contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION + 1 })
    await h.loader.create({ name: 'cordis:artifact' })
    await h.settle()
    assert.equal((results.get('a') as OutputsRejection).code, 'capability_unavailable')
  } finally { await h.close() }
})

test('facet：owner 由 Core 填，按主键 upsert（同主键只有一条、取最新）；未声明的 facet_kind 拒绝', async () => {
  const h = await harness()
  try {
    calls.set('a', async svc => [
      await svc.orkestFacets.upsert({ subject_kind: 'task', subject_id: 'tsk_1', facet_kind: 'artifact.count', schema_version: 1, state_ref: 'artifact:count:tsk_1', summary: '产出 1' }),
      await svc.orkestFacets.upsert({ subject_kind: 'task', subject_id: 'tsk_1', facet_kind: 'artifact.count', schema_version: 1, state_ref: 'artifact:count:tsk_1', summary: '产出 2' }),
      await svc.orkestFacets.upsert({ subject_kind: 'task', subject_id: 'tsk_1', facet_kind: 'other', schema_version: 1, state_ref: 'x' }),
    ])
    h.loader.builtins.artifact = plugin('a', DESCRIPTOR)
    await h.loader.create({ name: 'cordis:artifact' })
    await h.settle()
    const [one, two, bad] = results.get('a') as [FacetEnvelope, FacetEnvelope, OutputsRejection]
    assert.equal(one.owner_capability, 'artifact')
    assert.equal(two.id, one.id)
    assert.equal(h.f.store.list('facets').length, 1)
    assert.equal(h.f.store.get('facets', one.id)?.summary, '产出 2')
    assert.equal(bad.code, 'kind_not_registered')
  } finally { await h.close() }
})

test('Core 未就绪（存储不可用）：not_ready，不写', async () => {
  const h = await harness(false)
  try {
    calls.set('a', async svc => svc.orkestOutputs.create(CREATE))
    h.loader.builtins.artifact = plugin('a', DESCRIPTOR)
    await h.loader.create({ name: 'cordis:artifact' })
    await h.settle()
    assert.equal((results.get('a') as OutputsRejection).code, 'not_ready')
  } finally { await h.close() }
})
