/**
 * F011 T010（`FR-008`、`AC-008`；design §5「目标版本的冻结」）——装配器里目标是一项**带版本**的来源：
 * 任务项写入交付冻结的 `revision`；续用会话时「已在会话中」按 (kind, id, revision) 判：此前只下发过旧版本 → 本次重新渲染；
 * 下发过同一版本 → in_session。会话状态没给版本信息（F003 / F004 旧口径）时按 id 判（历史行为不变）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleContext } from '../src/index.ts'
import type { AssemblyInput, AssemblySession } from '../src/index.ts'

const input = (session: AssemblySession, revision?: number): AssemblyInput => ({
  mode: 'implement', modeSource: 'default',
  snapshot: { room_id: 'rom_1', task: { task_id: 'tsk_1', ...(revision === undefined ? {} : { revision }) }, messages: [{ message_id: 'msg_1', seq: 1 }], dispatches: [] },
  dispatch: { dispatch_id: 'dsp_new', target_participant_id: 'par_a', source_message_id: 'msg_1' },
  session,
})
const goalRef = (i: AssemblyInput) => assembleContext(i).refs.find(r => r.kind === 'task')

test('新会话：任务项带冻结的 revision、rendered', () => {
  assert.deepEqual(goalRef(input({ kind: 'new' }, 2)), { kind: 'task', id: 'tsk_1', role: 'goal', delivery: 'rendered', revision: 2 })
})

test('续用会话：此前只下发过第 1 版 → 第 2 版重新渲染；下发过第 2 版 → in_session', () => {
  const resume = (revisions: readonly number[]): AssemblySession => ({ kind: 'resume', renderedInSession: ['tsk_1'], ownAnswers: [], renderedGoalRevisions: revisions })
  assert.equal(goalRef(input(resume([1]), 2))?.delivery, 'rendered')
  assert.equal(goalRef(input(resume([1]), 2))?.revision, 2)
  assert.equal(goalRef(input(resume([1, 2]), 2))?.delivery, 'in_session')
  assert.equal(goalRef(input(resume([]), 1))?.delivery, 'rendered', '版本信息给了但为空 → 没下发过')
})

test('旧口径（不带版本）：不写 revision，按 id 判 in_session（历史行为不变）', () => {
  const ref = goalRef(input({ kind: 'resume', renderedInSession: ['tsk_1'], ownAnswers: [] }))
  assert.deepEqual(ref, { kind: 'task', id: 'tsk_1', role: 'goal', delivery: 'in_session' })
})
