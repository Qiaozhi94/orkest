/**
 * F040-CODE-027 —— 成员消息下方的一行提示：执行记录上有已保存的「总是允许」→ 列出规则（动作 + pattern）；读不出 → 写明无法确认；
 * 都没有 → 不提示。成员消息组件确实渲染它（结构断言）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { savedAllowNoteOf } from '../src/client/views/saved-allow-copy.ts'

test('CODE-027：有规则 → 「你在 OpenCode 里为本项目保存过『总是允许』：shell `npm test`。这些调用不会出审批卡」', () => {
  assert.equal(savedAllowNoteOf({ saved_allow_rules: [{ action: 'shell', resource: 'npm test' }] }), '你在 OpenCode 里为本项目保存过「总是允许」：shell `npm test`。这些调用不会出审批卡')
})

test('CODE-027：多于 5 条只列前 5 条并注明总数', () => {
  const rules = Array.from({ length: 7 }, (_, i) => ({ action: 'edit', resource: `f${String(i)}` }))
  assert.match(savedAllowNoteOf({ saved_allow_rules: rules }) ?? '', /edit `f4` 等 7 条。/u)
})

test('CODE-027：读不出 → 写明无法确认与原因（不阻塞）；都没有 → 不提示', () => {
  assert.equal(savedAllowNoteOf({ saved_allow_unknown: '读不出 OpenCode 库：EACCES' }), '无法确认你是否在 OpenCode 里为本项目保存过「总是允许」（读不出 OpenCode 库：EACCES）；保存过的调用不会出审批卡')
  assert.equal(savedAllowNoteOf({}), undefined)
  assert.equal(savedAllowNoteOf({ saved_allow_rules: [] }), undefined)
})

test('CODE-027 结构：成员消息组件按执行记录渲染这一行（data-saved-allow-rules）', () => {
  const src = readFileSync(new URL('../src/client/views/dispatch-row.tsx', import.meta.url), 'utf8')
  assert.match(src, /const savedAllowNote = savedAllowNoteOf\(execution\)/u)
  assert.match(src, /savedAllowNote !== undefined && <><span \/><small data-saved-allow-rules="" role="note"[^>]*>⚠ \{savedAllowNote\}<\/small><\/>/u)
})
