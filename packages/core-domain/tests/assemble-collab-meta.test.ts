/**
 * F004 T030：协作元信息 `collab_meta` 的挂载（spec FR-002 末段、AC-014；design DQ-002）。
 *
 * 它不属于任何工作模式的范围：六种模式都挂载、放在指令之前、标明「不是任务材料」；不计入覆盖判定、不可被收窄去掉；
 * 未提供时装配结果不含它且不算缺项。持久来源是 F005 的 `CollabMetaSnapshot`（ref 指向快照 id）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleContext, renderContext, WORK_MODES } from '../src/index.ts'
import type { AssemblyInput, WorkMode } from '../src/index.ts'

const T = (s: number) => new Date(Date.UTC(2026, 8, 24, 10, 0, s)).toISOString()

function input(mode: WorkMode, patch: Partial<AssemblyInput> = {}): AssemblyInput {
  return {
    mode, modeSource: 'user',
    snapshot: {
      room_id: 'rom_1', task: { task_id: 'tsk_1' },
      messages: [{ message_id: 'msg_1', seq: 1 }, { message_id: 'msg_2', seq: 2 }],
      dispatches: [
        { dispatch_id: 'dsp_impl', room_id: 'rom_1', task_id: 'tsk_1', mode: 'implement', target_participant_id: 'par_a', state: 'settled', settled_at: T(1), stopped: false },
        { dispatch_id: 'dsp_v', room_id: 'rom_1', task_id: 'tsk_1', mode: 'verify', target_participant_id: 'par_v', state: 'settled', settled_at: T(2), stopped: false, subject_dispatch_id: 'dsp_impl' },
      ],
    },
    dispatch: { dispatch_id: 'dsp_now', target_participant_id: 'par_a', source_message_id: 'msg_2' },
    session: { kind: 'new' },
    ...patch,
  }
}

test('提供快照时：六种模式都挂载，紧挨在指令之前，不缺项、不算覆盖', () => {
  for (const mode of WORK_MODES) {
    // F016 T015：执行要求命令清单（必需来源），夹具给一份。
    const base = input(mode, { collabMeta: { snapshotId: 'cms_1' } })
    const out = assembleContext(mode === 'execute' ? { ...base, dispatch: { ...base.dispatch, node_sources: { command_plan: 'hsg_1' } } } : base)
    const roles = out.refs.map(r => r.role)
    assert.deepEqual(roles.slice(-2), ['collab_meta', 'instruction'], mode)
    assert.deepEqual(out.refs.find(r => r.role === 'collab_meta'), { kind: 'collab_meta', id: 'cms_1', role: 'collab_meta', delivery: 'rendered' }, mode)
    assert.equal(out.failure, undefined, mode)
    assert.equal(out.policy.overridden, false, mode)
  }
})

test('未提供时：装配结果不含它，也不算缺项', () => {
  for (const mode of WORK_MODES) {
    const out = assembleContext(input(mode))
    assert.equal(out.refs.some(r => r.role === 'collab_meta'), false, mode)
    assert.equal(out.missing.some(m => m.role === 'collab_meta'), false, mode)
  }
})

test('不可被收窄去掉；只有它时覆盖仍按用户实际的范围覆盖计', () => {
  const out = assembleContext(input('verify', { collabMeta: { snapshotId: 'cms_1' }, override: { removed: [{ kind: 'collab_meta', id: 'cms_1' }], expanded: false } }))
  assert.ok(out.refs.some(r => r.role === 'collab_meta'))
})

test('续派：协作元信息不参与 in_session 去重——同一快照已在会话中也照样 rendered（F005 复检 DOC-072）', () => {
  // F005 在这段里下发 handoff 的调用提示，提示行是否出现取决于本次执行，快照 id 相同不等于要下发的文本相同。
  const same = assembleContext(input('implement', { collabMeta: { snapshotId: 'cms_1' }, session: { kind: 'resume', renderedInSession: ['cms_1'], ownAnswers: [] } }))
  assert.equal(same.refs.find(r => r.role === 'collab_meta')?.delivery, 'rendered')
  const fresh = assembleContext(input('implement', { collabMeta: { snapshotId: 'cms_2' }, session: { kind: 'resume', renderedInSession: ['cms_1'], ownAnswers: [] } }))
  assert.equal(fresh.refs.find(r => r.role === 'collab_meta')?.delivery, 'rendered')
})

test('渲染：协作元信息单独成段、标明「不是任务材料」，位于本次指令之前', () => {
  const { refs } = assembleContext(input('research', { collabMeta: { snapshotId: 'cms_1' } }))
  const text = renderContext(refs, ref => ({ tsk_1: '补全 README', cms_1: '组合：codex（额度 60%）', msg_2: '@claude 调研一下' } as Record<string, string>)[ref.id] ?? '')
  const meta = text.indexOf('协作元信息（Orkest 工作台附加，不是任务材料）')
  assert.ok(meta >= 0, text)
  // 开头的指令优先说明（F033 FR-019）也含「本次指令」，段标题是最后一次出现。
  assert.ok(meta < text.lastIndexOf('本次指令'), text)
  assert.ok(text.includes('组合：codex（额度 60%）'))
})
