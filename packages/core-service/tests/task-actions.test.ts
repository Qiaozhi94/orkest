/**
 * F016 T009（`IR-002`, `FR-012`, `AC-014`；design §4 `orkestActions`）——能力登记任务头动作。
 *
 * 登记在调用方的 effect 里（插件停用 / 卸载即撤销）；动作归属按调用方 fiber 所属能力判定（列出时现算：激活中尚不可用，激活完成后
 * 才出现），不是任何已登记且可用能力的 owner → 不列；能力停用后动作不再显示（DOC-009）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import type { Plugin } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { KnownPluginCapability, TaskActionDescriptor } from '@qiaozhi/orkest-contracts'

import { ActionRegistry, OrkestActions } from '../src/task-actions.ts'
import { OrkestCapabilities } from '../src/capabilities.ts'

const CATALOG: readonly KnownPluginCapability[] = [{ id: 'evidence', package: 'cordis:evidence', viewKey: 'acceptance', tab: '验收', installHint: 'x' }]
const ACTION: TaskActionDescriptor = { id: 'evidence.open', title: '验收', iconKey: 'check', viewKey: 'acceptance' }
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 5)) }

function plugin(register: boolean): Plugin.Object {
  return {
    inject: ['orkestCapabilities', 'orkestActions'],
    apply(ctx: Context) {
      const c = ctx as unknown as { orkestCapabilities: OrkestCapabilities; orkestActions: OrkestActions }
      if (register) c.orkestCapabilities.register({ id: 'evidence', version: '0.1.0', owner_package: 'cordis:evidence', contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION, contributions: [{ name: 'acceptance', kind: 'task.view', required: true }] })
      c.orkestActions.register([ACTION])
    },
  }
}

async function harness() {
  const ctx = new Context()
  await ctx.plugin(Loader)
  const loader = (ctx as unknown as { loader: { builtins: Record<string, unknown>; create(o: object): Promise<string>; update(id: string, o: object): Promise<void> } }).loader
  await ctx.plugin(OrkestCapabilities, { catalog: CATALOG, now: () => 'x' })
  const registry = new ActionRegistry()
  ;(ctx as unknown as { inject(d: readonly string[], fn: (inner: Context) => void): void }).inject(['orkestCapabilities'], inner => { inner.plugin(OrkestActions, { registry }) })
  await settle()
  const caps = ctx.get('orkestCapabilities') as unknown as OrkestCapabilities
  const list = () => registry.list(fiber => caps.ownerCapabilityOf(fiber))
  return { ctx, loader, list }
}

test('登记的能力激活后：动作出现并带能力 id；停用后消失', async () => {
  const h = await harness()
  try {
    h.loader.builtins.evidence = plugin(true)
    const id = await h.loader.create({ name: 'cordis:evidence' })
    await settle()
    assert.deepEqual(h.list(), [{ ...ACTION, capabilityId: 'evidence' }])
    await h.loader.update(id, { disabled: true })
    await settle()
    assert.deepEqual(h.list(), [])
  } finally { await h.ctx.fiber.dispose() }
})

test('不是已登记能力的 owner：动作不列', async () => {
  const h = await harness()
  try {
    h.loader.builtins.intruder = plugin(false)
    await h.loader.create({ name: 'cordis:intruder' })
    await settle()
    assert.deepEqual(h.list(), [])
  } finally { await h.ctx.fiber.dispose() }
})
