/**
 * F016 T017（`FR-009`, `NFR-005`, `UX-008`, `AC-011`；design §5「`execute` 的可选性」）——输入框「执行」的置灰与原因。
 *
 * 「执行」出现在行为选择里（投影说可新派），以下任一成立时置灰并给原因（按此顺序取第一条）：
 * Evidence 不可用（投影 `available: false`）→「需要 Evidence 插件」；目标执行器不在 `COMMAND_EVIDENCE_EXECUTORS` →
 * 「该执行器的命令结果暂不能取证」；不在「验证」实例的执行节点上 →「执行需在验证组合内使用」。其余行为不受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { behaviorOptionsOf } from '../src/client/dispatch-model.ts'
import { executeOptionOf } from '../src/client/execute-option.ts'

const behavior = (mode: string, over: Record<string, unknown> = {}) => ({ mode, label: mode, selectable: true, session: 'continue', requiredRoles: [], adoption: true, promptNote: '', ...over })
const atExecute = { id: 'bci:v', comboId: 'verify', comboLabel: '验证', defVersion: 'builtin:verify@1', dispatchIds: [], currentNode: 'review', nextNodeId: 'execute', nextBehavior: 'execute', ended: false, lastActivityAt: '' }

function view(over: Partial<RoomView> = {}): Pick<RoomView, 'behaviors' | 'comboInstances'> {
  return {
    behaviors: [behavior('discuss'), behavior('implement'), behavior('verify', { session: 'fresh' }), behavior('execute', { session: 'fresh', adoption: false })] as never,
    comboInstances: [atExecute] as never,
    ...over,
  }
}

const CLAUDE = 'claude-code/cli-login/haiku/high'
// 白名单外的执行器（T038 起四个执行器都在白名单内，这里用一个假想的）。
const CODEX = 'other-cli/cli-login/m/medium'

test('「执行」出现在行为选择里；可用时不置灰', () => {
  assert.ok(behaviorOptionsOf(view()).some(m => m.mode === 'execute' && m.label === 'execute'))
  assert.deepEqual(executeOptionOf(view(), CLAUDE), { disabled: false })
})

test('置灰原因按顺序：Evidence 不可用 → 执行器取不了证 → 不在验证实例的执行节点', () => {
  const noEvidence = view({ behaviors: [behavior('execute', { available: false })] as never })
  assert.deepEqual(executeOptionOf(noEvidence, CODEX), { disabled: true, reason: '需要 Evidence 插件' })
  assert.deepEqual(executeOptionOf(view(), CODEX), { disabled: true, reason: '该执行器的命令结果暂不能取证' })
  assert.deepEqual(executeOptionOf(view({ comboInstances: [] }), CLAUDE), { disabled: true, reason: '执行需在验证组合内使用' })
  assert.deepEqual(executeOptionOf(view({ comboInstances: [{ ...atExecute, ended: true }] as never }), CLAUDE), { disabled: true, reason: '执行需在验证组合内使用' })
  assert.deepEqual(executeOptionOf(view({ comboInstances: [{ ...atExecute, nextBehavior: 'implement' }] as never }), CLAUDE), { disabled: true, reason: '执行需在验证组合内使用' })
})

test('没有目标组合（尚未 @）：只判 Evidence 与执行节点；opencode / zcode 在白名单内', () => {
  assert.deepEqual(executeOptionOf(view(), undefined), { disabled: false })
  for (const ref of ['opencode/cli-login/big-pickle/default', 'zcode//default/']) assert.deepEqual(executeOptionOf(view(), ref), { disabled: false }, ref)
})
