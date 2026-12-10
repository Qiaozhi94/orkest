/**
 * CODE-013 — 换新会话要告知（spec FR-006：「时间线写明『原会话不可用，已新开会话』」）。
 * 造法：上一次派工的来源消息记录丢失（重启时删掉）→ 无法按增量续用原会话 → 续派换新会话（记 rotated_from_session_id）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import type { Page } from 'playwright'

import { clearComposer, lastDispatch, mention, newTask, pickMode, send, SKIP, stopViaComposer, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'
import { backToTasks, openDiagnostics, openRuntime, openTab } from './support/runtime.ts'

const env = useEnv()

test('续派换了新会话：新派工的成员消息上写明「原会话不可用，已新开会话」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '换会话：来源丢失')
  await send(page, '先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const firstId = await lastDispatch(page).getAttribute('data-dispatch-row') ?? ''
  await page.close()
  const { root } = env.current.dsh
  await env.current.dsh.restart(async () => {
    const dir = join(root, 'storages', 'orkest_core', 'messages')
    for (const f of await readdir(dir)) await rm(join(dir, f))
  })
  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("换会话：来源丢失")')
  await again.locator('[data-dispatch-row]').first().waitFor({ timeout: 20_000 })
  // F033：实现之后默认行为是检视（冷启动新成员），这里测的是同一成员续派换会话，显式选「实现」。
  await pickMode(again, 'implement')
  await mention(again, 'p:')
  await again.fill('[data-orkest-composer-input]', '接着做')
  await again.click('[data-send]')
  // 来源丢失的旧派工成了悬挂引用、排到时间线末尾：按 id 区分新旧两行。
  await again.locator(`[data-dispatch-row]:not([data-dispatch-row="${firstId}"])`).waitFor({ timeout: 10_000 })
  const row = again.locator(`[data-dispatch-row]:not([data-dispatch-row="${firstId}"])`)
  await row.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const notice = row.locator('[data-session-rotated]')
  assert.equal(await notice.count(), 1)
  assert.match(await notice.innerText(), /原会话不可用，已新开会话/)
  assert.equal(await again.locator(`[data-dispatch-row="${firstId}"] [data-session-rotated]`).count(), 0, '第一次派工没有换会话')
  await again.close()
})

// ---------------------------------------------------------------- F014 T105（US-005；AC-013 / AC-015）旅程 J5：长会话提示与带摘要换会话

/** 占用 85%（≥ 阈值 80%）的第一轮；回答里写着 CLI 会话 id。返回 Room id、参与者与会话 id。 */
async function longMember(page: Page, goal: string): Promise<{ roomId: string; session: string; firstRow: string }> {
  const { task, room } = await createTaskDirect(page, goal)
  await page.locator(`[data-task-row="${task.task_id}"]`).click()
  await page.waitForSelector(`[data-task-title]:has-text("${goal}")`)
  await pickMode(page, 'discuss')
  await send(page, '[echo-session] [context:170000/200000] 第一轮', ['c:e2e-full'])
  const row = lastDispatch(page)
  await row.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  return { roomId: room.room_id, session: sessionOf(await row.locator('[data-answer="complete"]').innerText()), firstRow: await row.getAttribute('data-dispatch-row') ?? '' }
}

const sessionOf = (answer: string): string => {
  const m = /会话=(\S+)/u.exec(answer)
  if (m === null) throw new Error(`回答里没有会话 id：${answer}`)
  return m[1] as string
}

/** 给已有成员续派（讨论），等回答。 */
async function follow(page: Page, body: string): Promise<import('playwright').Locator> {
  const before = await page.locator('[data-dispatch-row]').count()
  await clearComposer(page)
  await pickMode(page, 'discuss')
  await mention(page, 'p:')
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 10_000 })
  const row = lastDispatch(page)
  await row.locator('[data-answer="complete"], [data-answer="failed"], [data-answer="unavailable"], [data-dispatch-failure]').first().waitFor({ timeout: 30_000 })
  return row
}

async function confirmRotation(page: Page): Promise<void> {
  await page.locator('[data-session-note="long"] [data-session-rotate]').click()
  const confirm = page.locator('[data-session-confirm]')
  await confirm.waitFor({ timeout: 5_000 })
  assert.match(await confirm.innerText(), /换新会话/)
  assert.match(await confirm.innerText(), /摘要没写成就不换/)
  await confirm.locator('[data-session-confirm-ok]').click()
}

test('J5 / AC-013：占用超阈值时成员卡与进程行出现「会话较长」，派工不受阻、不自动换；确认后摘要派工在旧会话写，下一次派工落新会话且「这次给了它什么」带摘要；旧会话历史可读', { skip: SKIP, timeout: 120_000 }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  const { session, firstRow } = await longMember(page, '长会话主线')
  const note = page.locator('[data-session-note="long"]')
  await note.waitFor({ timeout: 10_000 })
  assert.match(await note.innerText(), /会话较长 · 85%/)
  assert.match(await note.locator('[title]').first().getAttribute('title') ?? '', /170,000 \/ 200,000 token/, '占用读数')

  // 运行时进程行同一提示。
  await openRuntime(page)
  await openTab(page, 'e2e-full')
  const proc = page.locator(`[data-member-process="${await memberSessionOfRow(page)}"]`)
  await proc.locator('[data-session-note="long"]').waitFor({ timeout: 30_000 })
  assert.match(await proc.innerText(), /会话较长 · 85%/)
  await backToTasks(page)
  await page.click('[data-task-row]:has-text("长会话主线")')
  await page.locator('[data-session-note="long"]').waitFor({ timeout: 15_000 })

  // 提示不阻止派工、不自动换会话。
  const second = await follow(page, '[echo-session] [context:172000/200000] 第二轮')
  assert.equal(sessionOf(await second.locator('[data-answer="complete"]').innerText()), session, '提示不自动换会话')
  assert.equal(await second.locator('[data-session-rotated]').count(), 0)

  await confirmRotation(page)
  const summaryEvent = page.locator('[data-session-event]')
  await summaryEvent.waitFor({ timeout: 10_000 })
  assert.match(await summaryEvent.innerText(), /换会话前的交接摘要/)
  const pending = page.locator('[data-session-note="pending"]')
  await pending.waitFor({ timeout: 20_000 })
  assert.match(await pending.innerText(), /下次派工将换新会话 ·\s*撤销/)
  const summaryPrompt = dsh.fakeEvents().filter(e => e.ev === 'continue' && e.sessionId === session).map(e => e.prompt ?? '').find(p => p.includes('请写一份交接摘要'))
  assert.ok(summaryPrompt !== undefined, '摘要派工在旧会话里（续用原 CLI 会话）')
  assert.match(await page.locator('[data-dispatch-row]').last().locator('[data-answer="complete"]').innerText(), new RegExp(`交接摘要：SUMMARY-${session}`), '摘要作为一条普通回答出现在 Room')

  const next = await follow(page, '[echo-session] 换会话后的第一轮')
  const nextAnswer = await next.locator('[data-answer="complete"]').innerText()
  const newSession = sessionOf(nextAnswer)
  assert.notEqual(newSession, session, '落在新 CLI 会话')
  const rotated = next.locator('[data-session-rotated]')
  assert.equal(await rotated.getAttribute('data-session-rotated'), 'summary')
  assert.match(await rotated.innerText(), /已换到新会话，带上了交接摘要/)
  const opened = dsh.fakeEvents().find(e => e.ev === 'open' && e.sessionId === newSession)
  assert.equal(opened?.resume, undefined, '新会话是新建的，不是续接')
  assert.ok((opened?.prompt ?? '').includes(`SUMMARY-${session}`), '摘要真的进了新会话的提示词')

  await next.locator('[data-context-given] summary').click()
  const given = next.locator('[data-context-given] [data-given-role="session_summary"]')
  await given.waitFor({ timeout: 5_000 })
  assert.match(await given.innerText(), /交接摘要|的回答/)

  // 换会话不改历史；此后续用新会话。
  assert.match(await page.locator(`[data-dispatch-row="${firstRow}"] [data-answer="complete"]`).innerText(), new RegExp(`会话=${session}`), '旧会话的回答照旧可读')
  const again = await follow(page, '[echo-session] 第二轮')
  assert.equal(sessionOf(await again.locator('[data-answer="complete"]').innerText()), newSession, '只换一次')
  assert.equal(await again.locator('[data-session-rotated]').count(), 0)
  await page.close()
})

test('J5 / AC-013：摘要派工失败不换会话，说明「未换会话：…」，成员续用旧会话', { skip: SKIP, timeout: 90_000 }, async () => {
  const dsh = env.current.dsh
  await dsh.setControl({ summaryMode: 'fail' })
  const page = await env.current.open()
  try {
    const { session } = await longMember(page, '长会话：摘要失败')
    await page.locator('[data-session-note="long"]').waitFor({ timeout: 10_000 })
    await confirmRotation(page)
    const failed = page.locator('[data-session-failed]')
    await failed.waitFor({ timeout: 20_000 })
    assert.match(await failed.innerText(), /^未换会话：写交接摘要失败/)
    assert.equal(await page.locator('[data-session-note="pending"]').count(), 0, '没有「下次派工将换新会话」')
    await dsh.setControl({ summaryMode: undefined })
    const next = await follow(page, '[echo-session] 接着做')
    assert.equal(sessionOf(await next.locator('[data-answer="complete"]').innerText()), session, '续用旧会话')
    assert.equal(await next.locator('[data-session-rotated]').count(), 0)
  } finally {
    await dsh.setControl({ summaryMode: undefined })
    await page.close()
  }
})

test('J5 / AC-013：摘要派工被停止不换会话，说明原因；待生效期间可撤销，撤销后续用旧会话', { skip: SKIP, timeout: 90_000 }, async () => {
  const dsh = env.current.dsh
  await dsh.setControl({ summaryMode: 'hold' })
  const page = await env.current.open()
  try {
    const { session } = await longMember(page, '长会话：摘要被停止')
    await page.locator('[data-session-note="long"]').waitFor({ timeout: 10_000 })
    await confirmRotation(page)
    await page.locator('[data-session-note="writing"]').waitFor({ timeout: 15_000 })
    assert.match(await page.locator('[data-session-note="writing"]').innerText(), /正在写交接摘要…/)
    await stopViaComposer(page)
    const failed = page.locator('[data-session-failed]')
    await failed.waitFor({ timeout: 15_000 })
    assert.match(await failed.innerText(), /未换会话：写交接摘要时被停止/)
    await dsh.setControl({ summaryMode: undefined })
    const next = await follow(page, '[echo-session] [context:170000/200000] 接着做')
    assert.equal(sessionOf(await next.locator('[data-answer="complete"]').innerText()), session, '被停止后续用旧会话')

    // 重新发起：这次写成，待生效 → 撤销 → 下一次派工照旧续用当前会话。
    await page.locator('[data-session-note="long"]').waitFor({ timeout: 10_000 })
    await confirmRotation(page)
    const pending = page.locator('[data-session-note="pending"]')
    await pending.waitFor({ timeout: 20_000 })
    await pending.locator('[data-session-cancel]').click()
    await page.locator('[data-session-note="pending"]').waitFor({ state: 'detached', timeout: 10_000 })
    const after = await follow(page, '[echo-session] 撤销之后')
    assert.equal(sessionOf(await after.locator('[data-answer="complete"]').innerText()), session, '撤销后不换会话')
    assert.equal(await after.locator('[data-session-rotated]').count(), 0)
  } finally {
    await dsh.setControl({ summaryMode: undefined })
    await page.close()
  }
})

test('AC-013 / FR-016：摘要派工不使待确认推荐过期、不触发协调调用、不产生「已完成」提醒；普通派工照常使推荐过期（对照）', { skip: SKIP, timeout: 90_000 }, async () => {
  const page = await env.current.open()
  const { task, room } = await createTaskDirect(page, '长会话：摘要不算推进')
  await page.locator(`[data-task-row="${task.task_id}"]`).click()
  await page.waitForSelector('[data-task-title]:has-text("长会话：摘要不算推进")')
  await pickMode(page, 'discuss')
  await send(page, '[context:170000/200000] [handoff:e2e-limited:plan] 第一轮', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const rec = page.locator('[data-recommendation-row][data-state="pending"]')
  await rec.waitFor({ timeout: 15_000 })
  const recId = await rec.getAttribute('data-recommendation-row') ?? ''
  const viewOf = (): Promise<{ coordinatorCalls: readonly unknown[]; dispatches: readonly { dispatch_id: string; purpose?: string; state: string; recommendation_outcome?: string }[] }> => callRemote(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
  const callsBefore = (await viewOf()).coordinatorCalls.length

  await page.locator('[data-session-note="long"]').waitFor({ timeout: 10_000 })
  await confirmRotation(page)
  await page.locator('[data-session-note="pending"]').waitFor({ timeout: 20_000 })
  // 摘要结束后给协调链路一点时间：应当什么都不发生。
  await page.waitForTimeout(1500)
  const after = await viewOf()
  const summary = after.dispatches.find(d => d.purpose === 'session_summary')
  assert.equal(summary?.state, 'settled', '摘要派工已结算')
  assert.equal(after.coordinatorCalls.length, callsBefore, '摘要结束不触发协调调用')
  assert.equal(await page.locator(`[data-recommendation-row="${recId}"]`).getAttribute('data-state'), 'pending', '摘要派工的提交不使待确认推荐过期')
  assert.equal(await page.locator(`[data-attention-row][data-source-key*="${summary?.dispatch_id ?? '-'}"]`).count(), 0, '摘要结束不产生提醒')

  await clearComposer(page)
  await pickMode(page, 'discuss')
  await mention(page, 'p:')
  await page.fill('[data-orkest-composer-input]', '普通派工')
  await page.click('[data-send]')
  // 启动窗口过后才算提交；对照：普通派工提交后这条推荐过期（记录为准，过期的推荐行不再显示）。
  const deadline = Date.now() + 25_000
  let outcome: string | undefined
  while (Date.now() < deadline && outcome === undefined) {
    outcome = (await viewOf()).dispatches.find(d => d.dispatch_id === recId)?.recommendation_outcome
    await page.waitForTimeout(300)
  }
  assert.equal(outcome, 'expired')
  await page.close()
})

test('AC-013：成员有在飞执行时不发起换会话（接口拒绝），提示等当前执行结束', { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await env.current.open()
  const { roomId } = await longMember(page, '长会话：有在飞')
  await clearComposer(page)
  await pickMode(page, 'discuss')
  await mention(page, 'p:')
  await page.fill('[data-orkest-composer-input]', '[hold] 做着')
  await page.click('[data-send]')
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  const view = await callRemote<{ dispatches: readonly { target_participant_id: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
  const participantId = view.dispatches[0]?.target_participant_id ?? ''
  const refused = await callRemote<{ ok: boolean; code?: string; message?: string }>(page, 'orkestDispatch/rotateMemberSession', { input: { roomId, participantId, idempotencyKey: randomUUID() } })
  assert.equal(refused.ok, false, '有在飞执行时不发起')
  assert.match(refused.message ?? '', /等当前执行结束/)
  await stopViaComposer(page)
  await page.close()
})

test('AC-015 / DR-004：换会话的待生效标记经宿主重启仍在，重启后下一次派工照样换新会话并带摘要', { skip: SKIP, timeout: 120_000 }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  const { session } = await longMember(page, '长会话：重启仍在')
  await page.locator('[data-session-note="long"]').waitFor({ timeout: 10_000 })
  await confirmRotation(page)
  await page.locator('[data-session-note="pending"]').waitFor({ timeout: 20_000 })
  await page.close()
  await dsh.restart()
  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("长会话：重启仍在")')
  await again.locator('[data-session-note="pending"]').waitFor({ timeout: 20_000 })
  const next = await follow(again, '[echo-session] 重启后第一轮')
  const answer = await next.locator('[data-answer="complete"]').innerText()
  assert.notEqual(sessionOf(answer), session, '重启后仍换新会话')
  assert.equal(await next.locator('[data-session-rotated]').getAttribute('data-session-rotated'), 'summary')
  await again.close()
})

/** 运行时进程行的 key 是 dsh 会话 id：取该 tab 第一条带「会话较长」的行所在的会话。 */
async function memberSessionOfRow(page: Page): Promise<string> {
  await openDiagnostics(page)
  const row = page.locator('[data-member-process]', { has: page.locator('[data-session-note="long"]') }).first()
  await row.waitFor({ timeout: 30_000 })
  return await row.getAttribute('data-member-process') ?? ''
}
