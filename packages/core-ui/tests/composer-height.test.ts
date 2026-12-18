/**
 * 居中输入页保持两行。底部默认四行，支持向上拖高和随内容增长。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { autoHeightOf, MAX_LINES, MIN_LINES, roomHeightOf } from '../src/client/views/composer-height.ts'

const LINE = 21
const PAD = 4

test('空着或内容很短：至少 2 行高', () => {
  assert.deepEqual(autoHeightOf(0, LINE, PAD), { height: LINE * MIN_LINES + PAD, scroll: false })
  assert.deepEqual(autoHeightOf(LINE + PAD, LINE, PAD), { height: LINE * MIN_LINES + PAD, scroll: false })
})

test('内容多少行就多高；到 14 行封顶并在框内滚动', () => {
  assert.deepEqual(autoHeightOf(LINE * 6 + PAD, LINE, PAD), { height: LINE * 6 + PAD, scroll: false })
  assert.deepEqual(autoHeightOf(LINE * MAX_LINES + PAD, LINE, PAD), { height: LINE * MAX_LINES + PAD, scroll: false })
  assert.deepEqual(autoHeightOf(LINE * 40 + PAD, LINE, PAD), { height: LINE * MAX_LINES + PAD, scroll: true })
  assert.equal(autoHeightOf(100.2, LINE, PAD).height, 101, '小数像素向上取整，不出半行滚动条')
})

test('底部输入区：默认四行，窄屏三行，手动高度和坏值始终受屏幕限制', () => {
  assert.deepEqual(roomHeightOf(22, 10, 900, false), { min: 54, max: 318, base: 98 })
  assert.equal(roomHeightOf(22, 10, 900, true).base, 76)
  assert.equal(roomHeightOf(22, 10, 900, false, 168).base, 168)
  assert.equal(roomHeightOf(22, 10, 900, false, NaN).base, 98)
  assert.equal(roomHeightOf(22, 10, 600, true, 400).base, 228)
  assert.equal(roomHeightOf(22, 10, 900, false, 5).base, 54)
})

test('接线：会话编辑区传递输入引用，只有底部布局挂载拖动入口', () => {
  const composer = readFileSync(new URL('../src/client/views/composer.tsx', import.meta.url), 'utf8')
  assert.match(composer, /useAutoHeight\(inputRef, body, taskRoom\)/)
  const view = readFileSync(new URL('../src/client/views/task/room-view.tsx', import.meta.url), 'utf8')
  assert.match(composer, /<RoomCompose inputRef=\{inputRef\}/)
  assert.match(view, /<textarea ref=\{p\.inputRef\} rows=\{2\} data-orkest-composer-input=/)
  assert.match(view, /!p\.cardStyle && <div className="composer-grip" data-composer-resize/u)
})
