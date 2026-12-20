/**
 * F004 T033 / F062 — 检视成员显示与撤销恢复：开发轨检视复用同组合专职检视成员（`<组合> · 检视`，不派生 `#2/#3`），
 * 撤销尚未启动的检视后普通续聊回到主理人，专职检视成员保持 `active` 且拒绝接收非 `verify` 派工。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { RoomView, SendResult } from '@qiaozhi/orkest-core-service/types'

import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const env = useEnv()

test('BUG-20261211010 / F062：撤销尚未启动的检视后普通续聊回到主理人；专职检视保持 active 且拒收 discuss', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task, room } = await createTaskDirect(page, '撤销检视后续聊')
  await page.locator(`[data-task-row="${task.task_id}"]`).click()
  await pickMode(page, 'implement')
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const lead = await page.locator('[data-mention-chip]').getAttribute('data-mention-chip')
  assert.ok(lead?.startsWith('p:'))
  await pickMode(page, 'verify')
  await page.locator('[data-subject-select]').waitFor()
  await send(page, '马上撤销这次检视', [])
  const review = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]')
  await review.locator('[data-undo]').click()
  await review.locator('text=⊘ 已撤销 · 未产生执行记录').waitFor({ timeout: 8_000 })
  await page.locator('[data-orkest-composer-input][aria-description^="发送给主理人"]').waitFor()
  await pickMode(page, 'discuss')
  await send(page, '继续和主理人讨论', [])
  await page.locator('[data-dispatch-row][data-dispatch-mode="discuss"] [data-answer="complete"]').waitFor({ timeout: 20_000 })

  const view = await callRemote<RoomView>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
  const reviewer = view.dispatches.find(d => d.mode === 'verify')?.target_participant_id
  assert.ok(reviewer)
  assert.notEqual(reviewer, lead?.slice(2))
  assert.equal(view.participants.find(p => p.participant_id === reviewer)?.state, 'active', 'F062 专职检视撤销后保持 active')
  assert.equal(view.participants.find(p => p.participant_id === reviewer)?.role, 'reviewer')
  assert.equal(view.dispatches.find(d => d.mode === 'discuss')?.target_participant_id, lead?.slice(2))
  const result = await callRemote<SendResult>(page, 'orkestDispatch/send', {
    input: { roomId: room.room_id, body: '向检视成员发讨论', mode: 'discuss', mentions: [{ participantId: reviewer }], clientMessageId: randomUUID() },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'invalid_input')
  await page.close()
})

test('F062：开发轨检视派工显示为 · 检视，名牌悬停显示来源；同组合再发一次检视复用同一成员（不派生 #2/#3）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '检视成员复用')
  await pickMode(page, 'implement')
  await send(page, '先实现一版', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })

  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="verify"] input')
  await mention(page, 'p:')
  await page.locator('[data-dispatch-panel] [data-subject-select]').waitFor()
  await page.fill('[data-orkest-composer-input]', '验证一下')
  await page.click('[data-send]')
  const verify = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]')
  await verify.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await verify.locator('[data-member-name]').innerText(), / · 检视$/u)
  assert.doesNotMatch(await verify.locator('[data-member-reply-header]').innerText(), /由检视派工创建/u)
  assert.match(await verify.locator('.nameplate').getAttribute('title') ?? '', /由检视派工创建/u)

  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="verify"] input')
  await mention(page, 'p:')
  await page.locator('[data-dispatch-panel] [data-subject-select]').waitFor()
  await page.fill('[data-orkest-composer-input]', '再检视一下')
  await page.click('[data-send]')
  const again = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]').nth(1)
  await again.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await again.locator('[data-member-name]').innerText(), / · 检视$/u)
  assert.doesNotMatch(await again.locator('[data-member-reply-header]').innerText(), /由检视派工创建/u)
  assert.match(await again.locator('.nameplate').getAttribute('title') ?? '', /由检视派工创建/u)

  await page.click('[data-mention-picker]')
  const options = page.locator('[data-mention-option^="p:"]')
  await options.filter({ hasText: '· 检视' }).waitFor({ timeout: 10_000 })
  const labels = await options.allInnerTexts()
  assert.equal(labels.filter(l => /· 检视/u.test(l)).length, 1, labels.join(' | '))
  assert.equal(labels.some(l => /#\d+/u.test(l)), false, labels.join(' | '))
  await page.close()
})
