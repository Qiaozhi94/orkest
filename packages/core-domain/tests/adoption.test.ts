/**
 * F004 T028：`judgeAdoption` —— 首个决定性事件定值（spec FR-009 / DR-006、AC-013；design §5）。
 *
 * 事件 = 同一范围里 D 结算之后进入 submitted 的另一条派工 E（按 submitted_at 升序）；与 D 同一条用户消息的派工不算。
 * 按表逐行匹配，第一条命中的行生效；讨论 / 验证对实现 / 验证与调研之间换成员都不是决定性事件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { judgeAdoption } from '../src/index.ts'
import type { AdoptionFacts, WorkMode } from '../src/index.ts'

const T = (s: number) => new Date(Date.UTC(2026, 8, 24, 10, 0, s)).toISOString()

function d(id: string, mode: WorkMode | undefined, submitted: number, patch: Partial<AdoptionFacts> = {}): AdoptionFacts {
  return {
    purpose: undefined, dispatch_id: id, room_id: 'rom_1', task_id: 'tsk_1', mode, target_participant_id: 'par_a', source_message_id: `msg_${id}`,
    state: 'settled', stopped: false, submitted_at: T(submitted), settled_at: T(submitted + 1), ...patch,
  }
}

/** D 在 t=1 提交、t=2 结算；E 们在其后。 */
const judge = (D: AdoptionFacts, ...later: AdoptionFacts[]) => judgeAdoption(D, [D, ...later])

test('第 1 行：讨论不是决定性事件（对任何 D），继续看下一个', () => {
  for (const mode of ['plan', 'implement', 'verify', 'rework', 'research'] as const) {
    const D = d('D', mode, 1, mode === 'verify' ? { subject_dispatch_id: 'dsp_x' } : {})
    assert.equal(judge(D, d('E', 'discuss', 5, { target_participant_id: 'par_b' })), 'pending', mode)
  }
  assert.equal(judge(d('D', 'plan', 1), d('Q', 'discuss', 5), d('E', 'implement', 6)), 'adopted', '跳过讨论后由下一个事件定值')
})

test('第 2 行：返工且其 result 回溯到 D → reworked', () => {
  assert.equal(judge(d('D', 'implement', 1), d('E', 'rework', 5, { result_dispatch_id: 'D' })), 'reworked')
})

test('第 3 行：D、E 都是验证且验证的是同一条 → redirected', () => {
  const D = d('D', 'verify', 1, { subject_dispatch_id: 'dsp_impl', target_participant_id: 'par_v1' })
  assert.equal(judge(D, d('E', 'verify', 5, { subject_dispatch_id: 'dsp_impl', target_participant_id: 'par_v2' })), 'redirected')
})

test('第 4 行：验证不同对象、或调研之间换成员 → 不是决定性事件', () => {
  const V = d('D', 'verify', 1, { subject_dispatch_id: 'dsp_a', target_participant_id: 'par_v1' })
  assert.equal(judge(V, d('E', 'verify', 5, { subject_dispatch_id: 'dsp_b', target_participant_id: 'par_v2' })), 'pending')
  const R = d('D', 'research', 1, { target_participant_id: 'par_r1' })
  assert.equal(judge(R, d('E', 'research', 5, { target_participant_id: 'par_r2' })), 'pending')
})

test('第 5 行：同模式、换了目标成员 → redirected', () => {
  assert.equal(judge(d('D', 'implement', 1), d('E', 'implement', 5, { target_participant_id: 'par_b' })), 'redirected')
})

test('第 6 行：同模式、同一成员（追问 / 续作）→ D 永久 pending，后续事件不再判它', () => {
  assert.equal(judge(d('D', 'implement', 1), d('E', 'implement', 5), d('F', 'plan', 7)), 'pending')
})

test('第 7 行：D 为实现 / 返工时，验证只是在检查 → 继续看下一个', () => {
  for (const mode of ['implement', 'rework'] as const) {
    assert.equal(judge(d('D', mode, 1), d('V', 'verify', 5, { subject_dispatch_id: 'D', target_participant_id: 'par_v' })), 'pending', mode)
  }
})

test('第 8 行：其余推进 → adopted（含 D 为验证时 E 为返工）', () => {
  assert.equal(judge(d('D', 'plan', 1), d('E', 'implement', 5)), 'adopted')
  const V = d('D', 'verify', 1, { subject_dispatch_id: 'dsp_impl', target_participant_id: 'par_v' })
  assert.equal(judge(V, d('E', 'rework', 5, { result_dispatch_id: 'dsp_impl' })), 'adopted')
})

test('同源：与 D 同一条用户消息的派工不算 D 的事件（一条消息 @ 两个成员不判改派）', () => {
  const D = d('D', 'implement', 1, { source_message_id: 'msg_same' })
  assert.equal(judge(D, d('E', 'implement', 5, { source_message_id: 'msg_same', target_participant_id: 'par_b' })), 'pending')
})

test('只有 D 结算之后进入 submitted 的派工才算；撤销、proposed、cancelled、未交付的不算', () => {
  const D = d('D', 'implement', 1)
  assert.equal(judge(D, d('E', 'implement', 1.5, { target_participant_id: 'par_b' })), 'pending', 'D 结算之前提交的不算')
  for (const patch of [
    { state: 'cancelled', submitted_at: undefined },
    { state: 'failed', submitted_at: undefined },
    { state: 'pending_start', submitted_at: undefined },
  ] as const) {
    assert.equal(judge(D, d('E', 'implement', 5, { target_participant_id: 'par_b', ...patch })), 'pending', patch.state)
  }
  assert.equal(judge(D, d('E', 'implement', 5, { target_participant_id: 'par_b', state: 'failed' })), 'redirected', '交付之后才失败的仍是事件')
})

test('范围：别的 Task 的派工不是事件；无 Task 时按 Room', () => {
  assert.equal(judge(d('D', 'plan', 1), d('E', 'implement', 5, { task_id: 'tsk_2' })), 'pending')
  const noTask = (id: string, mode: WorkMode, s: number, room = 'rom_1') => d(id, mode, s, { task_id: undefined, room_id: room })
  assert.equal(judge(noTask('D', 'plan', 1), noTask('E', 'implement', 5, 'rom_2')), 'pending')
  assert.equal(judge(noTask('D', 'plan', 1), noTask('E', 'implement', 5)), 'adopted')
})

test('永久 pending：讨论、无 mode、failed / cancelled、主动停止；没有事件时也是 pending', () => {
  const E = d('E', 'implement', 5, { target_participant_id: 'par_b' })
  assert.equal(judge(d('D', 'discuss', 1), E), 'pending')
  assert.equal(judge(d('D', undefined, 1), E), 'pending')
  assert.equal(judge(d('D', 'implement', 1, { state: 'failed' }), E), 'pending')
  assert.equal(judge(d('D', 'implement', 1, { state: 'cancelled', settled_at: undefined }), E), 'pending')
  assert.equal(judge(d('D', 'implement', 1, { stopped: true }), E), 'pending')
  assert.equal(judge(d('D', 'implement', 1)), 'pending')
})

test('没有 mode 的 E（F003 历史派工）不是决定性事件', () => {
  assert.equal(judge(d('D', 'plan', 1), d('E', undefined, 5), d('F', 'implement', 7)), 'adopted')
})

test('按 submitted_at 取首个事件，输入顺序打乱不影响', () => {
  const D = d('D', 'implement', 1)
  const first = d('E1', 'rework', 5, { result_dispatch_id: 'D' })
  const second = d('E2', 'implement', 7, { target_participant_id: 'par_b' })
  assert.equal(judgeAdoption(D, [second, D, first]), 'reworked')
})

test('F033 T038：来自 fail 边的实现（开发里检视不通过回到实现）视同返工——result 指向 D → reworked', () => {
  assert.equal(judge(d('D', 'implement', 1), d('E', 'implement', 5, { result_dispatch_id: 'D', from_fail_edge: true })), 'reworked')
  assert.equal(judge(d('D', 'implement', 1), d('E', 'implement', 5, { result_dispatch_id: 'D' })), 'pending', '不是来自 fail 边：同模式同成员 → 第 6 行')
  // 「视同返工」贯穿整张表：返工别人的结果对 D 是推进（第 8 行 adopted），与旧值 rework 的判定一致——不得误判成同模式换人（redirected）。
  assert.equal(judge(d('D', 'implement', 1), d('E', 'implement', 5, { result_dispatch_id: 'X', from_fail_edge: true, target_participant_id: 'par_b' })), 'adopted', 'result 不指向 D 不算返工，也不是同模式换人')
  assert.equal(judge(d('D', 'implement', 1, { from_fail_edge: true }), d('V', 'verify', 5, { subject_dispatch_id: 'D', target_participant_id: 'par_v' })), 'pending', 'fail 边实现之后的检视：第 7 行（返工之后的验证不算）')
})

test('F033 T038：进采纳判定读行为档案的原语——讨论（adoption = false）永久 pending、也不是决定性事件', () => {
  assert.equal(judge(d('D', 'discuss', 1), d('E', 'implement', 5, { target_participant_id: 'par_b' })), 'pending')
  assert.equal(judge(d('D', 'implement', 1), d('Q', 'discuss', 5, { target_participant_id: 'par_b' }), d('E', 'implement', 6, { target_participant_id: 'par_b' })), 'redirected')
})
