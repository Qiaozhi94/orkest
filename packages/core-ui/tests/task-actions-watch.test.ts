/**
 * F016 T009 / DOC-009（F016-CODE-050）——任务头的能力动作在能力可用性变化时重取：停在同一 tab 时停用 Evidence，「验收」按钮随之消失。
 * 失效信号与插件 tab 的 availability 同源（`subscribeCapabilityChanges` = 插件管理器变化 / 连接重置；`task.view` 座位登记变化）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { PluginCapabilityAvailability } from '@qiaozhi/orkest-contracts'
import type { TaskActionView } from '@qiaozhi/orkest-contracts/client'

import { capabilityFactsOf, createCapabilityListWatch, createTaskActionsWatch } from '../src/client/plugin-host.ts'

const ACCEPT: TaskActionView = { id: 'evidence.open', title: '验收', iconKey: 'check', viewKey: 'acceptance', capabilityId: 'evidence' }
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

function fakeHost() {
  const cap = new Set<() => void>()
  const slot = new Set<() => void>()
  return {
    host: {
      subscribeCapabilityChanges: (l: () => void) => { cap.add(l); return () => { cap.delete(l) } },
      subscribeSlot: (_s: string, l: () => void) => { slot.add(l); return () => { slot.delete(l) } },
    },
    fireCapability: () => { for (const l of cap) l() },
    fireSlot: () => { for (const l of slot) l() },
    listeners: () => cap.size + slot.size,
  }
}

test('能力可用性变化（插件管理器 / 连接重置）→ 重取动作：停用后「验收」消失', async () => {
  const h = fakeHost()
  let list: readonly TaskActionView[] = [ACCEPT]
  let calls = 0
  const watch = createTaskActionsWatch(h.host)
  watch.select({ actions: async () => { calls++; return list } }, 'task_1|acceptance')
  await tick()
  assert.deepEqual(watch.get(), [ACCEPT])
  list = []
  h.fireCapability()
  await tick()
  assert.deepEqual(watch.get(), [], '同一任务、同一 tab，停用后动作消失')
  list = [ACCEPT]
  h.fireSlot()
  await tick()
  assert.deepEqual(watch.get(), [ACCEPT], 'task.view 登记变化（插件重新挂上）也重取')
  assert.equal(calls, 3)
  watch.dispose()
  assert.equal(h.listeners(), 0, '释放后不再订阅')
})

test('同一 key 不重复查询；换任务 / tab 重取；先发后到的旧结果丢弃；失败按没有动作', async () => {
  const h = fakeHost()
  let calls = 0
  const resolvers: ((v: readonly TaskActionView[]) => void)[] = []
  const caps = { actions: () => { calls++; return new Promise<readonly TaskActionView[]>(resolve => { resolvers.push(resolve) }) } }
  const watch = createTaskActionsWatch(h.host)
  watch.select(caps, 'a')
  watch.select(caps, 'a')
  assert.equal(calls, 1)
  watch.select(caps, 'b')
  resolvers[1]?.([])
  resolvers[0]?.([ACCEPT])
  await tick()
  assert.deepEqual(watch.get(), [], '旧查询晚到不覆盖')
  watch.select({ actions: () => Promise.reject(new Error('down')) }, 'c')
  await tick()
  assert.deepEqual(watch.get(), [])
  watch.select(undefined, 'c')
  assert.deepEqual(watch.get(), [], '服务不在：没有动作')
  watch.dispose()
})

const avail = (id: string, state: PluginCapabilityAvailability['state'], detail?: string): PluginCapabilityAvailability =>
  ({ capability_id: id, state, observed_at: '2026-10-10T00:00:00.000Z', ...(detail === undefined ? {} : { detail }) })

test('F016-CODE-067：能力目录与任务头动作同一失效源——停在概览时停用 Evidence / Artifact，facet 注记与产出行可用性随之更新', async () => {
  const h = fakeHost()
  let list: readonly PluginCapabilityAvailability[] = [avail('evidence', 'available'), avail('artifact', 'available')]
  let calls = 0
  const watch = createCapabilityListWatch(h.host)
  assert.equal(watch.get(), undefined, '还没读到：状态未知')
  watch.select({ list: async () => { calls++; return list } }, 'task_1|overview')
  await tick()
  assert.deepEqual(capabilityFactsOf(watch.get()).states, { evidence: 'available', artifact: 'available' })
  list = [avail('evidence', 'absent'), avail('artifact', 'blocked', '依赖缺失：x')]
  h.fireCapability()
  await tick()
  const facts = capabilityFactsOf(watch.get())
  assert.deepEqual(facts.states, { evidence: 'absent', artifact: 'blocked' }, '同一任务、同一 tab：停用后 facet 注记按新状态')
  assert.deepEqual(facts.artifact, { state: 'blocked', reason: '依赖缺失：x' }, '产出行的 Artifact 可用性随之更新')
  list = [avail('evidence', 'available')]
  h.fireSlot()
  await tick()
  assert.deepEqual(capabilityFactsOf(watch.get()).artifact, { state: 'absent', reason: '当前未安装' }, 'task.view 登记变化也重取；目录里没有 = 未安装')
  assert.equal(calls, 3)
  watch.select({ list: () => Promise.reject(new Error('down')) }, 'task_1|room')
  await tick()
  assert.deepEqual(capabilityFactsOf(watch.get()), { artifact: { state: 'absent', reason: '状态未知' }, states: {} }, '读取失败：状态未知')
  watch.dispose()
  assert.equal(h.listeners(), 0, '释放后不再订阅')
})

test('F016-CODE-067 / 080 接线（结构）：工作面的能力状态取自 createCapabilityListWatch（不再是只在切任务 / tab 时跑的一次性 list()），并随任务与 tab select', () => {
  const wb = readFileSync(new URL('../src/client/workbench.tsx', import.meta.url), 'utf8')
  assert.match(wb, /createCapabilityListWatch\(surface\.host\)/u)
  assert.match(wb, /capabilityFactsOf\(capabilityList\)/u)
  // F016-CODE-080：没有这一行 watch 永不 select，产出行的 Artifact 一律「状态未知」；须随任务与 tab 重选。
  assert.match(wb, /useEffect\(\(\) => \{ capabilityWatch\.select\(capabilities, `\$\{selected\?\.taskId \?\? ''\}\|\$\{tab\}`\) \}, \[capabilityWatch, capabilities, selected\?\.taskId, tab\]\)/u)
  assert.doesNotMatch(wb, /capabilities\?\.list\(\)/u, '不得在 effect 里直接 list()（停在同一 tab 时不会重取）')
})
