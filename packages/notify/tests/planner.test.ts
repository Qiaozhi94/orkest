/**
 * F020 T007：Planner（spec FR-002 判定表、FR-003 冷却与合并；AC-002 / AC-003；design §5「Planner」「冷却与合并」）。
 *
 * 判定表六条各一例 + 三个边界（失焦可见 → 桌面、聚焦闲置 → 页内、页内关闭且聚焦 → 桌面）+ 多页面只投一个 + 冷却组：
 * 头条时刻固定 60 秒窗口、不随合并续期；头条页面离线或不再授权即结束该组、重新选页开新组；窗口过期开新组。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ACTIVE_WINDOW_MS, COOLDOWN_MS, DEFAULT_SETTINGS, PLAN_REASONS, groupIdsOf, plan } from '../src/index.ts'
import type { CooldownGroup, NotifyKind, NotifySettings, Occurrence, PageState } from '../src/index.ts'

const NOW = 1_800_000_000_000
const occ = (id = 'ntf_1', roomId = 'room_a', kind: NotifyKind = 'approval'): Occurrence => ({ id, roomId, kind })
const page = (pageId: string, p: Partial<PageState> = {}): PageState => ({
  pageId, visible: true, focused: false, lastActivityAt: NOW - 1000, desktop: 'granted', ...p,
})
const settings = (s: Partial<NotifySettings> = {}): NotifySettings => ({ ...DEFAULT_SETTINGS, ...s })
const EMPTY: ReadonlyMap<string, CooldownGroup> = new Map()

test('第 1 条：类型关闭 → disabled（即使正看着该 Room）', () => {
  const s = settings({ kinds: { ...DEFAULT_SETTINGS.kinds, decide: false } })
  const r = plan(occ('ntf_1', 'room_a', 'decide'), [page('p1', { focused: true, viewing: { roomId: 'room_a' } })], s, NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'disabled', reason: PLAN_REASONS.disabled })
  assert.equal(r.cooldown.size, 0)
})

test('第 2 条：聚焦 ∧ 活跃 ∧ 正显示该 Room → viewing', () => {
  const r = plan(occ(), [page('p1', { focused: true, viewing: { roomId: 'room_a' } })], settings(), NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'viewing', reason: PLAN_REASONS.viewing })
})

test('第 2 条不成立的变体：正显示该 Room 但不聚焦 / 闲置 / 看的是别的 Room', () => {
  const notFocused = plan(occ(), [page('p1', { viewing: { roomId: 'room_a' } })], settings(), NOW, EMPTY)
  assert.equal(notFocused.plan.delivery, 'desktop')
  const idle = plan(occ(), [page('p1', { focused: true, lastActivityAt: NOW - ACTIVE_WINDOW_MS - 1, viewing: { roomId: 'room_a' } })], settings(), NOW, EMPTY)
  assert.equal(idle.plan.delivery, 'in_app')
  const other = plan(occ(), [page('p1', { focused: true, viewing: { roomId: 'room_b' } })], settings(), NOW, EMPTY)
  assert.equal(other.plan.delivery, 'in_app')
  // 活跃的边界：恰好 180 秒仍算活跃。
  const edge = plan(occ(), [page('p1', { focused: true, lastActivityAt: NOW - ACTIVE_WINDOW_MS, viewing: { roomId: 'room_a' } })], settings(), NOW, EMPTY)
  assert.equal(edge.plan.delivery, 'viewing')
})

test('第 3 条：页内开 ∧ 有聚焦页面 → in_app 给最近操作的聚焦页（聚焦优先于桌面）', () => {
  const pages = [
    page('p1', { focused: true, lastActivityAt: NOW - 5000 }),
    page('p2', { focused: true, lastActivityAt: NOW - 1000 }),
    page('p3', { focused: false, lastActivityAt: NOW }),
  ]
  const r = plan(occ(), pages, settings(), NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'in_app', reason: PLAN_REASONS.inAppFocused, target: 'p2' })
  assert.equal(r.cooldown.size, 0, '页内提示不开冷却组')
})

test('第 4 条：桌面开 ∧ 有已授权页面 → desktop 给最近操作的已授权页，并开冷却组', () => {
  const pages = [
    page('p1', { visible: false, lastActivityAt: NOW - 100 }),
    page('p2', { visible: false, lastActivityAt: NOW - 50, desktop: 'denied' }),
    page('p3', { visible: false, lastActivityAt: NOW - 500 }),
  ]
  const r = plan(occ(), pages, settings(), NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'desktop', reason: PLAN_REASONS.desktop, target: 'p1' })
  assert.deepEqual(r.cooldown.get('room_a'), { headId: 'ntf_1', headAt: NOW, headPage: 'p1', mergedIds: [] })
})

test('第 5 条：桌面不可达 ∧ 页内开 ∧ 有可见页面 → in_app 给最近操作的可见页', () => {
  const pages = [
    page('p1', { visible: true, lastActivityAt: NOW - 9000, desktop: 'denied' }),
    page('p2', { visible: true, lastActivityAt: NOW - 3000, desktop: 'insecure' }),
    page('p3', { visible: false, lastActivityAt: NOW, desktop: 'default' }),
  ]
  const r = plan(occ(), pages, settings(), NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'in_app', reason: PLAN_REASONS.inAppVisible, target: 'p2' })
})

test('第 5 条：桌面开关关闭时，已授权页面也走页内（可见）', () => {
  const r = plan(occ(), [page('p1', { visible: true })], settings({ desktop: false }), NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'in_app', reason: PLAN_REASONS.inAppVisible, target: 'p1' })
})

test('第 6 条：没有页面 → unreachable（没有打开的页面）', () => {
  const r = plan(occ(), [], settings(), NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'unreachable', reason: PLAN_REASONS.noPages })
})

test('第 6 条：页面都隐藏且未授权 / 两个渠道都关 → unreachable（没有可达页面）', () => {
  const hidden = plan(occ(), [page('p1', { visible: false, desktop: 'default' })], settings(), NOW, EMPTY)
  assert.deepEqual(hidden.plan, { delivery: 'unreachable', reason: PLAN_REASONS.unreachable })
  const off = plan(occ(), [page('p1', { focused: true })], settings({ inApp: false, desktop: false }), NOW, EMPTY)
  assert.deepEqual(off.plan, { delivery: 'unreachable', reason: PLAN_REASONS.unreachable })
})

test('边界：窗口失焦但可见 → 桌面（不弹页内）', () => {
  const r = plan(occ(), [page('p1', { visible: true, focused: false })], settings(), NOW, EMPTY)
  assert.equal(r.plan.delivery, 'desktop')
  assert.equal(r.plan.target, 'p1')
})

test('边界：聚焦但闲置超过 3 分钟 → 页内（且不是 viewing，留作未读）', () => {
  const r = plan(occ(), [page('p1', { focused: true, lastActivityAt: NOW - 10 * 60_000, viewing: { roomId: 'room_a' } })], settings(), NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'in_app', reason: PLAN_REASONS.inAppFocused, target: 'p1' })
})

test('边界：页内关闭且聚焦 → 桌面（理由写明页内已关闭）', () => {
  const r = plan(occ(), [page('p1', { focused: true })], settings({ inApp: false }), NOW, EMPTY)
  assert.deepEqual(r.plan, { delivery: 'desktop', reason: PLAN_REASONS.desktopInAppOff, target: 'p1' })
})

test('多页面：一聚焦一后台 → 只投聚焦页；不会给出两个目标', () => {
  const pages = [page('bg', { visible: false, lastActivityAt: NOW }), page('fg', { focused: true, lastActivityAt: NOW - 60_000 })]
  const r = plan(occ(), pages, settings(), NOW, EMPTY)
  assert.equal(r.plan.delivery, 'in_app')
  assert.equal(r.plan.target, 'fg')
})

test('最近操作同刻时按 pageId 取，结果确定', () => {
  const pages = [page('pb', { visible: false, lastActivityAt: NOW }), page('pa', { visible: false, lastActivityAt: NOW })]
  assert.equal(plan(occ(), pages, settings(), NOW, EMPTY).plan.target, 'pa')
  assert.equal(plan(occ(), [...pages].reverse(), settings(), NOW, EMPTY).plan.target, 'pa')
})

// ---- 冷却与合并 ----

function chain(steps: readonly { readonly id: string; readonly at: number; readonly pages: readonly PageState[]; readonly room?: string }[]) {
  let cooldown: ReadonlyMap<string, CooldownGroup> = EMPTY
  return steps.map(s => {
    const r = plan(occ(s.id, s.room ?? 'room_a'), s.pages, settings(), s.at, cooldown)
    cooldown = r.cooldown
    return r
  })
}

test('同 Room 60 秒内的桌面通知合并到头条：mergedInto = headId、目标 = headPage；组里累计', () => {
  const bg = [page('p1', { visible: false }), page('p2', { visible: false, lastActivityAt: NOW - 50_000 })]
  const later = [page('p1', { visible: false, lastActivityAt: NOW - 90_000 }), page('p2', { visible: false, lastActivityAt: NOW })]
  const [a, b, c] = chain([
    { id: 'ntf_1', at: NOW, pages: bg },
    { id: 'ntf_2', at: NOW + 20_000, pages: later },
    { id: 'ntf_3', at: NOW + 40_000, pages: later },
  ])
  assert.equal(a?.plan.target, 'p1')
  assert.deepEqual(b?.plan, { delivery: 'desktop', reason: PLAN_REASONS.desktopMerged, target: 'p1', mergedInto: 'ntf_1' })
  assert.deepEqual(c?.plan, { delivery: 'desktop', reason: PLAN_REASONS.desktopMerged, target: 'p1', mergedInto: 'ntf_1' })
  const g = c?.cooldown.get('room_a')
  assert.deepEqual(g, { headId: 'ntf_1', headAt: NOW, headPage: 'p1', mergedIds: ['ntf_2', 'ntf_3'] })
  assert.deepEqual(groupIdsOf(g as CooldownGroup), ['ntf_1', 'ntf_2', 'ntf_3'])
})

test('窗口从头条时刻起固定 60 秒，不随合并续期；恰好 60 秒仍合并，超过即开新组', () => {
  const bg = [page('p1', { visible: false })]
  const [, b, c, d] = chain([
    { id: 'ntf_1', at: NOW, pages: bg },
    { id: 'ntf_2', at: NOW + 50_000, pages: bg },
    { id: 'ntf_3', at: NOW + COOLDOWN_MS, pages: bg },
    { id: 'ntf_4', at: NOW + COOLDOWN_MS + 1, pages: bg },
  ])
  assert.equal(b?.plan.mergedInto, 'ntf_1')
  assert.equal(c?.plan.mergedInto, 'ntf_1')
  assert.deepEqual(d?.plan, { delivery: 'desktop', reason: PLAN_REASONS.desktop, target: 'p1' })
  assert.deepEqual(d?.cooldown.get('room_a'), { headId: 'ntf_4', headAt: NOW + COOLDOWN_MS + 1, headPage: 'p1', mergedIds: [] })
})

test('头条页面离线 → 结束该组，本条重新选页并开新组', () => {
  const [, b] = chain([
    { id: 'ntf_1', at: NOW, pages: [page('p1', { visible: false })] },
    { id: 'ntf_2', at: NOW + 10_000, pages: [page('p2', { visible: false })] },
  ])
  assert.deepEqual(b?.plan, { delivery: 'desktop', reason: PLAN_REASONS.desktopRegrouped, target: 'p2' })
  assert.deepEqual(b?.cooldown.get('room_a'), { headId: 'ntf_2', headAt: NOW + 10_000, headPage: 'p2', mergedIds: [] })
})

test('头条页面仍在线但不再授权 → 结束该组，重新选页并开新组', () => {
  const [, b] = chain([
    { id: 'ntf_1', at: NOW, pages: [page('p1', { visible: false }), page('p2', { visible: false, lastActivityAt: NOW - 9000 })] },
    { id: 'ntf_2', at: NOW + 10_000, pages: [page('p1', { visible: false, desktop: 'unsupported' }), page('p2', { visible: false, lastActivityAt: NOW - 9000 })] },
  ])
  assert.equal(b?.plan.target, 'p2')
  assert.equal(b?.plan.mergedInto, undefined)
  assert.equal(b?.cooldown.get('room_a')?.headId, 'ntf_2')
})

test('冷却按 Room 分组：别的 Room 不合并', () => {
  const bg = [page('p1', { visible: false })]
  const [, b] = chain([
    { id: 'ntf_1', at: NOW, pages: bg },
    { id: 'ntf_2', at: NOW + 1000, pages: bg, room: 'room_b' },
  ])
  assert.equal(b?.plan.mergedInto, undefined)
  assert.equal(b?.plan.reason, PLAN_REASONS.desktop)
  assert.deepEqual([...(b?.cooldown.keys() ?? [])].sort(), ['room_a', 'room_b'])
})

test('窗口内但第 4 条不成立（有页面聚焦）→ 页内，不合并、不动冷却组', () => {
  let cooldown: ReadonlyMap<string, CooldownGroup> = plan(occ('ntf_1'), [page('p1', { visible: false })], settings(), NOW, EMPTY).cooldown
  const r = plan(occ('ntf_2'), [page('p1', { focused: true })], settings(), NOW + 5000, cooldown)
  assert.deepEqual(r.plan, { delivery: 'in_app', reason: PLAN_REASONS.inAppFocused, target: 'p1' })
  assert.deepEqual(r.cooldown.get('room_a'), cooldown.get('room_a'))
  cooldown = r.cooldown
  // 之后又失焦：仍在头条窗口内 → 合并。
  const again = plan(occ('ntf_3'), [page('p1', { visible: false })], settings(), NOW + 8000, cooldown)
  assert.equal(again.plan.mergedInto, 'ntf_1')
})

test('过期的冷却组被清掉（内存不随 Room 数无限增长）', () => {
  const c1 = plan(occ('ntf_1', 'room_old'), [page('p1', { visible: false })], settings(), NOW, EMPTY).cooldown
  const r = plan(occ('ntf_2', 'room_new'), [page('p1', { visible: false })], settings(), NOW + COOLDOWN_MS + 1, c1)
  assert.deepEqual([...r.cooldown.keys()], ['room_new'])
})

test('不改输入：冷却表与页面数组原样不动', () => {
  const pages = Object.freeze([Object.freeze(page('p1', { visible: false }))])
  const first = plan(occ('ntf_1'), pages, settings(), NOW, EMPTY)
  const snapshot = JSON.stringify([...first.cooldown])
  plan(occ('ntf_2'), pages, settings(), NOW + 1000, first.cooldown)
  assert.equal(JSON.stringify([...first.cooldown]), snapshot)
  assert.equal(EMPTY.size, 0)
})

test('理由都是中文人话且互不相同', () => {
  const values = Object.values(PLAN_REASONS)
  assert.equal(new Set(values).size, values.length)
  for (const v of values) assert.match(v, /[一-鿿]/)
})
