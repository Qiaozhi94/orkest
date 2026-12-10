/**
 * F016-CODE-064 同类 — Finding 列表「交给实现成员（n）」（UX-005）：计数与发送只数勾选 ∩ 当前可发送候选（本任务视图里未关闭的）。
 * 勾选后条目被关闭（已解决 / 已驳回）或从视图消失即不计入、不发送；点按后勾选复位。渲染层只经模型函数判定（结构断言）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { sendableFindingsOf, sendFindingsOf, sendPickedOf } from '../src/client/acceptance-model.ts'
import type { AcceptanceView, FindingView } from '../src/types.ts'

const f = (id: string, state: string): FindingView => ({ id, severity: 'major', body: id, anchor: '（未定位）', state, disputed: false, events: [] })
const viewOf = (items: FindingView[]): AcceptanceView => ({
  taskId: 't', cards: { verified: 0, pending: 0, attention: 0, notApplicable: 0 }, claims: [],
  findings: [{ group: 'sent', label: '已发送', items }], unsentFindings: 0, sinceSeen: { baseline: 0, findings: 0, checks: 0 },
})

test('可发送候选：未关闭的（草稿 / 已发送 / 已确认 / 有异议）；已解决与已驳回不可发', () => {
  const v = viewOf([f('d1', 'draft'), f('s1', 'sent'), f('a1', 'acknowledged'), f('r1', 'resolved'), f('x1', 'dismissed')])
  assert.deepEqual(sendableFindingsOf(v).map(x => x.id), ['d1', 's1', 'a1'])
})

test('勾选后条目被关闭或从视图消失：不计入；重复勾选只算一次', () => {
  const picked = ['d1', 'd2', 'd2', 'gone']
  assert.deepEqual(sendPickedOf(viewOf([f('d1', 'draft'), f('d2', 'draft')]), picked), ['d1', 'd2'])
  assert.deepEqual(sendPickedOf(viewOf([f('d1', 'resolved'), f('d2', 'draft')]), picked), ['d2'], 'd1 已关闭：计数 1，不是 picked.length 的 4')
  assert.deepEqual(sendPickedOf(viewOf([f('d1', 'dismissed'), f('d2', 'resolved')]), picked), [])
})

test('「交给实现成员」载荷只带仍算数的勾选、点按后复位；全部过期时不发', () => {
  const v = viewOf([f('d1', 'resolved'), f('d2', 'draft'), f('s1', 'sent')])
  const send = sendFindingsOf(v, ['d1', 'd2', 's1'])
  assert.deepEqual(send.input, { taskId: 't', findingIds: ['d2', 's1'] })
  assert.deepEqual(send.picked, [], '复位')
  assert.deepEqual(sendFindingsOf(v, ['d1']), { input: undefined, picked: [] }, '全部过期：不发（不让一条已关闭的使整批被拒 finding_closed）')
})

test('渲染层（结构）：FindingsPart 的计数、可点与载荷只经模型函数，不按 picked.length / picked 原样发送', () => {
  const all = readFileSync(new URL('../src/client/findings-part.tsx', import.meta.url), 'utf8')
  const part = all.slice(all.indexOf('export function FindingsPart'), all.indexOf('export function RecheckPicker'))
  assert.ok(part.startsWith('export function FindingsPart'))
  assert.match(part, /const live = sendPickedOf\(view, picked\)/u)
  assert.match(part, /disabled=\{live\.length === 0\}/u)
  assert.match(part, /交给实现成员（\{live\.length\}）/u)
  assert.match(part, /const send = sendFindingsOf\(view, picked\); if \(send\.input !== undefined\) act\('sendFindings', send\.input\); setPicked\(send\.picked\)/u)
  assert.match(part, /picked=\{live\.includes\(f\.id\)\}/u)
  assert.doesNotMatch(part, /picked\.length/u, '计数 / 可点不得按 picked.length（勾选后被关闭的仍会计入）')
  assert.doesNotMatch(part, /findingIds: picked/u, '不得把原始勾选原样发送')
})
