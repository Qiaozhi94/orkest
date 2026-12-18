/**
 * BUG-20261025003 —— 竖栏项配色照基线 VS-05：常态次级文字色、悬停实色底 + 主文字色、当前项侧栏选中底 + 链接色（字重 500）、
 * 置灰项说明色且悬停不变；颜色只由样式表给，`rail.tsx` 的内联样式不写颜色 / 底色 / 光标（否则压过样式表）。
 * 令牌是否真的存在于 dsh 主题由 e2e `rail.spec.ts`「BUG-20261025003」在真实 dsh 里核对。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { RAIL_STYLE_CSS, RAIL_TOKENS } from '../src/client/rail-style.ts'

const rail = readFileSync(new URL('../src/client/rail.tsx', import.meta.url), 'utf8')
const ITEM = '[data-orkest-rail] :is([data-rail-item], [data-rail-plugin])'
const ruleOf = (selector: string): string => {
  const line = RAIL_STYLE_CSS.split('\n').find(l => l.startsWith(`${selector} {`))
  assert.ok(line !== undefined, `缺少规则 ${selector}`)
  return line
}

test('令牌与基线 VS-05 一致', () => {
  assert.deepEqual(RAIL_TOKENS, {
    idle: 'var(--dsw-alias-label-secondary)',
    hoverBg: 'var(--dsw-alias-interactive-bg-hover-solid)',
    hoverLabel: 'var(--dsw-alias-label-primary)',
    activeBg: 'var(--dsw-specific-sidebar-nav-item-active-accent)',
    activeLabel: 'var(--dsw-alias-link)',
    off: 'var(--dsw-alias-label-caption)',
  })
})

test('常态 / 悬停 / 当前项 / 置灰四种状态的规则', () => {
  assert.match(ruleOf(ITEM), /color: var\(--dsw-alias-label-secondary\); background: transparent; cursor: pointer;/u)
  assert.match(ruleOf(`${ITEM}:hover:not([aria-current="page"]):not([data-rail-off])`), /background: var\(--dsw-alias-interactive-bg-hover-solid\); color: var\(--dsw-alias-label-primary\);/u)
  assert.match(ruleOf(`${ITEM}[aria-current="page"]`), /background: var\(--dsw-specific-sidebar-nav-item-active-accent\); color: var\(--dsw-alias-link\);/u)
  assert.match(ruleOf(`${ITEM}[aria-current="page"] > small`), /font-weight: 500;/u)
  assert.match(ruleOf(`${ITEM}[data-rail-off]`), /color: var\(--dsw-alias-label-caption\); cursor: not-allowed;/u)
})

test('接线：Rail 渲染样式表；按钮内联样式不写颜色 / 底色 / 光标；不再引用 dsh 里不存在的 --dsw-alias-bg-hover', () => {
  assert.match(rail, /<style>\{RAIL_STYLE_CSS\}<\/style>/u)
  const inline = /const buttonStyle[^=]*= \{([\s\S]*?)\n\}/u.exec(rail)?.[1]
  assert.ok(inline !== undefined, '找不到 buttonStyle')
  assert.doesNotMatch(inline, /\b(color|background|cursor):/u)
  assert.match(inline, /borderRadius: 8/u)
  assert.equal((rail.match(/style=\{buttonStyle\}/gu) ?? []).length, 3, '固定项、插件区和设置入口共用版式')
  assert.doesNotMatch(rail, /--dsw-alias-bg-hover\b/u)
})

test('BUG-20261025004：设置图文和宿主设置按钮在同一网格内居中，点击由真实按钮响应', () => {
  assert.match(rail, /<div data-rail-settings="">\s*\{renderSlot\('sidebar\.settings', \{ wide: false \}\)\}\s*<span data-settings-face=/u)
  assert.match(ruleOf('[data-rail-settings]'), /display: grid; place-items: center/u)
  assert.match(ruleOf('[data-rail-settings] [data-settings-face]'), /grid-area: 1 \/ 1; pointer-events: none/u)
  assert.match(ruleOf('[data-rail-settings] button[aria-haspopup]'), /grid-area: 1 \/ 1; width: 100%; height: 100%/u)
})
