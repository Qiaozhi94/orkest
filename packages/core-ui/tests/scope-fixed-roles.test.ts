/**
 * F016-CODE-018（#35）：范围面板里不能取消勾选的角色与 Core 装配的固定角色同口径——协作元信息与随派工下发的 Finding。
 * Finding 只能经草稿上的「移除」整条去掉（确认路径 `dropFindingBrief`），不能在范围里取消勾选。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isFixedScopeRole } from '../src/client/dispatch-model.ts'

test('collab_meta 与 finding_brief 在范围面板里不可取消勾选；其余任务材料可以', () => {
  assert.deepEqual(['collab_meta', 'finding_brief', 'session_summary'].map(r => isFixedScopeRole(r as never)), [true, true, true])
  assert.deepEqual(['goal', 'plan', 'history', 'result', 'verdict', 'command_plan'].map(r => isFixedScopeRole(r as never)), [false, false, false, false, false, false])
})
