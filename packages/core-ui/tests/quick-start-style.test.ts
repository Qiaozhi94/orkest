/**
 * BUG-20261025002 —— 快捷起手照 zcode 起手建议的样式：居中单行、描边按钮 32px / 圆角 8px、线框图标 + 文字（70% → 悬停 100%）、
 * 逐个滑入（间隔 65ms，减少动态效果时不播）；每条起手都有图标，卡片渲染样式表并把图标名映射到 dsh 线框图标。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { QUICK_START_ATTR, QUICK_START_CSS, QUICK_STARTS_ATTR, quickStartDelayOf } from '../src/client/views/new-entry/quick-start-style.ts'
import { quickStartsOf } from '../src/client/views/new-entry/quick-starts.ts'

const card = readFileSync(new URL('../src/client/views/new-entry/new-entry-card.tsx', import.meta.url), 'utf8')
const rule = (selector: string): string => {
  const at = QUICK_START_CSS.split('\n').filter(l => l.startsWith(`${selector} {`))
  assert.ok(at.length > 0, `缺少规则 ${selector}`)
  return at.join(' ')
}

test('起手行：整行居中、单行不换行、间距 16px；放不下横向滚动且不显示滚动条', () => {
  assert.match(rule(`[${QUICK_STARTS_ATTR}]`), /overflow-x: auto; scrollbar-width: none;/u)
  assert.match(QUICK_START_CSS, new RegExp(`\\[${QUICK_STARTS_ATTR}\\]::-webkit-scrollbar \\{ display: none; \\}`, 'u'))
  const row = rule(`[${QUICK_STARTS_ATTR}] > div`)
  assert.match(row, /display: flex;.*gap: 16px; width: max-content; margin: 0 auto;/u)
  assert.doesNotMatch(row, /flex-wrap: wrap/u)
})

test('按钮：描边、高 32px、圆角 8px、左右 12px；图标与文字 70% 不透明，悬停 / 键盘聚焦 100%', () => {
  const btn = rule(`[${QUICK_START_ATTR}]`)
  for (const decl of ['height: 32px;', 'padding: 0 12px;', 'border-radius: 8px;', 'border: 1px solid', 'white-space: nowrap;']) assert.ok(btn.includes(decl), `按钮缺 ${decl}`)
  assert.match(rule(`[${QUICK_START_ATTR}] > span`), /opacity: 0\.7;/u)
  assert.match(QUICK_START_CSS, new RegExp(`\\[${QUICK_START_ATTR}\\]:hover > span, \\[${QUICK_START_ATTR}\\]:focus-visible > span \\{ opacity: 1; \\}`, 'u'))
})

test('进场：逐个从上往下滑入（0.26s，间隔 65ms）；系统要求减少动态效果时不播', () => {
  assert.match(QUICK_START_CSS, /@keyframes orkest-quick-start-in \{ from \{ opacity: 0;.*translateY\(-12px\);.*\} to \{ opacity: 1;.*translateY\(0\); \} \}/u)
  assert.match(rule(`[${QUICK_START_ATTR}]`), /animation: orkest-quick-start-in 0\.26s .* both;/u)
  assert.deepEqual([0, 1, 3].map(quickStartDelayOf), ['0ms', '65ms', '195ms'])
  assert.match(QUICK_START_CSS, new RegExp(`@media \\(prefers-reduced-motion: reduce\\) \\{ \\[${QUICK_START_ATTR}\\] \\{ animation: none; \\}`, 'u'))
})

test('每条起手都有图标；卡片渲染样式表，图标名全部映射到 dsh 线框图标，按钮带进场延迟', () => {
  const all = [...quickStartsOf('task'), ...quickStartsOf('room')]
  assert.deepEqual(all.map(q => q.icon), ['warning', 'plus', 'checklist', 'code', 'gauge', 'globe', 'think', 'inspect'])
  assert.match(card, /<style>\{QUICK_START_CSS\}<\/style>/u)
  for (const icon of new Set(all.map(q => q.icon))) assert.match(card, new RegExp(`\\b${icon}: Icon[A-Za-z]+OutlineRegular\\b`, 'u'), `图标 ${icon} 未映射`)
  assert.match(card, /data-quick-start=\{q\.id\}/u)
  assert.match(card, /\[QUICK_START_DELAY_VAR\]: quickStartDelayOf\(i\)/u)
  assert.match(card, /<Icon size=\{16\} \/>/u)
})
