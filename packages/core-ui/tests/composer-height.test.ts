/**
 * 输入框随内容自动长高（2026-10-12 用户选定，照 dsh 原生；取代 BUG-20261012004 的拖动调高度）：空着约 2 行，跟内容长，
 * 到 14 行封顶、框内滚动。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { autoHeightOf, MAX_LINES, MIN_LINES } from '../src/client/views/composer-height.ts'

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

test('接线：输入框按内容自动长高，不再有拖动分隔线', () => {
  const composer = readFileSync(new URL('../src/client/views/composer.tsx', import.meta.url), 'utf8')
  assert.match(composer, /useAutoHeight\(inputRef, body\)/)
  assert.match(composer, /ref=\{inputRef\}/)
  assert.doesNotMatch(composer, /ComposerResizeHandle|data-composer-resize/)
})
