/**
 * F011-CODE-012 —— 归档 dsh 会话后回选工作面：只在主区被清空（activePanel 为 null）时选回；用户主动导航（经 Orkest 的选面入口，
 * 或主区已被换成别的面板）即取消；重复归档只保留最后一轮。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createArchiveKeeper } from '../src/client/archive-keeper.ts'

function harness(initial: string | null) {
  let panel: string | null = initial
  const timers: { at: number; fn: () => void; live: boolean }[] = []
  let selects = 0
  const keeper = createArchiveKeeper({
    ownKey: 'orkest', delays: [100, 500, 1500],
    select: () => { selects += 1; panel = 'orkest' },
    activePanel: () => panel,
    setTimer: (fn, ms) => { const t = { at: ms, fn, live: true }; timers.push(t); return t },
    clearTimer: t => { (t as { live: boolean }).live = false },
  })
  return {
    keeper, get selects() { return selects }, setPanel(p: string | null) { panel = p },
    run(upTo: number) { for (const t of timers.filter(x => x.live && x.at <= upTo)) { t.live = false; t.fn() } },
  }
}

test('主区被清空（null）才选回；还在工作台上时不动', () => {
  const h = harness('orkest')
  h.keeper.schedule(h.keeper.begin())
  h.run(100)
  assert.equal(h.selects, 0)
  h.setPanel(null) // 上游在归档快照传播后清空主区
  h.run(500)
  assert.equal(h.selects, 1)
})

test('用户在 200ms 打开插件页：主区已是别的面板 → 不抢回，且后续回调都取消', () => {
  const h = harness('orkest')
  h.keeper.schedule(h.keeper.begin())
  h.run(100)
  h.setPanel('plugins')
  h.run(500)
  h.setPanel(null)
  h.run(1500)
  assert.equal(h.selects, 0)
})

test('经 Orkest 入口主动导航（cancel）后，即使主区为 null 也不选回', () => {
  const h = harness('orkest')
  h.keeper.schedule(h.keeper.begin())
  h.keeper.cancel()
  h.setPanel(null)
  h.run(1500)
  assert.equal(h.selects, 0)
})

test('重复归档只保留最后一轮回调', () => {
  const h = harness(null)
  h.keeper.schedule(h.keeper.begin())
  h.keeper.schedule(h.keeper.begin())
  h.run(100)
  assert.equal(h.selects, 1)
})

test('F011-CODE-012（Round 2）：归档请求在途时用户已导航（cancel）——旧请求返回凭过期票据安排，不回选', () => {
  const h = harness('orkest')
  const ticket = h.keeper.begin()
  h.keeper.cancel() // 用户在归档返回前「在 dsh 会话页打开」
  h.setPanel(null)
  h.keeper.schedule(ticket)
  h.run(1500)
  assert.equal(h.selects, 0)
})

test('F011-CODE-012（Round 2）：票据未过期照常回选；插件卸载（dispose）后一律不再回选', () => {
  const h = harness(null)
  h.keeper.schedule(h.keeper.begin())
  h.run(100)
  assert.equal(h.selects, 1)
  const g = harness('orkest')
  const ticket = g.keeper.begin()
  g.keeper.dispose()
  g.setPanel(null)
  g.keeper.schedule(ticket)
  g.keeper.schedule(g.keeper.begin())
  g.run(1500)
  assert.equal(g.selects, 0)
})
