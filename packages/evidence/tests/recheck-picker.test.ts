/**
 * F016-CODE-064 — 「发起检视」的待复检勾选与按钮载荷（UX-005；F016-CODE-031 的渲染层）：
 * - 勾选里只有仍在候选里的才算数（视图刷新后被关闭 / 退回草稿的过期 id 不进载荷、不计数）——摘要按 picked ∩ candidates 计，不超过候选数；
 * - 点「发起检视」后勾选复位为空；
 * - 渲染层只经这些模型函数判定（结构断言；点按路径由 e2e `evidence-acceptance.spec.ts`「待复检」一步覆盖）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { recheckPickedOf, recheckSummaryOf, recheckToggleOf, startReviewOf } from '../src/client/acceptance-model.ts'
import type { AcceptanceView, ClaimView, FindingView } from '../src/types.ts'

const f = (id: string, state: string): FindingView => ({ id, severity: 'major', body: id, anchor: '（未定位）', state, disputed: false, events: [] })
const claim = (id: string, status: ClaimView['status'], rev = 1): ClaimView => ({ id, rev, text: id, status, collapsed: false, arguments: [], actions: [], evidence: [] })
const viewOf = (items: FindingView[]): AcceptanceView => ({
  taskId: 't', cards: { verified: 0, pending: 2, attention: 0, notApplicable: 1 },
  claims: [claim('c1', 'pending'), claim('c_new', 'pending', 0), claim('c_na', 'not_applicable'), claim('c2', 'failed')],
  findings: [{ group: 'sent', label: '已发送', items }], unsentFindings: 0, sinceSeen: { baseline: 0, findings: 0, checks: 0 },
})

test('过期勾选不算数：视图刷新后被关闭 / 退回草稿的 id 不进载荷；重复勾选只算一次', () => {
  const before = viewOf([f('s1', 'sent'), f('s2', 'acknowledged')])
  let picked = recheckToggleOf([], 's1', true)
  picked = recheckToggleOf(picked, 's2', true)
  picked = recheckToggleOf(picked, 's2', true)
  assert.deepEqual(picked, ['s1', 's2'], '重复勾选不重复记')
  assert.deepEqual(recheckPickedOf(before, picked), ['s1', 's2'])
  const after = viewOf([f('s1', 'resolved'), f('s2', 'acknowledged')])
  assert.deepEqual(recheckPickedOf(after, picked), ['s2'], 's1 已关闭：不再算数')
  assert.deepEqual(recheckPickedOf(after, ['s2', 's2', 'gone']), ['s2'], '去重；不在视图里的也不算')
  assert.deepEqual(recheckToggleOf(picked, 's1', false), ['s2'])
})

test('摘要按 picked ∩ candidates 计数，不会超过候选数；没有候选时不显示', () => {
  const v = viewOf([f('s1', 'resolved'), f('s2', 'sent')])
  assert.equal(recheckSummaryOf(v, ['s1', 's2']), '带上待复检的 Finding（1/1）', '旧实现按 picked.length 计成 2/1')
  assert.equal(recheckSummaryOf(v, []), '带上待复检的 Finding（0/1）')
  assert.equal(recheckSummaryOf(viewOf([f('d1', 'draft'), f('r1', 'resolved')]), ['d1']), undefined)
})

test('「发起检视」载荷：未适用 / 待批准新建（rev 0）的主张不带；只带仍算数的待复检；点按后勾选复位', () => {
  const v = viewOf([f('s1', 'dismissed'), f('s2', 'sent')])
  const start = startReviewOf(v, ['s1', 's2'])
  assert.deepEqual(start.input, { taskId: 't', claimIds: ['c1', 'c2'], findingIds: ['s2'] })
  assert.deepEqual(start.picked, [], '复位')
  assert.deepEqual(startReviewOf(v, ['s1']).input, { taskId: 't', claimIds: ['c1', 'c2'] }, '全部过期：不带 findingIds（不让一条过期勾选使整次发起被拒）')
})

test('渲染层（结构）：按钮与勾选列表只经模型函数判定，不内联计数与过滤', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  const view = read('acceptance-view.tsx')
  assert.match(view, /const start = startReviewOf\(view, recheck\)\n\s*run\('startReview', start\.input\)\n\s*setRecheck\(start\.picked\)/u)
  assert.doesNotMatch(view, /run\('startReview', \{/u, '载荷不得在点按处内联拼')
  const all = read('findings-part.tsx')
  const part = all.slice(all.indexOf('export function RecheckPicker'))
  assert.ok(part.length > 0 && part.startsWith('export function RecheckPicker'))
  assert.match(part, /const summary = recheckSummaryOf\(view, picked\)/u)
  assert.match(part, /\{summary\}/u)
  assert.match(part, /checked=\{live\.includes\(f\.id\)\}/u)
  assert.match(part, /onChange\(recheckToggleOf\(picked, f\.id, e\.target\.checked\)\)/u)
  assert.doesNotMatch(part, /picked\.length\}\/|\{picked\.length\}/u, '摘要不得按 picked.length 计数（可超候选数）')
})
