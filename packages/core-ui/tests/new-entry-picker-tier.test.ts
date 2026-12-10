/**
 * F052-CODE-001（`FR-011`, `AC-008`）—— 新建页组合置灰所按的档，三种上下文的**行为**（不是源码正则）：
 * - 新建任务 / 独立会话（可改档）：按所选或已读回的默认档；默认档没读回不判；
 * - 任务内新会话（档位随任务、不可改）：只按任务的档（同任务会话 `RoomView.approvalTier`，Core `tierOfScope`），
 *   绝不拿新建默认档顶替——两个方向都断言：任务严格档 + 默认标准档 → dsh 原生置灰；任务标准档 + 默认严格档 → 照常可选。
 * 任务内新会话实际走 `TaskRoomComposer` → `Composer`，其组合选择读草稿视图的 `approvalTier`（`draftViewOf` 原样保留同任务会话的作用域档），
 * 这里把这条链（`draftViewOf` → `pickerTierOf` → `mentionTreeOf`）按真实函数串起来。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ApprovalTier, ComboOption, RoomView } from '@qiaozhi/orkest-core-service/types'

import { mentionTreeOf, pickerTreeOf } from '../src/client/views/combo-picker/combo-picker-model.ts'
import { pickerTierOf, tierChoiceOf } from '../src/client/views/new-entry/new-entry-model.ts'
import { draftViewOf } from '../src/client/views/task/room-draft.ts'

const REASON = '严格档依赖的 hook 插件已被 dsh 挪进 experimental'
const native: ComboOption = { comboRef: 'dsh-native//deepseek%2Fv4/', comboLabel: 'dsh · deepseek · v4', executorId: 'dsh-native', model: 'deepseek/v4', availability: 'available', unsupportedTiers: ['strict'], unsupportedTierReasons: { strict: REASON } }
const executors = [{ executorId: 'dsh-native', displayName: 'dsh', online: true }]
const targets = [{ key: `c:${native.comboRef}`, label: 'dsh', executorId: 'dsh-native', comboRef: native.comboRef }]
const inTask = { kind: 'room', taskId: 'tsk_1', taskTitle: '缓存' } as const

/** 同任务已有会话的视图（Core 的 `roomView` 带 `approvalTier: tierOfScope(...)`，任务里的会话即任务档）。 */
const siblingView = (taskTier: ApprovalTier): RoomView => ({
  room: { room_id: 'rom_sib', task_id: 'tsk_1' }, approvalTier: taskTier, participants: [], messages: [], dispatches: [], executions: [], timeline: [], attention: [], coordinatorCalls: [],
  acceptanceReports: [], outputs: [], lifecycleEvents: [],
} as unknown as RoomView)

/** 任务内新会话的置灰结论：默认档已读回为 `defaultTier`，任务档为 `taskTier`。 */
function inTaskLeaf(taskTier: ApprovalTier, defaultTier: ApprovalTier) {
  const draft = draftViewOf(siblingView(taskTier))
  const shown = tierChoiceOf(undefined, { status: 'ready', tier: defaultTier }).shown
  const tier = pickerTierOf(inTask, shown, draft.approvalTier)
  return { tier, leaf: mentionTreeOf(targets, [native], executors, 0, tier).groups[0]?.models[0]?.leaves[0] }
}

test('任务内新会话：任务严格档、默认标准档 → 按任务档置灰 dsh 原生', () => {
  const { tier, leaf } = inTaskLeaf('strict', 'standard')
  assert.equal(tier, 'strict')
  assert.deepEqual([leaf?.disabled, leaf?.note], [true, `严格档不可用：${REASON}`])
})

test('任务内新会话：任务标准档、默认严格档 → 不按默认档误灰，dsh 原生照常可选', () => {
  const { tier, leaf } = inTaskLeaf('standard', 'strict')
  assert.equal(tier, 'standard')
  assert.deepEqual([leaf?.disabled, leaf?.note], [false, undefined])
})

test('任务内新会话：读不到任务档时不判（交给 Core 入口），不退回默认档', () => {
  assert.equal(pickerTierOf(inTask, 'strict', undefined), undefined)
  assert.equal(pickerTierOf(inTask, 'default', undefined), undefined)
})

test('新建任务 / 独立会话：按所选或已读回的默认档；默认档没读回不判；不看作用域档', () => {
  for (const context of [{ kind: 'task' }, { kind: 'room' }] as const) {
    assert.equal(pickerTierOf(context, 'strict', 'standard'), 'strict', `${context.kind}：按所显示的档`)
    assert.equal(pickerTierOf(context, 'default', 'strict'), undefined, `${context.kind}：默认档没读回不判`)
    const dsh = pickerTreeOf([{ id: native.comboRef, combo: native }], executors, [], 0, pickerTierOf(context, 'strict', undefined)).groups[0]?.models[0]
    assert.equal(dsh?.disabled, true, `${context.kind}：严格档置灰`)
  }
})
