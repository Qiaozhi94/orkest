/**
 * F016 T029（`UX-001`, `UX-002`, `UX-005`, `UX-007`, `AC-003`, `AC-004`）——验收视图浏览器侧的纯模型：三卡筛选、证据预览上限、
 * 验收结论二次确认、Finding 与命令结果的文案、空 / 出错 / 读取中的文案。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COMMAND_RESULT_TEXT, EMPTY_TEXT, FINDING_STATE_TEXT, acceptanceConfirmOf, cardFilterOf, previewOf, recheckCandidatesOf, sinceSeenText } from '../src/client/acceptance-model.ts'
import type { AcceptanceView, ClaimView, FindingView } from '../src/types.ts'

const claim = (id: string, status: ClaimView['status'], evidence = 0): ClaimView => ({
  id, rev: 1, text: id, status, collapsed: status === 'verified', arguments: [], actions: [],
  evidence: Array.from({ length: evidence }, (_, i) => ({ kind: 'note' as const, text: `e${String(i)}` })),
})
const view = (claims: ClaimView[]): AcceptanceView => ({
  taskId: 't', cards: { verified: 1, pending: 1, attention: 1, notApplicable: 1 }, claims, findings: [], unsentFindings: 0, sinceSeen: { baseline: 0, findings: 0, checks: 0 },
})
const CLAIMS = [claim('a', 'failed'), claim('b', 'pending', 5), claim('c', 'verified', 1), claim('d', 'not_applicable')]

test('三卡筛选：按段过滤；不适用只在全部里（灰行）', () => {
  assert.deepEqual(cardFilterOf(view(CLAIMS), 'attention').map(c => c.id), ['a'])
  assert.deepEqual(cardFilterOf(view(CLAIMS), 'pending').map(c => c.id), ['b'])
  assert.deepEqual(cardFilterOf(view(CLAIMS), 'verified').map(c => c.id), ['c'])
  assert.deepEqual(cardFilterOf(view(CLAIMS), 'all').map(c => c.id), ['a', 'b', 'c', 'd'])
})

test('F016-CODE-049：待批准的新建请求（rev 0，status pending）不计卡，按卡筛选也不出现，只在全部里', () => {
  const proposal: ClaimView = { ...claim('cpr_new', 'pending'), rev: 0 }
  const v = view([...CLAIMS, proposal])
  assert.deepEqual(cardFilterOf(v, 'pending').map(c => c.id), ['b'], '与卡上「有证据待验证」1 条一致')
  assert.deepEqual(cardFilterOf(v, 'all').map(c => c.id), ['a', 'b', 'c', 'd', 'cpr_new'])
})

test('证据预览：默认最多两项，展开看全部', () => {
  const b = CLAIMS[1]!
  assert.deepEqual(previewOf(b, false), { rows: b.evidence.slice(0, 2), hidden: 3 })
  assert.deepEqual(previewOf(b, true), { rows: b.evidence, hidden: 0 })
})

test('验收通过：有未达 ✓ 的主张须二次确认并写一句说明；全部 ✓ 不用；不通过须说明', () => {
  assert.deepEqual(acceptanceConfirmOf(view(CLAIMS), 'accepted'), { confirm: ['a', 'b'], noteRequired: true })
  assert.deepEqual(acceptanceConfirmOf(view([claim('c', 'verified')]), 'accepted'), { confirm: [], noteRequired: false })
  assert.deepEqual(acceptanceConfirmOf(view([claim('c', 'verified')]), 'rejected'), { confirm: [], noteRequired: true })
})

test('文案：Finding 状态、命令结果（含审批拒绝）、上次查看后、空态', () => {
  assert.equal(FINDING_STATE_TEXT.acknowledged, '已确认')
  assert.equal(COMMAND_RESULT_TEXT.denied, '审批拒绝')
  assert.equal(COMMAND_RESULT_TEXT.modified, '被改写')
  assert.equal(sinceSeenText({ baseline: 0, findings: 0, checks: 0 }), undefined)
  assert.equal(sinceSeenText({ at: 'x', baseline: 1, findings: 2, checks: 0 }), '上次查看后：基线变化 1 · 新 Finding 2')
  assert.equal(EMPTY_TEXT, '还没有主张')
})

test('证据行回跳（F016-CODE-027，AC-009 / AC-010 / UX-007）：命令证据按 call_id 回到会话原文；检视 → 那次派工；产出 / Finding 锚点 → 资源视图', async () => {
  const { artifactOpenOf, commandSourceOf, contextGivenOf, findingOpenOf } = await import('../src/client/acceptance-model.ts')
  const cmd = { kind: 'command' as const, executionId: 'exe_1', dispatchId: 'dsp_exe', verdict: 'incomplete', items: [{ command: 'npm test', result: 'passed', callId: 'call_a' }, { command: 'npm run e2e', result: 'missing' }] }
  assert.deepEqual(commandSourceOf(cmd, cmd.items[0]!), { kind: 'room', dispatchId: 'dsp_exe', executionId: 'exe_1', callId: 'call_a' })
  assert.equal(commandSourceOf(cmd, cmd.items[1]!), undefined, '没跑的命令没有原文可回跳')
  assert.equal(commandSourceOf({ ...cmd, dispatchId: undefined }, cmd.items[0]!), undefined, '旧投影缺派工：不给入口')
  assert.deepEqual(contextGivenOf({ kind: 'review', dispatchId: 'dsp_rev', member: 'm', result: '通过', note: 'n' }), { kind: 'room', dispatchId: 'dsp_rev', inspectDispatch: true })
  assert.deepEqual(artifactOpenOf({ kind: 'artifact', ref: 'artifact:a@1', outputRefId: 'out_1', path: 'src/a.ts' }), { kind: 'view', viewKey: 'resources', focus: { kind: 'output', outputRefId: 'out_1' } })
  assert.equal(artifactOpenOf({ kind: 'artifact', ref: 'artifact:a@1' }), undefined)
  const f = { id: 'fnd_1', severity: '次要', body: 'b', anchor: 'src/a.ts:3-4（改动处）', state: 'draft', disputed: false, events: [] }
  assert.deepEqual(findingOpenOf({ ...f, outputRefId: 'out_1' }), { kind: 'view', viewKey: 'resources', focus: { kind: 'output', outputRefId: 'out_1' } })
  assert.equal(findingOpenOf(f), undefined)
})

test('打开时的定位：主张 / Finding 对应元素；其余定位当作没有', async () => {
  const { focusSelectorOf } = await import('../src/client/acceptance-model.ts')
  assert.equal(focusSelectorOf({ kind: 'claim', claimId: 'clm_1' }), '[data-claim="clm_1"]')
  assert.equal(focusSelectorOf({ kind: 'finding', findingId: 'fnd_1' }), '[data-finding="fnd_1"]')
  assert.equal(focusSelectorOf({ kind: 'output', outputRefId: 'out_1' }), undefined)
  assert.equal(focusSelectorOf(undefined), undefined)
})

test('F016-CODE-031：「发起检视」的待复检勾选列表只列已发送 / 已确认的 Finding（草稿与已关闭不可勾，含「需要你处理」组里的）', () => {
  const f = (id: string, state: string, disputed = false): FindingView => ({ id, severity: 'major', body: id, anchor: '（未定位）', state, disputed, events: [] })
  const v: AcceptanceView = {
    ...view([]),
    findings: [
      { group: 'attention', label: '需要你处理', items: [f('blk_draft', 'draft'), f('dsp_sent', 'sent', true)] },
      { group: 'draft', label: '草稿', items: [f('d1', 'draft')] },
      { group: 'sent', label: '已发送', items: [f('s1', 'sent')] },
      { group: 'acknowledged', label: '已确认', items: [f('a1', 'acknowledged')] },
      { group: 'closed', label: '已关闭', items: [f('r1', 'resolved'), f('x1', 'dismissed')] },
    ],
  }
  assert.deepEqual(recheckCandidatesOf(v).map(x => x.id), ['dsp_sent', 's1', 'a1'])
})
