/**
 * BUG-20261017002：执行中常显当前步骤（替代「思考中…」）；过程折叠区标题是分类计数、展开是人话摘要；提交类命令单独提示；
 * 已应答的审批卡排在正文之后。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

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
