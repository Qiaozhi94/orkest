/**
 * F009 T024 / NFR-002 / AC-011 — 降级与刷新：
 * - 插件状态的失效通知：`plugin-manager/changed`（经 remote 事件转发）与 `connection/reset` 任一到来都通知订阅者；卸载后退订两路；
 * - 协调服务缺席：需要执行器的动作置灰并写「协调服务未就绪」，界面内动作（派工 / 取消编辑）不受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createCapabilityInvalidation, createPluginTabWatch } from '../src/client/plugin-host.ts'
import { actionStateOf, COORDINATOR_UNAVAILABLE } from '../src/client/views/task/action-state.ts'

test('失效通知：两路事件都触发订阅者；dispose 退订上游', () => {
  const offs: string[] = []
  const handlers: Record<string, () => void> = {}
  const inv = createCapabilityInvalidation({
    onRemote: (event, fn) => { handlers[`remote:${event}`] = fn; return () => { offs.push(`remote:${event}`) } },
    onLocal: (event, fn) => { handlers[`local:${event}`] = fn; return () => { offs.push(`local:${event}`) } },
  })
  let n = 0
  inv.subscribe(() => { n++ })
  handlers['remote:plugin-manager/changed']?.()
  handlers['local:connection/reset']?.()
  assert.equal(n, 2)
  inv.dispose()
  assert.deepEqual(offs.sort(), ['local:connection/reset', 'remote:plugin-manager/changed'])
})

test('协调服务缺席：执行器动作置灰并写原因；界面内动作照常', () => {
  assert.deepEqual(actionStateOf({ action: { kind: 'confirm', dispatchId: 'D' } }, false, false), { disabled: true, title: COORDINATOR_UNAVAILABLE })
  assert.deepEqual(actionStateOf({ local: () => {} }, false, false), { disabled: false })
  assert.deepEqual(actionStateOf({ action: { kind: 'reject', dispatchId: 'D' } }, true, false), { disabled: false })
  assert.deepEqual(actionStateOf({ action: { kind: 'reject', dispatchId: 'D' } }, true, true), { disabled: true })
  assert.equal(COORDINATOR_UNAVAILABLE, '协调服务未就绪')
})

test('F009-CODE-007：插件 tab 互切重新查询；task.view 条目变化（在页卸载）通知重算并刷新；读取失败进 error 态；丢弃过期结果', async () => {
  const slotListeners = new Set<() => void>()
  const capListeners = new Set<() => void>()
  const host = {
    subscribeSlot: (slot: string, fn: () => void) => { assert.equal(slot, 'task.view'); slotListeners.add(fn); return () => { slotListeners.delete(fn) } },
    subscribeCapabilityChanges: (fn: () => void) => { capListeners.add(fn); return () => { capListeners.delete(fn) } },
  }
  const calls: number[] = []
  let fail = false
  const caps = { list: async () => { calls.push(calls.length); if (fail) throw new Error('socket closed'); return [] } }
  const w = createPluginTabWatch(host)
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  w.select('acceptance', caps)
  assert.equal(w.get().query.status, 'loading')
  await flush()
  assert.equal(w.get().query.status, 'ready')
  w.select('resources', caps)
  await flush()
  assert.equal(calls.length, 2, '验收 → 资源互切重新查询')
  const v0 = w.get().slotVersion
  for (const l of slotListeners) l()
  await flush()
  assert.equal(w.get().slotVersion, v0 + 1, 'task.view 变化让界面重算 viewRegistered')
  assert.equal(calls.length, 3, 'task.view 变化同时刷新 availability')
  fail = true
  for (const l of capListeners) l()
  await flush()
  assert.deepEqual(w.get().query, { status: 'error', message: 'socket closed' })
  // 过期结果丢弃：先发的慢请求晚到，不覆盖后发的结果
  let resolveSlow!: (v: never[]) => void
  const slow = { list: () => new Promise<never[]>(r => { resolveSlow = r }) }
  w.select('acceptance', slow)
  fail = false
  w.select('resources', caps)
  await flush()
  resolveSlow([{ capability_id: 'stale' } as never])
  await flush()
  assert.deepEqual(w.get().query, { status: 'ready', list: [] })
  w.select(undefined, caps)
  assert.equal(w.get().query.status, 'idle')
  w.dispose()
  assert.equal(slotListeners.size + capListeners.size, 0)
})

test('F009-CODE-016：在飞时再次点击（或另一处同意图按钮）不复位按钮、不清掉错误；只有本次请求的结果改本地态', async () => {
  const { runBarAction } = await import('../src/client/views/task/action-state.ts')
  const ui: string[] = []
  const bar = { setBusy: (b: boolean) => { ui.push(`busy:${b}`) }, setLast: (l: unknown) => { ui.push(l === undefined ? 'last:clear' : 'last:set') } }
  let release!: () => void
  let flying = false
  const runner = {
    inFlight: () => flying,
    run: async () => { if (flying) return { kind: 'busy' as const }; flying = true; await new Promise<void>(r => { release = r }); flying = false; return { kind: 'transport' as const, text: 'x' } },
  }
  const action = { kind: 'confirm' as const, dispatchId: 'D' }
  const first = runBarAction(runner, 'card:D', action, bar)
  assert.deepEqual(ui, ['busy:true'])
  await runBarAction(runner, 'card:D', action, bar)
  assert.deepEqual(ui, ['busy:true'], '在飞的第二次点击什么都不改')
  // 竞态（另一处同意图按钮在预检之后抢先）：run 返回 busy——只撤销本按钮自己置的「处理中」，不清掉已显示的错误
  const other: string[] = []
  const racing = { inFlight: () => false, run: async () => ({ kind: 'busy' as const }) }
  await runBarAction(racing, 'card:D', action, { setBusy: b => { other.push(`busy:${b}`) }, setLast: () => { other.push('last') } })
  assert.deepEqual(other, ['busy:true', 'busy:false'])
  release()
  await first
  assert.deepEqual(ui, ['busy:true', 'last:set', 'busy:false'])
})

test('F009-CODE-010：协调服务缺席——卡片照常呈现（RoomView 是实时推送），有执行器动作的动作区写「协调服务未就绪」、按钮置灰；纯界面动作的行不写', async () => {
  const { coordinatorNoticeOf } = await import('../src/client/views/task/action-state.ts')
  const confirm = { action: { kind: 'confirm' as const, dispatchId: 'D' } }
  const compose = { local: () => {} }
  assert.equal(coordinatorNoticeOf([confirm, compose], false), COORDINATOR_UNAVAILABLE)
  assert.deepEqual(actionStateOf(confirm, false, false), { disabled: true, title: COORDINATOR_UNAVAILABLE })
  assert.equal(coordinatorNoticeOf([compose], false), undefined)
  assert.equal(coordinatorNoticeOf([confirm], true), undefined)
})
