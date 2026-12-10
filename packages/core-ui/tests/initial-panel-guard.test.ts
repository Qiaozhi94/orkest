/**
 * BUG-20261007004：加载初期守住主区——dsh 的初始会话恢复（ui-workspace 读 localStorage `dsh.sessions.current` 或挑最近工作区）
 * 会在 Orkest 选中工作面之后调 `layout.selectPanel(null)`，把主区切回 dsh 会话页。守卫在工作面出现过之后、时限之内，
 * 遇到不是用户经竖栏选的「回到会话页」就要求切回工作面；用户经竖栏选过任一项后不再干预。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createInitialPanelGuard, INITIAL_PANEL_GUARD_MS } from '../src/client/rail-model.ts'
import { ORKEST_PANEL_KEY } from '../src/client/panel-key.ts'

const clock = () => { let t = 0; return { now: () => t, advance: (ms: number) => { t += ms } } }

test('工作面出现前的 null（上游初始值）不处理；工作面出现过之后被切成 null → 切回，时限内每次都切回', () => {
  const c = clock()
  const g = createInitialPanelGuard(c.now)
  assert.equal(g.observe(null), false, '初始 null：还没轮到守卫')
  assert.equal(g.observe(ORKEST_PANEL_KEY), false)
  c.advance(1200)
  assert.equal(g.observe(null), true, 'dsh 恢复会话把主区切走 → 切回')
  assert.equal(g.observe(ORKEST_PANEL_KEY), false)
  c.advance(800)
  assert.equal(g.observe(null), true, '同一次加载里再被切一次（先恢复保存的会话、再选工作区）也切回')
})

test('用户经竖栏选过任一项（包括「会话」）之后不再干预', () => {
  const c = clock()
  const g = createInitialPanelGuard(c.now)
  g.observe(ORKEST_PANEL_KEY)
  g.userSelected()
  assert.equal(g.observe(null), false, '用户点了「会话」：尊重')
  const h = createInitialPanelGuard(c.now)
  h.observe(ORKEST_PANEL_KEY)
  h.userSelected()
  assert.equal(h.observe('plugins'), false)
  assert.equal(h.observe(null), false)
})

test('超过时限后不再干预；切到别的插件面板不算「回到会话页」', () => {
  const c = clock()
  const g = createInitialPanelGuard(c.now)
  g.observe(ORKEST_PANEL_KEY)
  assert.equal(g.observe('some-plugin'), false)
  c.advance(INITIAL_PANEL_GUARD_MS + 1)
  assert.equal(g.observe(null), false)
})
