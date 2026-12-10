/**
 * F009 T010 / FR-010 / IR-002 / AC-006 — `orkestCapabilities` 在真实 Cordis loader 上的判定（design §4）。
 *
 * 测试插件以 loader builtins 注入（条目名 `cordis:<name>`，与上游 plugin-inventory 的测试同法），目录按条目名改写。
 * 覆盖：停用、等依赖、import 失败、重复条目、未登记、owner 不符、契约不符、必需 / 可选贡献失败、插件 dispose 后登记撤销、
 * 子插件 fiber 经 `locate` 上溯到父条目。子插件的登记随子插件 dispose 撤销——若实现改用构造时闭包捕获的 ctx，
 * 清理会绑到 Core 自己、这条用例变红（Round 2 DOC-026 的反例）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import type { Plugin } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { KnownPluginCapability, PluginCapabilityDescriptor, PluginCapabilityRegistration, PluginCapabilityRejection } from '@qiaozhi/orkest-contracts'

import { OrkestCapabilities } from '../src/capabilities.ts'

const CATALOG: readonly KnownPluginCapability[] = [
  { id: 'evidence', package: 'cordis:evidence', viewKey: 'acceptance', tab: '验收', installHint: '验收视图由 Evidence 提供，当前未安装' },
  { id: 'artifact', package: 'cordis:artifact', viewKey: 'resources', tab: '资源', installHint: '资源视图由 Artifact 提供，当前未安装' },
]

const descriptor = (id: string, owner: string, over: Partial<PluginCapabilityDescriptor> = {}): PluginCapabilityDescriptor => ({
  id, version: '0.1.0', owner_package: owner, contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
  contributions: [{ name: 'view', kind: 'task.view', required: true }, { name: 'facet', kind: 'task.facet', required: true }, { name: 'outline', kind: 'task.view', required: false }],
  ...over,
})

type Caps = OrkestCapabilities
type Reg = PluginCapabilityRegistration | PluginCapabilityRejection
const handles = new Map<string, Reg>()

/** 激活即登记的测试插件。 */
function registering(key: string, desc: () => PluginCapabilityDescriptor): Plugin.Object {
  return { inject: ['orkestCapabilities'], apply(ctx: Context) { handles.set(key, (ctx as unknown as { orkestCapabilities: Caps }).orkestCapabilities.register(desc())) } }
}

async function harness(catalog: readonly KnownPluginCapability[] = CATALOG) {
  handles.clear()
  const ctx = new Context()
  await ctx.plugin(Loader)
  const loader = (ctx as unknown as { loader: { builtins: Record<string, unknown>; create(o: object): Promise<string>; update(id: string, o: object): Promise<void>; remove(id: string): void } }).loader
  await ctx.plugin(OrkestCapabilities, { catalog, now: () => '2026-09-26T08:00:00.000Z' })
  let caps: Caps | undefined
  for (let i = 0; i < 200 && caps === undefined; i++) { caps = ctx.get('orkestCapabilities') as Caps | undefined; if (caps === undefined) await new Promise(r => setTimeout(r, 5)) }
  assert.ok(caps, 'orkestCapabilities 未就绪')
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 5)) }
  return { ctx, loader, caps, settle, dispose: () => ctx.fiber.dispose() }
}

const state = (caps: Caps, id: string) => { const a = caps.availability(id); return [a.state, a.reason_code, a.detail] }

test('没有条目 → absent；list() 覆盖目录全部能力', async () => {
  const h = await harness()
  try {
    assert.deepEqual(state(h.caps, 'evidence'), ['absent', 'not_installed', undefined])
    assert.deepEqual(h.caps.list().map(a => a.capability_id), ['evidence', 'artifact'])
  } finally { await h.dispose() }
})

test('激活并登记 → available；未登记的激活插件 → blocked(not_registered)', async () => {
  const h = await harness()
  try {
    h.loader.builtins.evidence = registering('evidence', () => descriptor('evidence', 'cordis:evidence'))
    h.loader.builtins.artifact = (() => {}) as Plugin.Function
    await h.loader.create({ name: 'cordis:evidence' })
    await h.loader.create({ name: 'cordis:artifact' })
    await h.settle()
    assert.equal((handles.get('evidence') as PluginCapabilityRegistration).ok, true)
    assert.deepEqual(state(h.caps, 'evidence'), ['available', undefined, undefined])
    assert.deepEqual(state(h.caps, 'artifact'), ['blocked', 'not_registered', undefined])
  } finally { await h.dispose() }
})

test('条目停用 → blocked(disabled)；插件 dispose 时登记撤销（重新启用前不会残留旧登记）', async () => {
  const h = await harness()
  try {
    h.loader.builtins.evidence = registering('evidence', () => descriptor('evidence', 'cordis:evidence'))
    const id = await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['available', undefined, undefined])
    await h.loader.update(id, { disabled: true })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['blocked', 'disabled', undefined])
    h.loader.builtins.evidence = (() => {}) as Plugin.Function
    await h.loader.update(id, { disabled: false })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['blocked', 'not_registered', undefined], '停用即 dispose，旧登记随之撤销，不会残留成 available')
  } finally { await h.dispose() }
})

test('等依赖 → blocked(waiting_dependency)，detail 给缺失的服务名', async () => {
  const h = await harness()
  try {
    h.loader.builtins.evidence = { inject: ['neverReady'], apply() {} } as Plugin.Object
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['blocked', 'waiting_dependency', 'neverReady'])
  } finally { await h.dispose() }
})

test('重复条目 → blocked(duplicate_entry)', async () => {
  const h = await harness()
  try {
    h.loader.builtins.evidence = (() => {}) as Plugin.Function
    await h.loader.create({ name: 'cordis:evidence' })
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence')[0], 'blocked')
    assert.deepEqual(state(h.caps, 'evidence')[1], 'duplicate_entry')
  } finally { await h.dispose() }
})

test('模块 import 失败：条目留存（镜像版 loader）→ failed(load_failed)；条目被回滚（npm 发布版 1.0.3）→ absent，不误判可用', async () => {
  const missing = '@qiaozhi/orkest-evidence-does-not-exist'
  const h = await harness([{ ...CATALOG[0]!, package: missing }])
  try {
    // 同为 1.0.3：镜像源码 import 失败只写日志、条目留在树里且没有 fiber；npm 发布版让 create() 拒绝并回滚条目（design §9 残余风险）。
    await h.loader.create({ name: missing }).catch(() => undefined)
    await h.settle()
    const kept = [...(h.ctx as unknown as { loader: { entries(): Iterable<{ options: { name: string } }> } }).loader.entries()].some(e => e.options.name === missing)
    assert.deepEqual(state(h.caps, 'evidence'), kept ? ['failed', 'load_failed', undefined] : ['absent', 'not_installed', undefined])
  } finally { await h.dispose() }
})

test('owner 不符 → 拒绝登记（owner_mismatch），能力仍判 not_registered', async () => {
  const h = await harness()
  try {
    h.loader.builtins.impostor = registering('impostor', () => descriptor('evidence', 'cordis:evidence'))
    h.loader.builtins.evidence = (() => {}) as Plugin.Function
    await h.loader.create({ name: 'cordis:impostor' })
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    const out = handles.get('impostor') as PluginCapabilityRejection
    assert.deepEqual([out.ok, out.code], [false, 'owner_mismatch'])
    assert.deepEqual(state(h.caps, 'evidence'), ['blocked', 'not_registered', undefined])
  } finally { await h.dispose() }
})

test('契约版本不符 → incompatible(contract_mismatch)', async () => {
  const h = await harness()
  try {
    h.loader.builtins.evidence = registering('evidence', () => descriptor('evidence', 'cordis:evidence', { contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION + 1 }))
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence').slice(0, 2), ['incompatible', 'contract_mismatch'])
  } finally { await h.dispose() }
})

test('经登记句柄上报：必需贡献失败 → blocked，恢复后 available；可选贡献失败 → degraded；未声明的名字忽略', async () => {
  const h = await harness()
  try {
    h.loader.builtins.evidence = registering('evidence', () => descriptor('evidence', 'cordis:evidence'))
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    const reg = handles.get('evidence') as PluginCapabilityRegistration
    reg.reportContribution('facet', { ok: false, reason: '注册被拒' })
    assert.deepEqual(state(h.caps, 'evidence'), ['blocked', 'required_contribution_failed', 'facet（注册被拒）'])
    reg.reportContribution('facet', { ok: true })
    reg.reportContribution('outline', { ok: false, reason: '渲染器缺失' })
    assert.deepEqual(state(h.caps, 'evidence'), ['degraded', 'optional_contribution_failed', 'outline（渲染器缺失）'])
    reg.reportContribution('outline', { ok: true })
    reg.reportContribution('no-such', { ok: false, reason: 'x' })
    assert.deepEqual(state(h.caps, 'evidence'), ['available', undefined, undefined])
  } finally { await h.dispose() }
})

test('子插件登记：owner 经 locate 上溯到父条目；子插件 dispose 后登记撤销（闭包 ctx 的实现在此变红）', async () => {
  const h = await harness()
  try {
    let child: { dispose(): Promise<void> } | undefined
    h.loader.builtins.evidence = {
      apply(ctx: Context) {
        child = ctx.plugin(registering('evidence-child', () => descriptor('evidence', 'cordis:evidence'))) as unknown as { dispose(): Promise<void> }
      },
    } as Plugin.Object
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.equal((handles.get('evidence-child') as PluginCapabilityRegistration).ok, true, '子插件 fiber 没有 entry，locate 上溯到父条目后 owner 相符')
    assert.deepEqual(state(h.caps, 'evidence'), ['available', undefined, undefined])
    await child?.dispose()
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['blocked', 'not_registered', undefined], '子插件 dispose → 登记撤销，父条目仍 ACTIVE')
  } finally { await h.dispose() }
})

test('F009-CODE-003：目录内的能力 id 只接受目录项 package 登记；他人抢登不覆盖真正的登记', async () => {
  const h = await harness()
  try {
    h.loader.builtins.evidence = registering('evidence', () => descriptor('evidence', 'cordis:evidence'))
    h.loader.builtins.other = registering('other', () => descriptor('evidence', 'cordis:other', { contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION + 1 }))
    await h.loader.create({ name: 'cordis:evidence' })
    const otherId = await h.loader.create({ name: 'cordis:other' })
    await h.settle()
    const out = handles.get('other') as PluginCapabilityRejection
    assert.deepEqual([out.ok, out.code], [false, 'owner_mismatch'], '自报 owner 与调用方条目一致，但 id 属于目录里的另一个 package')
    assert.deepEqual(state(h.caps, 'evidence'), ['available', undefined, undefined], '抢登被拒，evidence 仍 available')
    await h.loader.update(otherId, { disabled: true })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['available', undefined, undefined], '抢登者停用不影响 evidence')
  } finally { await h.dispose() }
})

test('F009-CODE-003：目录外的 id 先到先得，他人再登记 → already_registered；同一 owner 重复登记 = 替换，旧句柄失效', async () => {
  const cat: readonly KnownPluginCapability[] = [...CATALOG, { id: 'extra', package: 'cordis:extra', viewKey: 'extra', tab: '附加', installHint: 'x' }]
  const h = await harness(cat)
  try {
    const first: Reg[] = []
    h.loader.builtins.extra = { inject: ['orkestCapabilities'], apply(ctx: Context) {
      const caps = (ctx as unknown as { orkestCapabilities: Caps }).orkestCapabilities
      first.push(caps.register(descriptor('extra', 'cordis:extra')), caps.register(descriptor('extra', 'cordis:extra')))
    } } as Plugin.Object
    h.loader.builtins.squat = registering('squat', () => descriptor('free-id', 'cordis:squat'))
    h.loader.builtins.late = registering('late', () => descriptor('free-id', 'cordis:late'))
    await h.loader.create({ name: 'cordis:extra' })
    await h.loader.create({ name: 'cordis:squat' })
    await h.loader.create({ name: 'cordis:late' })
    await h.settle()
    assert.equal((handles.get('squat') as PluginCapabilityRegistration).ok, true)
    const late = handles.get('late') as PluginCapabilityRejection
    assert.deepEqual([late.ok, late.code], [false, 'already_registered'])
    const [old, cur] = first as [PluginCapabilityRegistration, PluginCapabilityRegistration]
    assert.deepEqual([old.ok, cur.ok], [true, true])
    // 真实语义：替换 = 新登记对象出表、旧对象出局；旧句柄写的是已出局的对象，影响不到现行登记（替换若改成就地复用旧对象，这里变红）。
    old.reportContribution('facet', { ok: false, reason: '旧句柄' })
    assert.deepEqual(state(h.caps, 'extra'), ['available', undefined, undefined], '旧句柄的上报落不到现行登记上')
    cur.reportContribution('facet', { ok: false, reason: '新句柄' })
    assert.deepEqual(state(h.caps, 'extra'), ['blocked', 'required_contribution_failed', 'facet（新句柄）'])
  } finally { await h.dispose() }
})

test('F009-CODE-022：update 重启插件的 dispose 间隙 → blocked(transitioning)，不误判 load_failed', async () => {
  const h = await harness()
  let release: () => void = () => {}
  const gate = new Promise<void>(r => { release = r })
  try {
    let hold = false
    h.loader.builtins.evidence = { inject: ['orkestCapabilities'], apply(ctx: Context) {
      handles.set('evidence', (ctx as unknown as { orkestCapabilities: Caps }).orkestCapabilities.register(descriptor('evidence', 'cordis:evidence')))
      ctx.effect(() => () => (hold ? gate : undefined))
    } } as Plugin.Object
    const id = await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['available', undefined, undefined])
    hold = true
    // cordis 4.0.5（F035）：只改 inject 不再重启插件，改 config 才原地重启（dispose 期间 fiber state=unloading）。
    const updating = h.loader.update(id, { config: { restart: 1 } })
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['blocked', 'transitioning', undefined])
    release()
    await updating
  } finally { release(); await h.dispose() }
})

test('F009-CODE-025：子插件先登记 → 父条目同 owner 替换 → 子插件 dispose，替换后的登记保留（effect 清理只删自己那份）', async () => {
  const h = await harness()
  try {
    let child: { dispose(): Promise<void> } | undefined
    let parentCaps: Caps | undefined
    h.loader.builtins.evidence = { inject: ['orkestCapabilities'], apply(ctx: Context) {
      parentCaps = (ctx as unknown as { orkestCapabilities: Caps }).orkestCapabilities
      child = ctx.plugin(registering('evidence-child', () => descriptor('evidence', 'cordis:evidence'))) as unknown as { dispose(): Promise<void> }
    } } as Plugin.Object
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.equal((handles.get('evidence-child') as PluginCapabilityRegistration).ok, true)
    // 父条目自己再登记一次（同 owner → 替换）
    const replaced = parentCaps!.register(descriptor('evidence', 'cordis:evidence')) as PluginCapabilityRegistration
    assert.equal(replaced.ok, true)
    await child?.dispose()
    await h.settle()
    assert.deepEqual(state(h.caps, 'evidence'), ['available', undefined, undefined], '子插件的清理不得删掉父条目替换后的登记')
    replaced.reportContribution('facet', { ok: false, reason: '父句柄' })
    assert.deepEqual(state(h.caps, 'evidence')[1], 'required_contribution_failed', '替换后的句柄仍然有效')
  } finally { await h.dispose() }
})
