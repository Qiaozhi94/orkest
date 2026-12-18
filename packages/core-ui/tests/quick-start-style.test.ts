/** 快捷起手使用 v2.0 样式与图标，保留进场动效及减少动态效果偏好。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { QUICK_START_ATTR, QUICK_START_CSS, quickStartDelayOf } from '../src/client/views/new-entry/quick-start-style.ts'
import { quickStartsOf } from '../src/client/views/new-entry/quick-starts.ts'

const card = readFileSync(new URL('../src/client/views/new-entry/new-entry-card.tsx', import.meta.url), 'utf8')
const rule = (selector: string): string => {
  const at = QUICK_START_CSS.split('\n').filter(l => l.startsWith(`${selector} {`))
  assert.ok(at.length > 0, `缺少规则 ${selector}`)
  return at.join(' ')
}

const entry = readFileSync(new URL('../src/client/views/new-entry/entry.css', import.meta.url), 'utf8')
test('v2.0 快捷起手单行居中，紧凑档缩小间距，允许横向滚动', () => {
  assert.match(entry, /\.entry-starts \{[^}]*justify-content: safe center;[^}]*gap: 16px;[^}]*overflow: auto;[^}]*scrollbar-width: none;/u)
  assert.match(entry, /@container \(max-width:600px\)[\s\S]*\.entry-starts \{\s*gap: 8px;/u)
  assert.match(entry, /\.entry-starts \.dsh-btn \{[^}]*height: 32px;[^}]*border-radius: 8px;[^}]*color: var\(--muted\)/u)
  assert.match(card, /className="dsh-btn dsh-btn--outline dsh-btn--sm" data-quick-start/u)
})

test('进场：逐个从上往下滑入（0.26s，间隔 65ms）；系统要求减少动态效果时不播', () => {
  assert.match(QUICK_START_CSS, /@keyframes orkest-quick-start-in \{ from \{ opacity: 0;.*translateY\(-12px\);.*\} to \{ opacity: 1;.*translateY\(0\); \} \}/u)
  assert.match(rule(`[${QUICK_START_ATTR}]`), /animation: orkest-quick-start-in 0\.26s .* backwards;/u)
  assert.deepEqual([0, 1, 3].map(quickStartDelayOf), ['0ms', '65ms', '195ms'])
  assert.match(QUICK_START_CSS, new RegExp(`@media \\(prefers-reduced-motion: reduce\\) \\{ \\[${QUICK_START_ATTR}\\] \\{ animation: none; \\}`, 'u'))
})

test('每条起手都有图标；卡片渲染样式表，图标名全部映射到 v2.0 图标，按钮带进场延迟', () => {
  const all = [...quickStartsOf('task'), ...quickStartsOf('room')]
  assert.deepEqual(all.map(q => q.icon), ['warning', 'plus', 'checklist', 'code', 'gauge', 'globe', 'think', 'inspect'])
  assert.match(card, /<style>\{QUICK_START_CSS\}<\/style>/u)
  const names = ['alert', 'plus', 'done', 'code', 'stat', 'search', 'chat', 'code']
  all.forEach((q, index) => assert.ok(card.includes(`${q.icon}: '${names[index]}'`)))
  assert.match(card, /data-quick-start=\{q\.id\}/u)
  assert.match(card, /\[QUICK_START_DELAY_VAR\]: quickStartDelayOf\(i\)/u)
  assert.match(card, /<WorkbenchIcon name=\{QUICK_ICONS\[q\.icon\]\} \/>/u)
})
