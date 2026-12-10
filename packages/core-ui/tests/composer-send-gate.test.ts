/**
 * F016 T042 / T044（`UX-008`, `IR-008`, `AC-007`）——输入框的发送闸与随发送带上的关联字段（F016-CODE-026）：
 * - 须选归入哪个实例而未选 → 不发送，提示 `combo_instance_required`；选了才带 `comboInstanceId`；
 * - 草稿上「附 N 条 Finding」只读条被移除 → 确认时带 `dropFindingBrief`；没移除、或没有推荐关联时不带。
 * composer.tsx 的 `send()` 只经这两个函数判定（渲染层的点按路径另由 e2e `evidence-acceptance.spec.ts` 覆盖）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { briefDroppedOf, linkExtrasOf, sendBlockOf } from '../src/client/views/composer-model.ts'

const ok = { draftMissing: [], instanceRequired: false, pickedInstance: undefined, verifyReady: true } as const

test('发送闸：须选归入而未选 → combo_instance_required；选了放行', () => {
  assert.equal(sendBlockOf({ ...ok, instanceRequired: true })?.code, 'combo_instance_required')
  assert.equal(sendBlockOf({ ...ok, instanceRequired: true, pickedInstance: 'bci:a' }), undefined)
  assert.equal(sendBlockOf({ ...ok, instanceRequired: true, pickedInstance: 'new' }), undefined)
  assert.equal(sendBlockOf(ok), undefined, '不须选时不拦')
})

test('发送闸次序：缺项预检先于归入，归入先于被验证对象未就绪', () => {
  const missing = [{ text: '缺检视意见', remedy: '先派一次检视' }]
  assert.equal(sendBlockOf({ ...ok, draftMissing: missing, instanceRequired: true, verifyReady: false })?.code, 'missing_source')
  assert.equal(sendBlockOf({ ...ok, instanceRequired: true, verifyReady: false })?.code, 'combo_instance_required')
  assert.equal(sendBlockOf({ ...ok, verifyReady: false })?.code, 'verify_subject_pending')
})

test('移除只读条：带推荐关联发送时带 dropFindingBrief；没移除或没有关联不带', () => {
  assert.deepEqual(linkExtrasOf({ pickedInstance: undefined, recommendationId: 'dsp_rec', briefDroppedFor: 'dsp_rec' }), { dropFindingBrief: true })
  assert.deepEqual(linkExtrasOf({ pickedInstance: undefined, recommendationId: 'dsp_rec', briefDroppedFor: undefined }), {})
  assert.deepEqual(linkExtrasOf({ pickedInstance: undefined, recommendationId: undefined, briefDroppedFor: 'dsp_rec' }), {}, '关联已撤掉：按普通消息发出，不带')
})

test('换了草稿：对推荐 A 移除的只读条不沿用到推荐 B（F016-CODE-046）', () => {
  assert.equal(briefDroppedOf('dsp_A', 'dsp_B'), false, '草稿 B 一出来不是「已移除」')
  assert.equal(briefDroppedOf('dsp_A', 'dsp_A'), true)
  assert.equal(briefDroppedOf(undefined, 'dsp_A'), false)
  assert.deepEqual(linkExtrasOf({ pickedInstance: undefined, recommendationId: 'dsp_B', briefDroppedFor: 'dsp_A' }), {}, '发 B 时不带 dropFindingBrief')
})

test('选了归入实例 → 带 comboInstanceId', () => {
  assert.deepEqual(linkExtrasOf({ pickedInstance: 'bci:a', recommendationId: undefined, briefDroppedFor: undefined }), { comboInstanceId: 'bci:a' })
})
