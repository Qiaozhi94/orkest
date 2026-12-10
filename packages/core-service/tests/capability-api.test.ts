/**
 * F016 T040（`IR-003`, `IR-004`, `IR-007`；design §4「能力入口的载体」）——插件专用 Cordis 服务 `orkestCapabilityApi`。
 *
 * 能力入口（能力推荐、补附、结果记录、验收上报、Core 读接口）不挂浏览器 Remote 门面（防浏览器冒充能力），只经这个服务；
 * 调用方身份按 `orkestCapabilities` 的登记判定：调用方 fiber 所属 loader 条目 = 某个已登记且可用能力的 owner，Core 收到的
 * `capabilityId` 取自登记、不取自入参；不满足 → `capability_unsupported`。Core 未就绪 → 门控的拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import type { Plugin } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { KnownPluginCapability } from '@qiaozhi/orkest-contracts'

import { OrkestCapabilities } from '../src/capabilities.ts'
import { OrkestCapabilityApi } from '../src/capability-api.ts'
import { CoreGate } from '../src/gate.ts'
import type { CoreFacade } from '../src/wiring.ts'

const CATALOG: readonly KnownPluginCapability[] = [{ id: 'evidence', package: 'cordis:evidence', viewKey: 'acceptance', tab: '验收', installHint: 'x' }]
type Api = OrkestCapabilityApi

async function harness(ready = true, extra: Record<string, unknown> = {}) {
  const ctx = new Context()
  await ctx.plugin(Loader)
  const loader = (ctx as unknown as { loader: { builtins: Record<string, unknown>; create(o: object): Promise<string> } }).loader
  await ctx.plugin(OrkestCapabilities, { catalog: CATALOG, now: () => '2026-10-09T08:00:00.000Z' })
  const calls: unknown[] = []
  const gate = new CoreGate()
  const facade = {
    dispatch: {
      capability: {
        proposeForCapability: async (input: unknown) => { calls.push(input); return { dispatch_id: 'dsp_x' } },
        reportAcceptance: async (input: unknown) => { calls.push(input); return { id: 'acr_x' } },
      },
    },
    ...extra,
  } as unknown as CoreFacade
  if (ready) gate.open(facade)
  ;(ctx as unknown as { inject(d: readonly string[], fn: (inner: Context) => void): void }).inject(['orkestCapabilities'], inner => { inner.plugin(OrkestCapabilityApi, { gate }) })
  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 5)) }
  await settle()
  return { ctx, loader, calls, settle, dispose: () => ctx.fiber.dispose() }
}

/**
 * 激活时登记（可选）；激活完成后（真实插件都是响应事件时调用——激活过程中 fiber 尚未 active、能力还不可用）经
 * orkestCapabilityApi 发起一次能力推荐，结果放进 `out`。
 */
function plugin(out: unknown[], register: boolean): Plugin.Object {
  return {
    inject: ['orkestCapabilities', 'orkestCapabilityApi'],
    apply(ctx: Context) {
      const c = ctx as unknown as { orkestCapabilities: OrkestCapabilities; orkestCapabilityApi: Api }
      if (register) {
        c.orkestCapabilities.register({
          id: 'evidence', version: '0.1.0', owner_package: 'cordis:evidence', contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
          contributions: [{ name: 'view', kind: 'task.view', required: true }],
        })
      }
      setTimeout(() => { void c.orkestCapabilityApi.proposeForCapability({ requestId: 'r1', roomId: 'rom', behavior: 'implement', instruction: 'i' }).then(r => { out.push(r) }) }, 20)
    },
  }
}

test('已登记、可用的能力：Core 收到的 capabilityId 取自登记', async () => {
  const h = await harness()
  try {
    const out: unknown[] = []
    h.loader.builtins.evidence = plugin(out, true)
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.deepEqual(out, [{ dispatch_id: 'dsp_x' }])
    assert.equal((h.calls[0] as { capabilityId: string }).capabilityId, 'evidence')
  } finally { await h.dispose() }
})

test('没有登记的插件：capability_unsupported，Core 不被调用', async () => {
  const h = await harness()
  try {
    const out: unknown[] = []
    h.loader.builtins.intruder = plugin(out, false)
    await h.loader.create({ name: 'cordis:intruder' })
    await h.settle()
    assert.equal((out[0] as { code?: string }).code, 'capability_unsupported')
    assert.equal(h.calls.length, 0)
  } finally { await h.dispose() }
})

test('F016-CODE-001 artifactDispatchOf：按任务从 OutputRef 查 revision 回执所指派工；别的任务 / 无派工 / 派工不属该任务 → undefined；未登记 → capability_unsupported', async () => {
  const { capabilityReadsOf } = await import('../src/capability-reads.ts')
  const outputs = [
    { id: 'out_1', task_id: 'tsk_1', dispatch_id: 'dsp_impl', kind: 'artifact', target_ref: 'artifact:art_a@1', title: 't', owner_capability: 'artifact', created_at: 'x' },
    { id: 'out_2', task_id: 'tsk_1', kind: 'artifact', target_ref: 'artifact:art_b@1', title: 't', owner_capability: 'artifact', created_at: 'x' },
    { id: 'out_3', task_id: 'tsk_1', dispatch_id: 'dsp_foreign', kind: 'artifact', target_ref: 'artifact:art_c@1', title: 't', owner_capability: 'artifact', created_at: 'x' },
  ]
  // F011：派工的任务归属按有效任务（Room 现属任务）判，夹具带上 Room。
  const dispatches = [{ dispatch_id: 'dsp_impl', room_id: 'rom_1', task_id: 'tsk_1' }, { dispatch_id: 'dsp_foreign', room_id: 'rom_2', task_id: 'tsk_2' }]
  const rooms = [{ room_id: 'rom_1', task_id: 'tsk_1' }, { room_id: 'rom_2', task_id: 'tsk_2' }]
  const tables: Record<string, readonly { readonly id?: string; readonly dispatch_id?: string; readonly room_id?: string }[]> = { outputs, dispatches, rooms }
  const store = {
    list: (t: string) => tables[t] ?? [],
    get: (t: string, id: string) => (tables[t] ?? []).find(r => (t === 'dispatches' ? r.dispatch_id : t === 'rooms' ? r.room_id : r.id) === id),
  }
  const h = await harness(true, { capabilityReads: capabilityReadsOf({ store: store as never, readSessionEvents: async () => [] }) })
  try {
    const ask = (register: boolean, name: string) => {
      const out: unknown[] = []
      h.loader.builtins[name] = {
        inject: ['orkestCapabilities', 'orkestCapabilityApi'],
        apply(ctx: Context) {
          const c = ctx as unknown as { orkestCapabilities: OrkestCapabilities; orkestCapabilityApi: Api }
          if (register) {
            c.orkestCapabilities.register({
              id: 'evidence', version: '0.1.0', owner_package: 'cordis:evidence', contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
              contributions: [{ name: 'view', kind: 'task.view', required: true }],
            })
          }
          setTimeout(() => {
            const api = c.orkestCapabilityApi
            void Promise.all([
              api.artifactDispatchOf('artifact:art_a@1', 'tsk_1'), api.artifactDispatchOf('artifact:art_a@1', 'tsk_2'),
              api.artifactDispatchOf('artifact:art_b@1', 'tsk_1'), api.artifactDispatchOf('artifact:art_c@1', 'tsk_1'), api.artifactDispatchOf('artifact:art_z@1', 'tsk_1'),
            ]).then(r => { out.push(...r) }, (e: unknown) => { out.push(e) })
          }, 20)
        },
      }
      return out
    }
    const own = ask(true, 'evidence')
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.deepEqual(own, ['dsp_impl', undefined, undefined, undefined, undefined])
    const intruder = ask(false, 'intruder')
    await h.loader.create({ name: 'cordis:intruder' })
    await h.settle()
    assert.equal((intruder[0] as { code?: string }).code, 'capability_unsupported')
  } finally { await h.dispose() }
})

test('Core 未就绪：返回门控的拒绝（not_ready）', async () => {
  const h = await harness(false)
  try {
    const out: unknown[] = []
    h.loader.builtins.evidence = plugin(out, true)
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.equal((out[0] as { code?: string }).code, 'not_ready')
  } finally { await h.dispose() }
})

test('orkestPolicies：插件经 Cordis 代理登记 policy 生效；插件停用即撤销（T008 补 Cordis 层用例）', async () => {
  const { OrkestPolicies, PolicyRegistry } = await import('../src/policies.ts')
  const ctx = new Context()
  await ctx.plugin(Loader)
  const loader = (ctx as unknown as { loader: { builtins: Record<string, unknown>; create(o: object): Promise<string>; update(id: string, o: object): Promise<void> } }).loader
  const registry = new PolicyRegistry({ capabilityState: () => 'available' })
  await ctx.plugin(OrkestPolicies, { registry })
  loader.builtins.evidence = { inject: ['orkestPolicies'], apply(c: Context) { (c as unknown as { orkestPolicies: { register(f: unknown): () => void } }).orkestPolicies.register(() => ({ ok: false, code: 'x', text: 'no' })) } }
  const id = await loader.create({ name: 'cordis:evidence' })
  for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 5))
  try {
    assert.ok(registry.check !== undefined, '登记生效')
    await loader.update(id, { disabled: true })
    for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 5))
    assert.equal(registry.check, undefined, '插件停用 → 登记撤销')
  } finally { await ctx.fiber.dispose() }
})

/** 登记能力后上报必需贡献失败（能力 → blocked），激活完成后再发起一次能力推荐。 */
function blockedPlugin(out: unknown[]): Plugin.Object {
  return {
    inject: ['orkestCapabilities', 'orkestCapabilityApi'],
    apply(ctx: Context) {
      const c = ctx as unknown as { orkestCapabilities: OrkestCapabilities; orkestCapabilityApi: Api }
      const reg = c.orkestCapabilities.register({
        id: 'evidence', version: '0.1.0', owner_package: 'cordis:evidence', contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
        contributions: [{ name: 'view', kind: 'task.view', required: true }],
      })
      if (reg.ok) reg.reportContribution('view', { ok: false, reason: '视图注册失败' })
      setTimeout(() => { void c.orkestCapabilityApi.proposeForCapability({ requestId: 'r1', roomId: 'rom', behavior: 'implement', instruction: 'i' }).then(r => { out.push(r) }) }, 20)
    },
  }
}

test('F016-CODE-045：已登记但不可用的能力（必需贡献失败 → blocked）：capability_unsupported，Core 不被调用', async () => {
  const h = await harness()
  try {
    const out: unknown[] = []
    h.loader.builtins.evidence = blockedPlugin(out)
    await h.loader.create({ name: 'cordis:evidence' })
    await h.settle()
    assert.equal((out[0] as { code?: string }).code, 'capability_unsupported', JSON.stringify(out))
    assert.equal(h.calls.length, 0)
  } finally { await h.dispose() }
})

test('F016-CODE-041：orkestPolicies 按登记方身份生效——非能力插件的 policy 不施加；能力 blocked 后它的 policy 也不施加', async () => {
  const { OrkestPolicies, PolicyRegistry } = await import('../src/policies.ts')
  const ctx = new Context()
  await ctx.plugin(Loader)
  const loader = (ctx as unknown as { loader: { builtins: Record<string, unknown>; create(o: object): Promise<string> } }).loader
  await ctx.plugin(OrkestCapabilities, { catalog: CATALOG, now: () => '2026-10-09T08:00:00.000Z' })
  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 5)) }
  await settle()
  const caps = () => ctx.get('orkestCapabilities' as never) as OrkestCapabilities | undefined
  const registry = new PolicyRegistry({ capabilityState: () => 'available', ownerCapabilityOf: fiber => caps()?.ownerCapabilityOf(fiber) })
  await ctx.plugin(OrkestPolicies, { registry })
  const denyAll = () => ({ ok: false as const, code: 'x', text: 'no' })
  let report: ((name: string, r: { ok: false; reason: string }) => void) | undefined
  loader.builtins.intruder = { inject: ['orkestPolicies'], apply(c: Context) { (c as unknown as { orkestPolicies: { register(f: unknown): () => void } }).orkestPolicies.register(denyAll) } }
  loader.builtins.evidence = {
    inject: ['orkestCapabilities', 'orkestPolicies'],
    apply(c: Context) {
      const reg = (c as unknown as { orkestCapabilities: OrkestCapabilities }).orkestCapabilities.register({
        id: 'evidence', version: '0.1.0', owner_package: 'cordis:evidence', contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
        contributions: [{ name: 'view', kind: 'task.view', required: true }],
      })
      if (reg.ok) report = (name, r) => { reg.reportContribution(name, r) }
      ;(c as unknown as { orkestPolicies: { register(f: unknown): () => void } }).orkestPolicies.register(denyAll)
    },
  }
  try {
    await loader.create({ name: 'cordis:intruder' })
    await settle()
    assert.equal(registry.check, undefined, '非能力插件登记的 policy 不施加')
    await loader.create({ name: 'cordis:evidence' })
    await settle()
    const input = { point: 'confirm' as const, behavior: 'implement' as const, comboRef: 'codex/cli-login/m/medium', executorId: 'codex' }
    const checkOf = (r: typeof registry) => r.check // 每次现取（getter），避免 TS 把前面断言的 undefined 收窄到这里
    const verdict = checkOf(registry)?.(input)
    assert.ok(verdict !== undefined && !verdict.ok, '可用能力的 policy 施加')
    report?.('view', { ok: false, reason: '视图注册失败' })
    assert.equal(registry.check, undefined, '能力 blocked → 它的 policy 不再施加')
  } finally { await ctx.fiber.dispose() }
})
