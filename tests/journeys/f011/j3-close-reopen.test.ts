/**
 * F011 T103 [TEST] 旅程 J3（`US-004`、`AC-010`）：关闭（有在飞、含交付中）→ 重新打开。
 *
 * 任务有三个会话：主会话（一条已结算实现 + 一条正在交给执行器的派工）、第二个会话（成员在跑）、第三个会话（用户已结束）。
 * 预览列出在跑成员与交付中项 → 确认关闭：交付中的等它交出去再停、在跑的停下、全部到终态才写关闭；无决定性事件的已结算实现判 adopted；
 * 活跃会话随任务结束 → 已关闭任务拒绝派工 → 重新打开：只恢复随任务结束的两个会话，用户结束的保持结束，采纳不回落，可以继续派工。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { at, CLAUDE, CODEX, openTaskRoom, reload, send, sendAndDeliver, sendDeliverAndAnswer } from '../f004/helpers.ts'
import { createF011Journey, ok } from './harness.ts'

test('J3：关闭（在飞 + 交付中）→ 重新打开：先停再关、采纳不回落、只恢复随任务结束的会话', async () => {
  const j = await createF011Journey()
  try {
    const { h, lifecycle } = j
    const executors = h.raw.executors
    // 停止请求到达后执行器随即报 stopped。
    const realStop = executors.stop.bind(executors)
    executors.stop = async req => { await realStop(req); setTimeout(() => { void h.executor.emit(req.sessionId, { kind: 'status', state: 'stopped', ...at }) }, 5) }

    const { task, room } = await openTaskRoom(h, '把 README 的安装段补全')
    const impl = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 写安装段', mentions: [CODEX], mode: 'implement' }, '写好了。')
    assert.equal(reload(h, impl.dispatch_id).adoption, 'pending')

    // 第二个会话：成员在跑。
    const second = ok(await lifecycle.startRoom({ taskId: task.task_id, body: '@claude 调研一下', mentions: [CLAUDE], mode: 'discuss', clientMessageId: 'r2-1', idempotencyKey: 'room-2' }))
    await h.elapseStartWindow()
    const running = second.send.ok ? reload(h, second.send.dispatches[0]!.dispatch_id) : undefined
    assert.equal(running?.state, 'submitted')
    // 第三个会话：用户结束。
    const third = ok(await lifecycle.startRoom({ taskId: task.task_id, body: '@claude 随便聊聊', mentions: [CLAUDE], mode: 'discuss', clientMessageId: 'r3-1', idempotencyKey: 'room-3' }))
    await h.elapseStartWindow()
    const chat = third.send.ok ? third.send.dispatches[0]! : undefined
    await h.executor.emit(h.raw.store.get('executions', executionIdOf(chat!.dispatch_id))!.executor_session_id, { kind: 'turn_completed', ...at })
    const endFp = ok(await lifecycle.previewWindDown({ scope: { roomId: third.room.room_id }, action: 'end_room' })).fingerprint
    ok(await lifecycle.endRoom({ roomId: third.room.room_id, fingerprint: endFp, idempotencyKey: 'end-3' }))

    // 主会话：一条讨论正在交给执行器（续派同一成员走 continue；挂住它 → handing_off）。用讨论而非实现：同成员续作实现会把
    // 第一条实现取代为永久 pending（F004 第 6 行），讨论不是决定性事件。
    let releaseStart!: () => void
    const startGate = new Promise<void>(resolve => { releaseStart = resolve })
    const realContinue = executors.continue.bind(executors)
    executors.continue = async req => { await startGate; return realContinue(req) }
    const handing = await send(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 聊聊下一段', mentions: [CODEX], mode: 'discuss' })
    const delivering = h.elapseStartWindow()
    const handingOff = async () => ok(await lifecycle.previewWindDown({ scope: { taskId: task.task_id }, action: 'close' })).inFlight.some(x => x.dispatchId === handing.dispatch_id && x.phase === 'handing_off')
    for (let i = 0; i < 200 && !await handingOff(); i++) await new Promise(r => setTimeout(r, 5))
    const preview = ok(await lifecycle.previewWindDown({ scope: { taskId: task.task_id }, action: 'close' }))
    assert.deepEqual(preview.inFlight.map(x => [x.dispatchId, x.phase]).sort(), [[running!.dispatch_id, 'submitted'], [handing.dispatch_id, 'handing_off']].sort())

    const closing = lifecycle.closeTask({ taskId: task.task_id, fingerprint: preview.fingerprint, idempotencyKey: 'close-1' })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(h.raw.store.get('tasks', task.task_id)?.lifecycle, 'open', '交付中的还没交出去：不写关闭')
    releaseStart()
    await delivering
    const closed = ok(await closing)
    assert.equal(closed.lifecycle, 'closed')
    for (const id of [running!.dispatch_id, handing.dispatch_id]) assert.equal(reload(h, id).state, 'settled', `${id} 已停`)
    assert.equal(reload(h, impl.dispatch_id).adoption, 'adopted', '关闭即采纳')
    const rooms = (id: string) => h.raw.store.get('rooms', id)!
    assert.deepEqual([rooms(room.room_id).end_reason, rooms(second.room.room_id).end_reason, rooms(third.room.room_id).end_reason], ['task_lifecycle', 'task_lifecycle', 'user'])
    const refused = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-3', body: '@codex', mentions: [CODEX], mode: 'implement' })
    assert.equal(refused.ok ? undefined : refused.code, 'task_closed')

    // 重新打开：只恢复随任务结束的两个会话；采纳不回落；可以继续派工。
    executors.continue = realContinue
    ok(await lifecycle.reopenTask({ taskId: task.task_id, idempotencyKey: 'reopen-1' }))
    assert.deepEqual([rooms(room.room_id).state, rooms(second.room.room_id).state, rooms(third.room.room_id).state], ['active', 'active', 'ended'])
    assert.equal(reload(h, impl.dispatch_id).adoption, 'adopted')
    const again = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-4', body: '@claude 接着做', mentions: [CLAUDE], mode: 'implement' })
    assert.equal(again.state, 'submitted')
  } finally { await j.close() }
})
