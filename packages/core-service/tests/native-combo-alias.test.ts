/**
 * F041 T003 / DR-002 / FR-001（design §3、DQ-006、F041-DOC-001 / 021）—— dsh 原生组合标识与旧载体引用的别名。
 *
 * - 新形态定死为 `comboRefOf({ executorId: 'dsh-native', model: '<provider>/<model>', effort })`（标准四段，model 段内的 `/` 按段编码）；
 *   `comboRefOf` / `parseComboRef` 往返不变；同名模型不同 provider 得到不同标识（#8）。
 * - 旧形态（F005 `nativeRefOf`：`dsh-native/<provider>/<model>/`，configId = provider）出现在 Room 载体覆盖与全局设置里：
 *   解析时按别名映射为新形态再查（旧引用 ↔ 新组合等价）；新写入一律新形态；已落盘的旧引用不改写（#7 / DR-002）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DSH_NATIVE_EXECUTOR_ID, comboRefOf, nativeComboRefOf, nativeRouteOf, normalizeNativeRef, parseComboRef } from '@qiaozhi/orkest-contracts'

import { CoordinatorService, nativeRefOf } from '../src/logic.ts'
import type { NativeCarrier, NativeRoute, Rejection } from '../src/logic.ts'
import { DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

const ROUTE: NativeRoute = { provider: 'deepseek', model: 'deepseek-v4' }
const LEGACY = 'dsh-native/deepseek/deepseek-v4/'
const NEW = 'dsh-native//deepseek%2Fdeepseek-v4/'

test('新形态：provider/model 进 model 段的标准四段；与 comboRefOf 同值；comboRefOf / parseComboRef 往返不变（含深度）', () => {
  assert.equal(DSH_NATIVE_EXECUTOR_ID, 'dsh-native')
  assert.equal(nativeRefOf(ROUTE), NEW)
  assert.equal(nativeComboRefOf(ROUTE), comboRefOf({ executorId: 'dsh-native', model: 'deepseek/deepseek-v4' }))
  for (const ref of [NEW, nativeComboRefOf({ ...ROUTE, effort: 'high' }), nativeComboRefOf({ provider: 'or', model: 'anthropic/claude-x', effort: 'low' })]) {
    const parsed = parseComboRef(ref)
    assert.ok(parsed, ref)
    assert.equal(comboRefOf(parsed), ref, `往返：${ref}`)
  }
  assert.deepEqual(nativeRouteOf(nativeComboRefOf({ provider: 'or', model: 'anthropic/claude-x', effort: 'low' })), { provider: 'or', model: 'anthropic/claude-x', effort: 'low' }, 'provider 取第一个 / 之前；模型 id 自带的 / 留在模型里')
})

test('同名模型不同 provider：标识不同（#8，不得合并）', () => {
  const a = nativeComboRefOf({ provider: 'a', model: 'm' })
  const b = nativeComboRefOf({ provider: 'b', model: 'm' })
  assert.notEqual(a, b)
  assert.notEqual(nativeComboRefOf({ provider: 'a', model: 'm', effort: 'high' }), nativeComboRefOf({ provider: 'b', model: 'm', effort: 'high' }))
})

test('旧引用 ↔ 新组合等价：别名归一到新形态；新形态与非原生引用原样；无路由的原生缺省引用原样', () => {
  assert.equal(normalizeNativeRef(LEGACY), NEW)
  assert.equal(normalizeNativeRef(NEW), NEW, '幂等')
  assert.deepEqual(nativeRouteOf(LEGACY), nativeRouteOf(NEW))
  assert.deepEqual(nativeRouteOf(NEW), { provider: 'deepseek', model: 'deepseek-v4' })
  assert.equal(normalizeNativeRef('codex/cli-login/gpt-5-codex/medium'), 'codex/cli-login/gpt-5-codex/medium')
  assert.equal(normalizeNativeRef('dsh-native//default/'), 'dsh-native//default/', '没有 provider 的原生缺省引用不是旧形态')
  assert.equal(nativeRouteOf('dsh-native//default/'), undefined)
  assert.equal(nativeRouteOf('codex/cli-login/gpt-5-codex/medium'), undefined)
  assert.equal(normalizeNativeRef('not a ref'), 'not a ref')
})

async function harness(opts: { defaultCarrier?: string } = {}) {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const routes: NativeRoute[] = []
  const carrier: NativeCarrier = {
    routes: async () => ({ routes: [ROUTE, { provider: 'other', model: 'deepseek-v4' }], unlisted: [] }),
    defaultRoute: async () => ROUTE,
    recommend: async input => { routes.push(input.route); return { toolArgs: { action: 'done', reason: 'r' } } },
  }
  const coordinator = new CoordinatorService({
    ...h.f, comboFacts: async () => DEFAULT_FACTS, executors: h.executors, llm: carrier,
    ...(opts.defaultCarrier === undefined ? {} : { defaultCarrier: () => opts.defaultCarrier }),
  }, h.dispatch)
  return { h, coordinator, routes }
}

const ok = <T>(r: T | Rejection): T => { assert.ok(!(typeof r === 'object' && r !== null && 'ok' in r), JSON.stringify(r)); return r as T }

test('协调载体清单只出新形态；同名模型两个 provider 各一项', async () => {
  const { h, coordinator } = await harness()
  try {
    const carriers = await coordinator.carriers()
    assert.ok(carriers.includes(NEW))
    assert.ok(!carriers.includes(LEGACY))
    assert.ok(carriers.includes(nativeComboRefOf({ provider: 'other', model: 'deepseek-v4' })))
  } finally { await h.f.close() }
})

test('已落盘的旧 Room 覆盖：按别名解析到同一路由，调用记录写新形态，Room 里的旧值不改写', async () => {
  const { h, coordinator, routes } = await harness()
  try {
    const room = h.f.store.get('rooms', h.room.room_id)!
    await h.f.store.put('rooms', { ...room, coordinator_combo_ref: LEGACY })
    const call = await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'legacy' })
    assert.ok(!('ok' in call), JSON.stringify(call))
    assert.deepEqual(routes, [ROUTE], '旧覆盖解析到同一 provider / 模型')
    assert.equal(call.carrier_combo_ref, NEW, '新写入（调用记录）一律新形态')
    assert.notEqual(call.outcome, 'failed', JSON.stringify(call))
    assert.equal(h.f.store.get('rooms', h.room.room_id)?.coordinator_combo_ref, LEGACY, '已落盘的旧引用不改写（#7）')
  } finally { await h.f.close() }
})

test('全局缺省载体是旧形态：同样按别名解析', async () => {
  const { h, coordinator, routes } = await harness({ defaultCarrier: LEGACY })
  try {
    const call = await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'default-legacy' })
    assert.ok(!('ok' in call))
    assert.deepEqual(routes, [ROUTE])
    assert.equal(call.carrier_combo_ref, NEW)
  } finally { await h.f.close() }
})

test('写 Room 覆盖：旧形态被接受并以新形态写入；旧形态指向清单里没有的模型仍拒 unknown_carrier', async () => {
  const { h, coordinator } = await harness()
  try {
    const room = ok(await coordinator.setRoomCarrier(h.room.room_id, LEGACY))
    assert.equal(room.coordinator_combo_ref, NEW)
    const refused = await coordinator.setRoomCarrier(h.room.room_id, 'dsh-native/deepseek/gone/')
    assert.ok('ok' in refused && refused.code === 'unknown_carrier', JSON.stringify(refused))
  } finally { await h.f.close() }
})

// F041 T009b（用户 2026-11-10 追加）：载体引用带深度段时，解析出的路由带深度、在清单里（清单按 provider / 模型比，深度不在清单维度上），
// 调用记录照写该引用；旧写法不带深度 → 路由不带深度（provider 缺省，行为不变）。
test('T009b：带深度的原生载体引用——在清单里、路由带深度交给 recommend；旧写法无深度不带', async () => {
  const withEffort = nativeComboRefOf({ provider: 'deepseek', model: 'deepseek-v4', effort: 'max' })
  const { h, coordinator, routes } = await harness({ defaultCarrier: withEffort })
  try {
    const call = await coordinator.askCoordinator(h.room.room_id, { reason: 'user_asked', idempotencyKey: 'effort' })
    assert.ok(!('ok' in call), JSON.stringify(call))
    assert.notEqual(call.outcome, 'failed', JSON.stringify(call))
    assert.equal(call.carrier_combo_ref, withEffort)
    assert.deepEqual(routes, [{ ...ROUTE, effort: 'max' }])
    const room = ok(await coordinator.setRoomCarrier(h.room.room_id, withEffort))
    assert.equal(room.coordinator_combo_ref, withEffort, '带深度的引用可写进 Room 覆盖（不判 unknown_carrier）')
  } finally { await h.f.close() }
  const legacy = await harness({ defaultCarrier: LEGACY })
  try {
    await legacy.coordinator.askCoordinator(legacy.h.room.room_id, { reason: 'user_asked', idempotencyKey: 'legacy-no-effort' })
    assert.deepEqual(legacy.routes, [ROUTE], '旧写法不带深度：路由里没有 effort')
  } finally { await legacy.h.f.close() }
})
