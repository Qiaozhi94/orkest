/**
 * F038 T021（`FR-008` / `AC-008`；design §6）—— 快捷起手：任务 / 会话各 4 条、文案与行为、填入不发送、已有内容先确认。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { fillQuickStart, quickStartsOf } from '../src/client/views/new-entry/quick-starts.ts'

test('任务页 / 会话页各 4 条，文案与行为按 design §6', () => {
  assert.deepEqual(quickStartsOf('task').map(q => q.label), ['修个 bug', '加个功能', '补测试', '重构一块'])
  assert.deepEqual(quickStartsOf('room').map(q => q.label), ['项目进展总结', '调研一下', '讨论方案', '检视改动'])
  assert.deepEqual(quickStartsOf('task').map(q => q.behavior), ['implement', 'implement', 'implement', 'implement'])
  assert.deepEqual(quickStartsOf('room').map(q => q.behavior), ['discuss', 'discuss', 'discuss', 'verify'])
})

test('填入：空输入框直接给模板与行为（不发送）；已有内容先确认后替换', () => {
  const bug = quickStartsOf('task')[0]!
  assert.deepEqual(fillQuickStart('', bug), { template: bug.template, behavior: 'implement' })
  assert.deepEqual(fillQuickStart('   ', bug), { template: bug.template, behavior: 'implement' }, '纯空白视为空')
  assert.deepEqual(fillQuickStart('已有内容', bug), { needsConfirm: true })
  assert.deepEqual(fillQuickStart('已有内容', bug, true), { template: bug.template, behavior: 'implement' }, '确认后替换')
  const review = quickStartsOf('room')[3]!
  assert.equal('behavior' in fillQuickStart('', review) && (fillQuickStart('', review) as { behavior: string }).behavior, 'verify')
})
