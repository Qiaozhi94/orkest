/**
 * F056-CODE-002 回归测试：固定来源失效时（无论按钮还是回车触发统一 send 入口），以及轮询间隙并发失效时，均阻断派工且零写入。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { checkBoundBriefBeforeSend, checkFindingsStillOpen, effectiveBoundBriefForSend, matchBoundBriefRecommendation, removeBoundBriefEffect, shouldConsumePendingBrief, steerExecutionBlockOf } from '../src/client/composer-brief-guard.ts'
import { patchRoomDraftState, readRoomDraftState } from '../src/client/views/room-draft-store.ts'
import { navigationOf } from '../src/client/views/task/plugin-view-model.ts'

test('F056-CODE-018：追加绑定的 executionId 跨切任务/切 Room 持久保留；原执行结束后重复回车始终阻断且零写入，仅显式重选后放行', () => {
  assert.equal(steerExecutionBlockOf(undefined, []), undefined)
  assert.equal(steerExecutionBlockOf('exe-1', [{ execution_id: 'exe-1', observed_state: 'running' }]), undefined)

  // 1. 在 Room A 绑定追加执行 exe-1 并写入正文，切换任务/Room 后重挂载读取
  const roomId = 'rom_steer_018'
  patchRoomDraftState(roomId, { body: 'stale steer', pickedKeys: ['p:memberA'], steerExecId: 'exe-1' })
  const restored = readRoomDraftState(roomId)
  assert.equal(restored.body, 'stale steer')
  assert.equal(restored.steerExecId, 'exe-1', '切任务/切 Room 重挂载后必须恢复原追加执行身份')

  // 2. 原执行进入终态后，连续多次回车（不清除 steerExecId）必须每次都阻断，写入为 0
  const endedExecs = [{ execution_id: 'exe-1', observed_state: 'completed' }]
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const blocked = steerExecutionBlockOf(readRoomDraftState(roomId).steerExecId, endedExecs)
    assert.match(blocked ?? '', /已结束/u, `第 ${String(attempt)} 次重复回车仍必须阻断`)
  }
  assert.match(steerExecutionBlockOf('exe-gone', [{ execution_id: 'exe-1', observed_state: 'running' }]) ?? '', /已结束/u)

  // 3. 仅在用户显式重选收件人清空 steerExecId 后放行
  patchRoomDraftState(roomId, { steerExecId: undefined })
  assert.equal(steerExecutionBlockOf(readRoomDraftState(roomId).steerExecId, endedExecs), undefined)
})
import { draftFor } from '../src/client/dispatch-model.ts'
import { linkExtrasOf } from '../src/client/views/composer-model.ts'

test('F056-CODE-009：前端 draftFor 与 previewExtras（linkExtrasOf）在改选 comboInstanceId / recommendationId / dropFindingBrief 时变化并分配新键', () => {
  let seq = 0
  const nextId = (): string => `msg-${++seq}`
  const base = { roomId: 'rom-1', body: '修 bug', targets: ['c:codex'], mode: 'implement' as const, override: { removed: [], expanded: false }, chosenSubject: undefined, marks: [] }
  const d1 = draftFor(undefined, base, undefined, nextId)
  const retry = draftFor(d1, base, undefined, nextId)
  assert.equal(retry.id, d1.id, '原样重试必须复用同一 clientMessageId')
  const toNew = draftFor(d1, { ...base, comboInstanceId: 'new' }, undefined, nextId)
  assert.notEqual(toNew.id, d1.id, '改为新开实例必须分配新 clientMessageId')
  const toDrop = draftFor(toNew, { ...base, comboInstanceId: 'new', recommendationId: 'rec-1', dropFindingBrief: true }, undefined, nextId)
  assert.notEqual(toDrop.id, toNew.id, '变更推荐关联或剥离发现材料必须分配新 clientMessageId')
  assert.deepEqual(linkExtrasOf({ pickedInstance: 'new', recommendationId: undefined, briefDroppedFor: undefined }), { comboInstanceId: 'new' })
  assert.deepEqual(linkExtrasOf({ pickedInstance: 'inst-2', recommendationId: undefined, briefDroppedFor: undefined }), { comboInstanceId: 'inst-2' })
})

test('F056-CODE-004：同一 Room 有两条带发现摘要的推荐时，按精确 dispatchId 命中且绝不错选另一条', () => {
  const dispatches = [
    { dispatch_id: 'dsp-1', state: 'proposed', finding_brief: { finding_ids: ['f-1'] } },
    { dispatch_id: 'dsp-2', state: 'proposed', finding_brief: { finding_ids: ['f-2'] } },
  ]
  const exact = matchBoundBriefRecommendation(dispatches, { taskId: 'tsk-1', dispatchId: 'dsp-1', findingIds: ['f-1'], summaryText: '发现1' })
  assert.equal(exact?.dispatch_id, 'dsp-1')

  // 若目标推荐尚未同步到当前 Room（或属于另一 Room），绝不退回错选 dsp-2
  const missing = matchBoundBriefRecommendation(dispatches, { taskId: 'tsk-1', dispatchId: 'dsp-other-room', findingIds: ['f-3'], summaryText: '发现3' })
  assert.equal(missing, undefined)

  // 同任务多 Room（R1 与 R2）：R2 绝不能误吞指向 R1 的绑定事件，仅 R1 消费，且 navigationOf 透传 roomId 供 workbench 切 Room
  const payload = { taskId: 'tsk-1', roomId: 'rom-1', dispatchId: 'dsp-1', findingIds: ['f-1'], summaryText: '发现1' }
  assert.equal(shouldConsumePendingBrief('tsk-1', 'rom-2', payload), false, 'R2 不得误吞目标为 R1 的绑定事件')
  assert.equal(shouldConsumePendingBrief('tsk-1', 'rom-1', payload), true, 'R1 应消费指向自己的绑定事件')
  assert.equal(shouldConsumePendingBrief('tsk-2', 'rom-1', payload), false, '不同 taskId 不得消费')
  const plan = navigationOf({ kind: 'room', dispatchId: 'dsp-1', roomId: 'rom-1' })
  assert.ok(plan !== undefined && 'trajectory' in plan)
  assert.equal(plan.trajectory.roomId, 'rom-1')
})

test('F056-CODE-003：移除失效来源必须同步解除推荐关联、标记 briefDroppedFor、重置提交键并完整保留正文', () => {
  const eff = removeBoundBriefEffect({ recommendationId: 'dsp-rec-1', body: '已编辑修复指令' })
  assert.equal(eff.linked, undefined)
  assert.equal(eff.draftMode, undefined)
  assert.equal(eff.briefDroppedFor, 'dsp-rec-1')
  assert.equal(eff.resetDraftId, true)
  assert.equal(eff.body, '已编辑修复指令')
})

test('F056-CODE-002：本地已标失效的固定来源必须直接阻断发送，不触发网络复查也不写入', async () => {
  let recheckCalls = 0
  let invalidMarked = 0
  const gate = await checkBoundBriefBeforeSend(
    { taskId: 'tsk-1', findingIds: ['f-1'], summaryText: '主要发现', invalidReason: '已关闭' },
    async () => { recheckCalls += 1; return { status: 'all_open' } },
    () => { invalidMarked += 1 },
  )
  assert.equal(gate.allowed, false)
  assert.equal(gate.reason, '已关闭')
  assert.equal(recheckCalls, 0)
  assert.equal(invalidMarked, 0)
})

test('F056-CODE-002：复查 503 / 超时 / 部分关闭一律 fail-closed 阻断提交，仅全部有效才放行', async () => {
  const marked: string[] = []
  const brief = { taskId: 'tsk-1', findingIds: ['f-1', 'f-2'], summaryText: '两条主要发现' }

  // 1. 503 服务不可用 → fail-closed 阻断
  const http503 = await checkFindingsStillOpen('tsk-1', ['f-1', 'f-2'], async () => new Response('down', { status: 503 }))
  assert.equal(http503.status, 'unverified')
  const gate503 = await checkBoundBriefBeforeSend(brief, async () => http503, r => { marked.push(r) })
  assert.equal(gate503.allowed, false, '503 时必须 fail-closed 阻断发送')
  assert.match(gate503.reason ?? '', /503/u)

  // 2. 网络异常/超时 → fail-closed 阻断
  const netFail = await checkFindingsStillOpen('tsk-1', ['f-1'], async () => { throw new Error('timeout') })
  assert.equal(netFail.status, 'unverified')
  const gateNet = await checkBoundBriefBeforeSend(brief, async () => netFail, r => { marked.push(r) })
  assert.equal(gateNet.allowed, false, '超时/异常时必须 fail-closed 阻断发送')

  // 3. 部分关闭（f-1 仍开、f-2 已关闭）→ 必须判定 closed 并阻断
  const partialClose = await checkFindingsStillOpen('tsk-1', ['f-1', 'f-2'], async () =>
    new Response(JSON.stringify({ result: { ok: true, value: { findings: [{ items: [{ id: 'f-1', state: 'open' }, { id: 'f-2', state: 'resolved' }] }] } } }), { status: 200 }),
  )
  assert.equal(partialClose.status, 'closed')
  const gatePartial = await checkBoundBriefBeforeSend(brief, async () => partialClose, r => { marked.push(r) })
  assert.equal(gatePartial.allowed, false, '部分关闭必须阻断发送')
  assert.equal(marked.length, 1)

  // 4. 全部有效 → 放行
  const allOpen = await checkFindingsStillOpen('tsk-1', ['f-1', 'f-2'], async () =>
    new Response(JSON.stringify({ result: { ok: true, value: { findings: [{ items: [{ id: 'f-1', state: 'open' }, { id: 'f-2', state: 'sent' }] }] } } }), { status: 200 }),
  )
  assert.equal(allOpen.status, 'all_open')
  assert.equal((await checkBoundBriefBeforeSend(brief, async () => allOpen, () => {})).allowed, true)
  assert.equal((await checkBoundBriefBeforeSend(undefined, async () => partialClose, () => {})).allowed, true)

  // 5. 未显式绑定条但推荐本身带 finding_brief → 同样纳入提交前复查
  const inferred = effectiveBoundBriefForSend({
    boundBrief: undefined,
    taskId: 'tsk-1',
    recommendationId: 'rec-1',
    briefDropped: false,
    dispatches: [{ dispatch_id: 'rec-1', finding_brief: { ids: ['f-1'], text: 'x' } }],
  })
  assert.deepEqual(inferred?.findingIds, ['f-1'])
  assert.deepEqual(effectiveBoundBriefForSend({
    boundBrief: inferred, taskId: 'tsk-1', recommendationId: 'rec-1', briefDropped: false,
    dispatches: [{ dispatch_id: 'rec-1', finding_brief: { ids: ['f-1', 'f-2'], text: 'x' } }],
  })?.findingIds, ['f-1', 'f-2'])
})
