/**
 * BUG-20261211011：推荐在输入框上方等待操作。可直接发送，也可主动填入可编辑草稿；普通发送不确认旧建议。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { RoomView, SendInput } from '@qiaozhi/orkest-core-service/types'
import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const env = useEnv()

async function recommended(goal: string) {
  const page = await env.current.open()
  await newTask(page, goal)
  // F033：开发实例的实现节点只允许交给检视（出边校验），实现之后的成员建议是检视。
  await send(page, '先做一版 [handoff:e2e-limited:verify]', ['c:e2e-full'])
  const row = page.locator('[data-recommendation-row][data-form="member"][data-state="pending"]')
  await row.waitFor({ timeout: 30_000 })
  return { page, row, id: await row.getAttribute('data-recommendation-row') ?? '' }
}

test('建议停靠在输入框上方，主动填入后才形成草稿；概览仍提供入口', { skip: SKIP }, async () => {
  const { page, row, id } = await recommended('草稿：出现')
  assert.equal(await page.locator('[data-recommendation-card]').count(), 0, '不再有推荐卡')
  assert.equal(await row.getAttribute('data-in-draft'), null)
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '')
  assert.ok(await row.locator('xpath=ancestor::*[@data-composer-advice]').count())
  await row.getByRole('button', { name: '填入草稿' }).click()
  await page.locator(`[data-draft-note="${id}"]`).waitFor({ timeout: 10_000 })
  // BUG-20261012006：行上只有「拒绝」，必须看得出「发送 = 接受」
  assert.equal(await page.locator('[data-send-key="send"]').innerText(), '接受并发送 ▸', '推荐草稿在输入框里时发送键写明是接受')
  assert.equal(await page.locator('[data-mention-chip]').count(), 1, '草稿 @ 一位目标成员')
  assert.match(await page.locator('[data-mention-chip]').innerText(), /e2e-limited|limited/)
  assert.ok((await page.locator('[data-orkest-composer-input]').inputValue()).length > 0, '正文 = 给下一成员的信息')
  assert.match(await page.locator('[data-mode-button]').innerText(), /检视/)
  assert.match(await page.locator('[data-draft-warning]').innerText(), /这段信息来自实现者，可能带入实现过程/)
  assert.equal(await page.locator('[data-tab="room"] [data-tab-count]').getAttribute('data-tab-count'), '1')
  await page.locator('[data-tab="overview"]').click()
  await page.locator('[data-overview-next] [data-recommendation-row]').waitFor({ timeout: 10_000 })
  await page.close()
})

test('原样发出草稿 = 原样确认：推荐转为派工行（同一 id），时间线多一条「我」的消息，推荐行写「已原样确认」，计数消失', { skip: SKIP }, async () => {
  const { page, row, id } = await recommended('草稿：原样发出')
  await row.getByRole('button', { name: '填入草稿' }).click()
  await page.locator(`[data-draft-note="${id}"]`).waitFor({ timeout: 10_000 })
  const myBefore = await page.locator('[data-message][data-from="user"]').count()
  await page.click('[data-send-key="send"]')
  await page.locator(`[data-dispatch-row="${id}"]`).waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-message][data-from="user"]').count(), myBefore + 1, '以「我」的名义写一条消息')
  await page.locator('[data-tab="room"] [data-tab-count]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '', '发出后草稿清空')
  await page.close()
})

test('直接发送建议保留当前收件人与编辑中的消息', { skip: SKIP }, async () => {
  const { page, row, id } = await recommended('建议：直接发送')
  const recipient = await page.locator('[data-mention-chip]').getAttribute('data-mention-chip')
  await page.fill('[data-orkest-composer-input]', '我自己的追问')
  await row.getByRole('button', { name: '直接发送' }).click()
  await page.locator(`[data-dispatch-row="${id}"]`).waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '我自己的追问')
  assert.equal(await page.locator('[data-mention-chip]').getAttribute('data-mention-chip'), recipient)
  await page.close()
})

test('建议不覆盖正在编辑的消息，用户确认后才填入', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '草稿：不覆盖')
  // [slow]：成员 3 秒后才交 handoff——趁这段时间在输入框里写字，推荐落下时输入框非空。
  await send(page, '先做一版 [slow] [handoff:e2e-limited:verify]', ['c:e2e-full'])
  await page.fill('[data-orkest-composer-input]', '我自己写了一半')
  const offer = page.locator('[data-composer-advice] [data-state="pending"]')
  await offer.waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '我自己写了一半', '不覆盖')
  assert.equal(await page.locator('[data-draft-note]').count(), 0, '没替换前不关联推荐')
  page.once('dialog', dialog => { void dialog.accept() })
  await offer.getByRole('button', { name: '填入草稿' }).click()
  assert.notEqual(await page.locator('[data-orkest-composer-input]').inputValue(), '我自己写了一半')
  await page.locator('[data-draft-note]').waitFor({ timeout: 5_000 })
  await page.close()
})

test('拒绝 → 推荐行显示「已拒绝」且不再有动作，草稿随之撤掉', { skip: SKIP }, async () => {
  const { page, row, id } = await recommended('草稿：拒绝')
  await row.getByRole('button', { name: '填入草稿' }).click()
  await row.locator('[data-action="reject"]').click()
  const done = page.locator(`[data-recommendation-row="${id}"][data-state="rejected"]`)
  await done.waitFor({ timeout: 20_000 })
  assert.match(await done.locator('[data-card-outcome]').innerText(), /已拒绝/)
  assert.equal(await done.locator('[data-action]').count(), 0)
  await page.locator('[data-draft-note]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '', '没动过的草稿随推荐撤掉，不留残文')
  assert.match(await page.locator('[data-mention-chip]').innerText(), /full/u)
  await page.close()
})

test('草稿的 @ 被删光 → 不再关联推荐：之后再 @ 一位成员发出是普通派工，推荐仍待确认', { skip: SKIP }, async () => {
  const { page, row, id } = await recommended('草稿：@ 删光')
  await row.getByRole('button', { name: '填入草稿' }).click()
  await page.locator(`[data-draft-note="${id}"]`).waitFor({ timeout: 10_000 })
  await page.locator('[data-mention-chip] button').click()
  assert.equal(await page.locator('[data-draft-note]').count(), 0, '@ 删光后不再关联')
  await mention(page, 'p:')
  await page.fill('[data-orkest-composer-input]', '[hold] 另起一件事')
  await page.click('[data-send-key="send"]')
  await page.locator('[data-dispatch-row]').nth(1).waitFor({ timeout: 20_000 })
  // 派工行可能先于发送回执出现。等本次未再编辑的草稿清空，再独立核对旧建议的归属和显示。
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-orkest-composer-input]')?.value === '', undefined, { timeout: 10_000 })
  assert.equal(await page.locator(`[data-dispatch-row="${id}"]`).count(), 0, '推荐没有被这次发送确认')
  assert.equal(await page.locator(`[data-composer-advice] [data-recommendation-row="${id}"]`).count(), 0, '普通发送后收起旧建议')
  await page.close()
})

test('BUG-20261211011：解除推荐草稿关联后，同一目标和行为的普通消息也恢复默认上下文', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task, room } = await createTaskDirect(page, '推荐上下文隔离')
  await page.locator(`[data-task-row="${task.task_id}"]`).click()
  await pickMode(page, 'implement')
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const lead = await page.locator('[data-mention-chip]').getAttribute('data-mention-chip')
  await pickMode(page, 'discuss')
  await send(page, '讨论下一步 [handoff:e2e-full:implement]', [])
  const offer = page.locator('[data-recommendation-row][data-state="pending"]')
  await offer.waitFor({ timeout: 20_000 })
  const recommendation = await offer.getAttribute('data-recommendation-row')
  await pickMode(page, 'verify')
  await offer.getByRole('button', { name: '放进输入框' }).click()
  await page.locator('[data-draft-note]').waitFor()
  assert.equal(await page.locator('[data-mention-chip]').getAttribute('data-mention-chip'), lead)
  await pickMode(page, 'verify')
  const panel = page.locator('[data-dispatch-panel]')
  await panel.locator('[data-subject-paths]').fill('docs/draft-only.md')
  await panel.locator('[data-mode-tip-button="verify"]').click()
  await panel.locator('[data-scope-expand] input').check()
  await panel.locator('[data-degrade-warning]').waitFor()
  await page.locator('[data-mention-chip] button').click()

  assert.equal(await page.locator('[data-draft-note]').count(), 0)
  assert.equal(await offer.getAttribute('data-state'), 'pending')
  assert.equal(await page.locator('[data-mode-button]').getAttribute('data-mode-button'), 'verify')
  assert.equal(await panel.locator('[data-subject-paths]').inputValue(), '')
  assert.equal(await panel.locator('[data-override-consequence]').count(), 0)
  await panel.locator('[data-subject-select]').waitFor()
  await send(page, '按默认范围做普通检视', [])
  await page.locator('[data-dispatch-row][data-dispatch-mode="verify"] [data-answer="complete"]').waitFor({ timeout: 20_000 })
  const view = await callRemote<RoomView>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
  const review = view.dispatches.find(d => d.mode === 'verify' && d.origin === 'user')
  assert.ok(review)
  assert.notEqual(review.dispatch_id, recommendation, '普通发送独立建派工，不会确认原建议')
  assert.equal(review.context_policy?.overridden, false)
  assert.equal(review.subject_paths?.includes('docs/draft-only.md') ?? false, false)
  await page.close()
})

test('BUG-20261211010/11011：A 的迟到回执保留发给 B 的正文、收件人和范围', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '迟到回执与下一条草稿')
  await pickMode(page, 'discuss')
  await send(page, '准备好成员 A', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const sendUrl = '**/api/orkestDispatch/send'
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(sendUrl, async route => {
    await gate
    await route.continue()
  }, { times: 1 })
  try {
    const requestA = page.waitForRequest(sendUrl)
    await send(page, '给 A，暂缓回执', [])
    await requestA
    const input = page.locator('[data-orkest-composer-input]')
    await input.fill('给 B 的下一条')
    await page.locator('[data-mention-chip] button').click()
    await mention(page, 'c:e2e-limited')
    const targetB = await page.locator('[data-mention-chip]').getAttribute('data-mention-chip')
    assert.ok(targetB?.startsWith('c:e2e-limited'))
    await page.locator('[data-context-settings]').click()
    const panel = page.locator('[data-dispatch-panel]')
    await panel.locator('[data-mode-tip-button="discuss"]').click()
    await panel.locator('[data-scope-expand] input').check()
    release()

    await page.locator('[data-send-key="send"]:enabled').waitFor({ timeout: 20_000 })
    assert.equal(await input.inputValue(), '给 B 的下一条')
    assert.equal(await page.locator('[data-mention-chip]').getAttribute('data-mention-chip'), targetB)
    assert.match(await panel.locator('[data-override-consequence]').innerText(), /已扩大到整个会话/u)
    const requestB = page.waitForRequest(sendUrl)
    await page.locator('[data-send-key="send"]').click()
    const payload = (await requestB).postDataJSON() as { payload: { args: { input: SendInput } } }
    assert.deepEqual(payload.payload.args.input.mentions, [{ comboRef: targetB?.slice(2) }])
    assert.equal(payload.payload.args.input.override?.expanded, true)
    await page.locator('[data-dispatch-row]').nth(2).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  } finally {
    release()
    await page.close()
  }
})

test('BUG-20261004003：从列表进入需要介入的任务时派工行有描边；处理掉之后描边消失，轨迹副栏仍指向该派工', { skip: SKIP }, async () => {
  const page = await env.current.open()
  // 有事待处理：成员完成且没给建议 → 提醒关联到这次派工，从列表进入时它带描边。
  await newTask(page, '描边：待处理时有')
  await send(page, '做完就停，不给建议', ['c:e2e-full'])
  const done = lastDispatch(page)
  await page.locator('[data-attention-row="member_done_no_suggestion"]').waitFor({ timeout: 30_000 })
  const doneId = await done.getAttribute('data-dispatch-row')
  await newTask(page, '描边：别的任务')
  await page.click('[data-task-row]:has-text("描边：待处理时有")')
  const focusedRow = page.locator(`[data-dispatch-row="${doneId}"]`)
  await focusedRow.waitFor({ timeout: 10_000 })
  assert.equal(await focusedRow.getAttribute('data-focused'), 'true', '仍需介入时聚焦描边')
  assert.equal(await focusedRow.evaluate(el => getComputedStyle(el).outlineStyle), 'solid')
  await page.close()

  // 处理掉：从输入框原样发出草稿（= 确认推荐）后，这条派工不再需要介入，描边消失；聚焦本身保留给轨迹副栏。
  const rec = await recommended('描边：处理后消失')
  await newTask(rec.page, '描边：再换一个')
  await rec.page.click('[data-task-row]:has-text("描边：处理后消失")')
  await rec.page.locator('[data-tab="room"]').click()
  await rec.page.locator(`[data-recommendation-row="${rec.id}"]`).getByRole('button', { name: '填入草稿' }).click()
  await rec.page.locator(`[data-draft-note="${rec.id}"]`).waitFor({ timeout: 10_000 })
  await rec.page.click('[data-send-key="send"]')
  const row = rec.page.locator(`[data-dispatch-row="${rec.id}"]`)
  await row.waitFor({ timeout: 20_000 })
  await rec.page.locator('[data-tab="room"] [data-tab-count]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await row.getAttribute('data-focused'), null, '处理完不再标聚焦')
  assert.equal(await row.evaluate(el => getComputedStyle(el).outlineStyle), 'none', '处理完不再有黄色描边')
  if (await rec.page.locator('[data-trajectory-panel]').count() === 0) await rec.page.click('[data-layout-mode="inspect"]')
  assert.equal(await rec.page.locator('[data-trajectory-panel]').getAttribute('data-trajectory-dispatch'), rec.id, '轨迹副栏仍指向该派工')
  await rec.page.close()
})
