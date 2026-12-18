/**
 * F016 T042（`UX-008`, `IR-008`）——输入框的「归入」选择：须选时列出候选（组合名 · 下一节点）与「新开」（能新开时），未选不能发送。
 * 候选判定与 Core 同口径（下一节点行为相同的进行中实例；回到原作者时 @ 的组合须是原作者的组合）；Core send 仍会校验。
 * 节点名取投影的 `nextNodeLabel`（单一来源在 core-domain 的组合定义）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { instancePickOf } from '../src/client/instance-pick.ts'

const inst = (over: Record<string, unknown>) => ({ id: 'bci:a', comboId: 'develop', comboLabel: '开发', defVersion: 'builtin:develop@1', dispatchIds: [], ended: false, lastActivityAt: '', nextNodeId: 'implement', nextBehavior: 'implement', ...over })
const view = (instances: Record<string, unknown>[]): Pick<RoomView, 'comboInstances'> => ({ comboInstances: instances as never })
const CLAUDE = 'claude-code/cli-login/haiku/high'

test('不须选：没有候选，或只有一个非验证候选', () => {
  assert.deepEqual(instancePickOf(view([]), 'implement', CLAUDE), { required: false })
  assert.deepEqual(instancePickOf(view([inst({})]), 'implement', CLAUDE), { required: false })
})

test('须选：有验证实例候选，或非验证候选多于一个；选项带组合名与下一节点，能新开时有「新开」', () => {
  const pick = instancePickOf(view([inst({ id: 'bci:v', comboId: 'verify', comboLabel: '验证', nextNodeId: 'impl', nextNodeLabel: '验证实现' }), inst({ ended: true })]), 'implement', CLAUDE)
  assert.deepEqual(pick, { required: true, options: [{ id: 'bci:v', label: '验证 · 验证实现' }, { id: 'new', label: '新开' }] })
  const two = instancePickOf(view([inst({}), inst({ id: 'bci:b' })]), 'implement', CLAUDE)
  assert.deepEqual(two.required && two.options.map(o => o.id), ['bci:a', 'bci:b', 'new'])
  const exec = instancePickOf(view([inst({ id: 'bci:v', comboId: 'verify', comboLabel: '验证', nextNodeId: 'execute', nextNodeLabel: '执行', nextBehavior: 'execute' })]), 'execute', CLAUDE)
  assert.deepEqual(exec, { required: true, options: [{ id: 'bci:v', label: '验证 · 执行' }] }, '执行不能新开')
})

test('同名、同秒的归入候选显示各自最近工作，缺失历史仍能区分且不暴露内部编号', () => {
  const instances = view(['a', 'b', 'c', 'd'].map(key => inst({
    id: 'bci:' + key, dispatchIds: ['old', key], lastActivityAt: '2026-12-16T12:03:04', nextNodeLabel: '检视',
  })))
  const dispatches = [
    { dispatch_id: 'old', instruction: '更早的工作' },
    { dispatch_id: 'b', instruction: '补上集成测试' },
    { dispatch_id: 'a', instruction: '定位重复扣款原因' },
  ]
  const pick = instancePickOf({ ...instances, dispatches }, 'implement', CLAUDE)
  assert.ok(pick.required)
  assert.deepEqual(pick.options.map(o => o.id), ['bci:a', 'bci:b', 'bci:c', 'bci:d', 'new'])
  const labels = pick.options.map(o => o.label)
  assert.match(labels[0]!, /开发 · 检视.*12:03:04.*定位重复扣款原因/u)
  assert.match(labels[1]!, /补上集成测试/u)
  assert.doesNotMatch(labels.join(' '), /bci:|更早的工作|NaN/u)
  assert.equal(new Set(labels).size, labels.length)
})

test('回到原作者：@ 的组合不是原作者的组合 → 不是候选', () => {
  assert.deepEqual(instancePickOf(view([inst({ nextAuthorComboRef: 'codex/x/y/z' }), inst({ id: 'bci:b' })]), 'implement', CLAUDE), { required: false })
})
