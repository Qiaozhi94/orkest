/**
 * BUG-20261017002：执行中常显当前步骤（替代「思考中…」）；过程折叠区标题是分类计数、展开是人话摘要；提交类命令单独提示；
 * 已应答的审批卡排在正文之后。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261211009：重开历史任务仍显示默认折叠的过程，且位于最终回复上方', { skip: SKIP }, async () => {
  const title = '历史过程重开'
  const page = await env.current.open()
  await newTask(page, title)
  await send(page, '[tool-hold] 跑长命令', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.close()

  const reopened = await env.current.open()
  await reopened.locator('[data-task-row]').filter({ hasText: title }).click()
  const row = lastDispatch(reopened)
  await row.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const details = row.locator('[data-tool-events]')
  await details.waitFor({ timeout: 20_000 })
  assert.equal(await details.evaluate(el => (el as HTMLDetailsElement).open), false)
  assert.ok(await details.evaluate(el => {
    const answer = el.parentElement?.querySelector('[data-answer="complete"]')
    return answer != null && (el.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  }))
  await details.locator('summary').click()
  assert.equal(await details.locator('li').first().innerText(), '运行 git commit -m wip && sleep 90 && echo done')
  await reopened.close()
})

test('BUG-20261017002：当前步骤、过程摘要与副作用提示', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `过程视图 ${String(Date.now())}`)
  await send(page, '[tool-hold] 跑个长命令', ['c:e2e-full'])
  const step = lastDispatch(page).locator('[data-current-step]')
  await step.waitFor({ timeout: 20_000 })
  assert.match(await step.innerText(), /正在运行 git commit -m wip && sleep 90 && echo done · \d+s/u)
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  assert.equal(await step.count(), 0, '结束后不再显示当前步骤')
  const details = lastDispatch(page).locator('[data-tool-events]')
  assert.equal(await details.evaluate(el => el.hasAttribute('open')), false)
  assert.equal(await details.evaluate(el => {
    const answer = el.parentElement?.querySelector('[data-answer="complete"]')
    return answer !== null && answer !== undefined && (el.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  }), true, '最终回复位于折叠过程之后')
  assert.match(await details.locator('summary').innerText(), /^过程：运行 1 条命令$/u)
  await details.locator('summary').click()
  assert.equal(await details.locator('li').first().innerText(), '运行 git commit -m wip && sleep 90 && echo done')
  assert.match(await lastDispatch(page).locator('[data-side-effects]').innerText(), /成员提交了代码（git commit）/u)
  await page.close()
})

test('BUG-20261017002：已应答的审批卡排在正文之后', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `审批顺序 ${String(Date.now())}`)
  await send(page, '两条命令 [approval-twice]', ['c:e2e-full'])
  for (let i = 0; i < 2; i++) {
    const card = lastDispatch(page).locator('[data-approval-card][data-approval-status="pending"]').first()
    await card.waitFor({ timeout: 20_000 })
    await card.locator('button', { hasText: /允许/u }).first().click()
    await page.waitForTimeout(500)
  }
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const order = await lastDispatch(page).evaluate(row => {
    const bubble = row.querySelector('[data-bubble]')
    return Array.from(bubble?.children ?? []).map(c => (c.matches('[data-answer]') || c.querySelector('[data-answer]') !== null ? 'answer' : c.matches('[data-approval-card]') || c.querySelector('[data-approval-card]') !== null ? 'card' : 'other'))
      .filter(k => k !== 'other')
  })
  assert.deepEqual(order, ['answer', 'card', 'card'])
  await page.close()
})

test('BUG-20261017002 补：先发工具再请求审批时，等审批期间不写「正在运行」；批准后才显示当前步骤', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `等审批不算运行 ${String(Date.now())}`)
  await send(page, '[tool-then-approval] 跑测试', ['c:e2e-full'])
  const card = lastDispatch(page).locator('[data-approval-card][data-approval-status="pending"]')
  await card.waitFor({ timeout: 20_000 })
  await page.waitForTimeout(800)
  assert.equal(await lastDispatch(page).locator('[data-current-step]').count(), 0, '等审批时不显示「正在运行」')
  await card.locator('button', { hasText: /允许/u }).first().click()
  await lastDispatch(page).locator('[data-current-step]').waitFor({ timeout: 10_000 })
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.close()
})
