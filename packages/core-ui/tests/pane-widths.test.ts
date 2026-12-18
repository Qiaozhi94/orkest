/**
 * BUG-20261004006 — 三栏宽度：拖动夹在最小宽度之间、容器变窄先压会话再压两侧、本机记忆的容错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_WIDTHS, dragLeft, dragRight, effectiveWidths, MIN_WIDTHS, parseStoredWidths } from '../src/client/views/pane-widths.ts'

test('默认宽度按 v2.0：左 258、右 310；最小宽度左 200 / 会话 480 / 右 260', () => {
  assert.deepEqual(DEFAULT_WIDTHS, { left: 258, right: 310 })
  assert.deepEqual(MIN_WIDTHS, { left: 200, center: 480, right: 260 })
})

test('拖左分隔线：加宽受「会话不小于 480」约束，变窄不低于 200', () => {
  assert.deepEqual(dragLeft(DEFAULT_WIDTHS, 100, 1400, 310), { left: 358, right: 310 })
  assert.equal(dragLeft(DEFAULT_WIDTHS, 2000, 1400, 310).left, 1400 - 310 - 480)
  assert.equal(dragLeft(DEFAULT_WIDTHS, -500, 1400, 310).left, 200)
  assert.equal(dragLeft(DEFAULT_WIDTHS, 2000, 1400, 0).left, 1400 - 480, '右栏折叠时只让出会话最小宽度')
})

test('拖右分隔线：向左拖加宽右栏，受会话最小宽度约束；向右拖不低于 260', () => {
  assert.deepEqual(dragRight(DEFAULT_WIDTHS, -80, 1400, 258), { left: 258, right: 390 })
  assert.equal(dragRight(DEFAULT_WIDTHS, -2000, 1400, 258).right, 1400 - 258 - 480)
  assert.equal(dragRight(DEFAULT_WIDTHS, 500, 1400, 258).right, 260)
})

test('容器够宽：按期望宽度渲染', () => {
  assert.deepEqual(effectiveWidths({ left: 300, right: 400 }, 1600, true), { left: 300, right: 400 })
})

test('容器变窄：先压会话到 480，再按两侧超出最小值的部分等比压两侧', () => {
  // 1200 − 480 = 720 留给两侧；期望 300 + 500 = 800，差 80；超出最小：左 100、右 240 → 左减 24、右减 56。
  assert.deepEqual(effectiveWidths({ left: 300, right: 500 }, 1200, true), { left: 276, right: 444 })
})

test('容器窄到三栏最小之和都放不下：两侧停在最小，不出现负宽', () => {
  assert.deepEqual(effectiveWidths({ left: 300, right: 500 }, 700, true), { left: 200, right: 260 })
})

test('右栏不显示：只压左栏，右栏的期望宽度原样保留（展开时恢复）', () => {
  assert.deepEqual(effectiveWidths({ left: 600, right: 500 }, 900, false), { left: 420, right: 500 })
})

test('本机记忆容错：缺失、坏 JSON、非数字、低于最小 → 对应项退回默认', () => {
  assert.deepEqual(parseStoredWidths(null), DEFAULT_WIDTHS)
  assert.deepEqual(parseStoredWidths('{坏'), DEFAULT_WIDTHS)
  assert.deepEqual(parseStoredWidths('{"left":"x","right":300}'), { left: 258, right: 300 })
  assert.deepEqual(parseStoredWidths('{"left":120,"right":900}'), { left: 258, right: 900 })
  assert.deepEqual(parseStoredWidths('{"left":333.6,"right":288}'), { left: 334, right: 288 })
})
