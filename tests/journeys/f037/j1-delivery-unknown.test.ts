/**
 * T101 [TEST] · 旅程 J1：交付结果不明全链路（US-001；AC-001、AC-007、AC-009）。承接 T006（对账）、T007（三处文案）。
 *
 * 支架：F035 的 harness（真实 storage-domain、sessions、JSONL 与接管事务；替身只有 CLI 适配器）。
 * - 编号成员：先让 Claude 默认成员完成一次实现，再按组合 @codex 发「检视」——检视映射为编号成员、一律新会话。
 * - 交付窗口：`holdOpen()` 让检视的首轮 open 挂起。此时 `handing_off` 已写、锚点已落盘、ExecutionRef 未写；
 *   不放行就关闭宿主，即「窗口内崩溃」。
 * - 写坏日志：旧宿主关闭后把该会话 JSONL 的 header 行写坏，同目录重开；真实上游读盘抛 `SessionPersistenceCorruptionError`
 *   （只改中间某行不够：上游把写坏的末行当作没写完的尾巴丢掉，结论变成「可读、无锚点」）。
 *
 * harness 经 `@qiaozhi/orkest-core-service` 的构建产物（lib）装配 Core：对账改动须先 `npm run build:core-service` 才反映到本旅程。
 * 对账与文案分成两个子测试，各自对应 T006 / T007，失败时能看出是哪一段回退。
 */
import assert from 'node:assert/strict'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { accepted, CLAUDE, CODEX, createHarness, stamp, waitFor } from '../f035/harness.ts'
import type { Harness } from '../f035/harness.ts'

/** spec UX-001 的三处文案（design §6 给出「这次给了它什么」的完整句）。 */
const FAILURE_TEXT = '交付结果不明：重启时读不出成员会话日志，成员可能已收到并执行——先看工作区再决定是否重派'
const CONTEXT_GIVEN_TEXT = '这次给了它什么：交付结果不明——无法确认执行器是否收到了这次的上下文'
const TRAJECTORY_TEXT = '交付结果不明：没有执行记录，无法显示轨迹'
const FORBIDDEN = ['未交付', '没有交给执行器', '执行器没有收到任何上下文']

async function sessionLogOf(home: string, sessionId: string): Promise<string> {
  const root = join(home, 'sessions')
  for (const dir of await readdir(root)) {
    const file = join(root, dir, sessionId, 'session.v4.jsonl')
    try { await readFile(file); return file } catch { /* 不在这个工作区目录下 */ }
  }
  assert.fail(`找不到会话 ${sessionId} 的 JSONL`)
}

async function settledImplementation(h: Harness, roomId: string): Promise<string> {
  const sent = accepted(await h.services.dispatch.send({ roomId, clientMessageId: 'impl-1', body: '@claude 补全安装段', mentions: [{ comboRef: CLAUDE }], mode: 'implement' }))
  assert.ok(sent.ok)
  const d = sent.dispatches[0]!
  await waitFor(async () => (await h.view(roomId)).executions.some(e => e.dispatch_id === d.dispatch_id), '实现交付')
  const exec = await h.execution(roomId, d.dispatch_id)
  await h.emit(exec.executor_session_id, { kind: 'text', delta: '安装段已补全。', ...stamp })
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...stamp })
  await h.ended(roomId, d.dispatch_id)
  await waitFor(async () => (await h.view(roomId)).dispatches.find(x => x.dispatch_id === d.dispatch_id)?.state === 'settled', '实现结算')
  return d.dispatch_id
}

test('J1 交付窗口内崩溃 + 会话日志写坏 → 交付结果不明（编号成员、真实 JSONL）', async t => {
  const h = await createHarness()
  try {
    const { room } = await h.room('F037 J1 交付结果不明')
    const roomId = room.room_id
    const subject = await settledImplementation(h, roomId)

    h.holdOpen()
    const sent = accepted(await h.services.dispatch.send({
      roomId, clientMessageId: 'verify-1', body: '@codex 检视安装段', mentions: [{ comboRef: CODEX }], mode: 'verify', subjectDispatchId: subject,
    }))
    assert.ok(sent.ok)
    const d = sent.dispatches[0]!
    const handingOff = () => h.store.list('operations').find(o => o.dispatch_id === d.dispatch_id && o.phase === 'handing_off')
    await waitFor(() => h.opened.some(o => o.executorId === 'codex') && handingOff() !== undefined, '检视停在交付窗口（open 已进入、handing_off 已写）')
    const opId = handingOff()!.operation_id
    const intent = handingOff()!.intent as { session_id?: string; mode?: string }
    assert.equal(intent.mode, 'start', '编号成员一律新会话')
    const sessionId = intent.session_id
    assert.ok(sessionId, 'handing_off intent 带会话 id')
    assert.equal((await h.view(roomId)).executions.some(e => e.dispatch_id === d.dispatch_id), false, '窗口内：ExecutionRef 未写')
    const numbered = d.target_participant_id
    assert.ok((await h.view(roomId)).participants.some(p => p.participant_id === numbered && p.state === 'active'), '检视目标是新建的编号成员')

    const codexOpensBefore = h.opened.filter(o => o.executorId === 'codex').length
    const logFile = await sessionLogOf(h.home, sessionId)
    await h.restart(async () => {
      const text = await readFile(logFile, 'utf8')
      assert.ok(text.includes('"type":"session"'), '会话 JSONL 已有 header（锚点先落盘再 open）')
      await writeFile(logFile, text.replace('"type":"session"', '"type":"session",CORRUPT'))
    })
    await assert.rejects(h.read(sessionId), (e: Error) => e.name === 'SessionPersistenceCorruptionError', '前提：重开后真实上游读该会话抛损坏错误')

    await t.test('对账：failed(delivery_unknown)、无 ExecutionRef、不重发、编号成员仍 active', async () => {
      const view = await h.view(roomId)
      const after = view.dispatches.find(x => x.dispatch_id === d.dispatch_id)
      assert.deepEqual([after?.state, after?.failure_code], ['failed', 'delivery_unknown'], '读不出日志：交付结果不明，而不是「未交给执行器」')
      const op = h.store.list('operations').find(o => o.operation_id === opId)
      assert.deepEqual([op?.state, op?.outcome], ['failed', 'delivery_unknown'], 'operation 失败码同为 delivery_unknown')
      assert.equal(view.executions.filter(e => e.dispatch_id === d.dispatch_id).length, 0, '读不出时不补写 ExecutionRef')
      assert.equal(after?.submitted_at, undefined, '读不出时不写 submitted')
      assert.equal(h.opened.filter(o => o.executorId === 'codex').length, codexOpensBefore, '执行器未被再次调用 start / continue（不自动重派）')
      assert.equal(view.participants.find(p => p.participant_id === numbered)?.state, 'active', '编号成员可能已执行：不置 left')
    })

    await t.test('三处文案：派工失败行、「这次给了它什么」、轨迹副栏', async () => {
      const view = await h.view(roomId)
      const after = view.dispatches.find(x => x.dispatch_id === d.dispatch_id)
      assert.ok(after)
      const copy = await import('../../../packages/core-ui/src/client/copy.ts') as Record<string, unknown>
      const trajectory = await import('../../../packages/core-ui/src/client/views/task/trajectory-model.ts') as Record<string, unknown>
      const failureCopy = copy.FAILURE_COPY as Readonly<Record<string, string>>
      const contextGivenUndeliveredText = copy.contextGivenUndeliveredText as ((dispatch: typeof after) => string) | undefined
      const trajectoryTargetOf = trajectory.trajectoryTargetOf as (v: typeof view, chosen: string | undefined) => { kind: string }
      const trajectoryCopy = trajectory.TRAJECTORY_COPY as Readonly<Record<string, string>>

      const failureLine = failureCopy[after.failure_code ?? '']
      assert.equal(failureLine, FAILURE_TEXT, '派工失败行')
      const target = trajectoryTargetOf(view, after.dispatch_id)
      assert.equal(target.kind, 'delivery_unknown', '轨迹副栏选中这条派工：结果不明目标，不是「还没有交给执行器」')
      assert.equal(trajectoryCopy.deliveryUnknown, TRAJECTORY_TEXT, '轨迹副栏文案')
      assert.equal(typeof contextGivenUndeliveredText, 'function', 'copy.ts 导出 contextGivenUndeliveredText')
      const contextGiven = contextGivenUndeliveredText!(after)
      assert.equal(contextGiven, CONTEXT_GIVEN_TEXT, '「这次给了它什么」')
      for (const text of [failureLine, contextGiven, trajectoryCopy.deliveryUnknown]) {
        for (const word of FORBIDDEN) assert.ok(!text!.includes(word), `「${text}」不得含「${word}」`)
      }
    })
  } finally { await h.close() }
})
