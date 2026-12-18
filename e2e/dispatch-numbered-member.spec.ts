/**
 * F004 T033 — 编号成员显示（design DQ-004；对照基线稿 B2 / VS-08 与 B5 / VS-10）：`<组合> #n` + 「由检视派工创建」。
 * F033 T039：「验证」改称「检视」，并行调研不再可选——第二个编号成员改由再发一次检视得到。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { RoomView, SendResult } from '@qiaozhi/orkest-core-service/types'

import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const env = useEnv()

test('BUG-20261211010：撤销尚未启动的编号成员后，普通续聊回到主理人', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task, room } = await createTaskDirect(page, '撤销编号成员后续聊')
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
  const left = view.dispatches.find(d => d.mode === 'verify')?.target_participant_id
  assert.ok(left)
  assert.notEqual(left, lead?.slice(2))
  assert.equal(view.participants.find(p => p.participant_id === left)?.state, 'left')
  assert.equal(view.dispatches.find(d => d.mode === 'discuss')?.target_participant_id, lead?.slice(2))
  const result = await callRemote<SendResult>(page, 'orkestDispatch/send', {
    input: { roomId: room.room_id, body: '直接指定已退出成员', mode: 'discuss', mentions: [{ participantId: left }], clientMessageId: randomUUID() },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'unknown_target')
  await page.close()
})

test('检视派工的成员显示为 #2，名牌悬停显示来源；再发一次检视得到 #3', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '编号成员')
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
  assert.match(await verify.locator('[data-member-name]').innerText(), /#2$/)
  assert.doesNotMatch(await verify.locator('[data-member-reply-header]').innerText(), /由检视派工创建/u)
  assert.match(await verify.locator('.nameplate').getAttribute('title') ?? '', /由检视派工创建/u)

  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="verify"] input')
  await mention(page, 'p:')
  await page.locator('[data-dispatch-panel] [data-subject-select]').waitFor()
  await page.fill('[data-orkest-composer-input]', '再检视一下')
  await page.click('[data-send]')
  // 等第二条检视行出现再取：`.last()` 在新行渲染前会落到第一条（已完成的 #2）上。
  const again = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]').nth(1)
  await again.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await again.locator('[data-member-name]').innerText(), /#3$/)
  assert.doesNotMatch(await again.locator('[data-member-reply-header]').innerText(), /由检视派工创建/u)
  assert.match(await again.locator('.nameplate').getAttribute('title') ?? '', /由检视派工创建/u)

  await page.click('[data-mention-picker]')
  const options = page.locator('[data-mention-option^="p:"]')
  await options.filter({ hasText: '#2' }).waitFor({ timeout: 10_000 })
  await options.filter({ hasText: '#3' }).waitFor({ timeout: 10_000 })
  const labels = await options.allInnerTexts()
  assert.ok(labels.some(l => /#2/.test(l)) && labels.some(l => /#3/.test(l)), labels.join(' | '))
  await page.close()
})
