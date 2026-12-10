/**
 * F008 UX-003 / AC-005 —— 提问卡的纯逻辑：多题解析；单选 / 其它自由文本 / 多选；全部作答后才可提交；答案键 = 题目 id；
 * 只读态答案文本；卡片状态（可作答 / 已作答 / 已处理 / 只读）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

import { OTHER, answerText, answersOf, canSubmit, questionStatusOf, questionsOf, setOther, toggle } from '../src/client/question-model.ts'

const QUESTIONS = [
  { id: 'Which color do you prefer?', header: 'Color', question: 'Which color do you prefer?', multiSelect: false, options: [{ id: 'red', label: 'red' }, { id: 'blue', label: 'blue' }] },
  { id: 'Which fruits do you like?', header: 'Fruits', question: 'Which fruits do you like?', multiSelect: true, options: [{ id: 'apple', label: 'apple' }, { id: 'pear', label: 'pear' }, { id: 'plum', label: 'plum' }] },
]
const item = (extra: Partial<ExecutionStreamItem> = {}): ExecutionStreamItem => ({ kind: 'input_request', requestId: 'q', message: 'm', questionsJson: JSON.stringify(QUESTIONS), ...extra })

test('解析：题目、header、单选 / 多选、选项；旧形状（无 questionsJson）与坏 JSON 返回 undefined', () => {
  const qs = questionsOf(item())!
  assert.deepEqual(qs.map(q => [q.id, q.header, q.multiSelect, q.options.map(o => o.id)]), [
    ['Which color do you prefer?', 'Color', false, ['red', 'blue']],
    ['Which fruits do you like?', 'Fruits', true, ['apple', 'pear', 'plum']],
  ])
  assert.equal(questionsOf({ questionsJson: undefined }), undefined)
  assert.equal(questionsOf({ questionsJson: '{bad' }), undefined)
  assert.equal(questionsOf({ questionsJson: '[]' }), undefined)
})

test('全部作答才可提交：自由文本 + 多选（与 Q15 固件同形的答案）；空白的「其它」不算答', () => {
  const [color, fruits] = questionsOf(item())!
  let d = {}
  assert.equal(canSubmit(questionsOf(item())!, d), false)
  d = setOther(d, color!, '   ')
  assert.equal(canSubmit(questionsOf(item())!, d), false, '「其它」没填字不算答')
  d = setOther(d, color!, 'teal (free text)')
  d = toggle(d, fruits!, 'apple')
  d = toggle(d, fruits!, 'pear')
  assert.equal(canSubmit(questionsOf(item())!, d), true)
  assert.deepEqual(answersOf(questionsOf(item())!, d), { 'Which color do you prefer?': 'teal (free text)', 'Which fruits do you like?': ['apple', 'pear'] })
  d = toggle(d, fruits!, 'pear')
  assert.deepEqual(answersOf(questionsOf(item())!, d)?.['Which fruits do you like?'], ['apple'], '再点一次取消勾选')
  d = toggle(d, fruits!, 'apple')
  assert.equal(canSubmit(questionsOf(item())!, d), false, '多选一个都没勾不算答')
})

test('单选是替换：选了选项再改选，或改填「其它」，只保留最后一个', () => {
  const [color] = questionsOf(item())!
  let d = toggle({}, color!, 'red')
  d = toggle(d, color!, 'blue')
  assert.deepEqual(d['Which color do you prefer?']?.picked, ['blue'])
  d = setOther(d, color!, 'teal')
  assert.deepEqual(d['Which color do you prefer?']?.picked, [OTHER])
})

test('只读态答案文本：选项显示标签、自由文本原样、多选以「、」连接', () => {
  const [color, fruits] = questionsOf(item())!
  assert.equal(answerText(color!, 'red'), 'red')
  assert.equal(answerText(color!, 'teal'), 'teal')
  assert.equal(answerText(fruits!, ['apple', 'plum']), 'apple、plum')
  assert.equal(answerText(color!, undefined), '—')
})

test('卡片状态：只读（适配器已结算）> 本页已作答 > 之后报过 running 即已处理 > 执行在等作答 / 审批即可作答', () => {
  const items: ExecutionStreamItem[] = [item(), { kind: 'status', state: 'awaiting_input' }]
  assert.equal(questionStatusOf(items, 0, 'waiting_input', false), 'pending')
  assert.equal(questionStatusOf(items, 0, 'waiting_approval', false), 'pending', '审批优先：提问仍挂着')
  assert.equal(questionStatusOf(items, 0, 'waiting_input', true), 'answered')
  assert.equal(questionStatusOf([...items, { kind: 'status', state: 'running' }], 0, 'running', false), 'resolved')
  assert.equal(questionStatusOf(items, 0, 'completed', false), 'resolved')
  assert.equal(questionStatusOf([item({ answerable: false })], 0, 'running', false), 'readonly')
})

test('F008-DOC-035：任务列表状态色覆盖 waiting_input（警示色，与等待审批同档）', async () => {
  const { TASK_STATUS_DOT } = await import('../src/client/copy.ts')
  assert.equal(TASK_STATUS_DOT['waiting_input'], 'warning')
  assert.equal(TASK_STATUS_DOT['waiting_input'], TASK_STATUS_DOT['waiting_approval'])
  for (const s of ['waiting_approval', 'waiting_input', 'unknown', 'failed', 'running', 'completed', 'not_dispatched']) assert.ok(TASK_STATUS_DOT[s] !== undefined, `TASK_STATUS_DOT 缺 ${s}`)
})
