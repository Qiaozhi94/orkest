/**
 * BUG-20261027001 —— 组合菜单的打开方向与过滤框位置：下方放不下就朝上开（dsh Menu 不翻转、只夹回视口，会压住过滤框）；
 * 过滤框按菜单对齐方式摆放、夹在视口内，宽度与列表最小宽度一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COMBO_LIST_CSS, FILTER_BOX_HEIGHT, FILTER_BOX_WIDTH, GAP, LIST_ROOM, VIEWPORT_MARGIN, filterBoxPlace, sideFor } from '../src/client/views/combo-picker/combo-picker-place.ts'

const at = (left: number, top: number, w = 90, h = 28) => ({ left, right: left + w, top, bottom: top + h })

test('朝哪边开：首选一侧够放就用它；不够且另一侧更宽裕时翻过去', () => {
  // 会话面新建页实测：视口高 900，触发键 top 565 / bottom 593，下方只剩约 260px。
  assert.equal(sideFor(at(1055, 565), 'bottom', 900), 'top', '新建页下方放不下 → 朝上')
  assert.equal(sideFor(at(1055, 100), 'bottom', 900), 'bottom', '下方够 → 照首选')
  assert.equal(sideFor(at(500, 860), 'top', 900), 'top', '输入框在底部、首选朝上 → 朝上')
  assert.equal(sideFor(at(500, 60), 'top', 900), 'bottom', '首选朝上但上方放不下、下方更宽 → 朝下')
  assert.equal(sideFor(at(500, 250), 'bottom', 600), 'bottom', '两边都不够、下方比上方宽 → 照首选')
  assert.equal(sideFor(at(500, 300), 'bottom', 600), 'top', '两边都不够、上方更宽 → 朝上')
})

test('首选一侧刚好够放（= LIST_ROOM）就不翻', () => {
  const used = GAP + FILTER_BOX_HEIGHT + GAP + VIEWPORT_MARGIN
  const top = 900 - used - LIST_ROOM - 28
  assert.equal(sideFor(at(500, top), 'bottom', 900), 'bottom')
  assert.equal(sideFor(at(500, top + 1), 'bottom', 900), 'top')
})

test('过滤框：贴在触发键朝菜单的一侧；align=end 右对齐触发键，start 左对齐；夹在视口内', () => {
  const trig = at(1055, 565)
  assert.deepEqual(filterBoxPlace(trig, 'top', 'end', 1400), { left: 1145 - FILTER_BOX_WIDTH, top: 565 - GAP - FILTER_BOX_HEIGHT, width: FILTER_BOX_WIDTH })
  assert.deepEqual(filterBoxPlace(trig, 'bottom', 'start', 1400), { left: 1055, top: 593 + GAP, width: FILTER_BOX_WIDTH })
  assert.equal(filterBoxPlace(at(1300, 100), 'bottom', 'start', 1400).left, 1400 - FILTER_BOX_WIDTH - VIEWPORT_MARGIN, '右边放不下 → 往左收')
  assert.equal(filterBoxPlace(at(20, 100), 'bottom', 'end', 1400).left, VIEWPORT_MARGIN, '左边放不下 → 往右收')
  assert.equal(filterBoxPlace(at(20, 100), 'bottom', 'start', 200).width, 200 - 2 * VIEWPORT_MARGIN, '视口比过滤框还窄 → 缩到视口内')
})

test('列表最小宽度同过滤框', () => {
  assert.match(COMBO_LIST_CSS, new RegExp(`min-width: ${String(FILTER_BOX_WIDTH)}px;`, 'u'))
})
