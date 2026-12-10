/**
 * BUG-20261017016：长消息默认折叠；停在底部时新出现的待审批卡自动可见；往上翻后待审批在视口外，浮出「有 N 项待你处理 ↓」，点了跳过去。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { clearComposer, lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

/** 待审批卡是否在时间线滚动区的可视范围内（部分可见也算）。 */
async function pendingVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const card = document.querySelector('[data-approval-card][data-approval-status="pending"]')
    const root = document.querySelector('[data-timeline]')
    let scroller: HTMLElement | null = root?.parentElement ?? null
    while (scroller !== null && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    if (card === null || scroller === null) return false
    const r = card.getBoundingClientRect()
    const v = scroller.getBoundingClientRect()
    return r.bottom > v.top && r.top < v.bottom
  })
}

async function scrollTimelineTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    let s: HTMLElement | null = document.querySelector('[data-timeline]')?.parentElement ?? null
    while (s !== null && !['auto', 'scroll'].includes(getComputedStyle(s).overflowY)) s = s.parentElement
    if (s !== null) s.scrollTop = 0
  })
}

test('BUG-20261017016：长消息折叠可展开；新审批卡跟到可见；翻到上面时浮出跳转提示', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `阅读辅助 ${String(Date.now())}`)
  const long = Array.from({ length: 20 }, (_, i) => `第 ${String(i + 1)} 条需求：校验规则要写清楚。`).join('\n')
  await send(page, `${long}\n[long]`, ['c:e2e-full'])
  const msg = page.locator('[data-message][data-from="user"]').last()
  await msg.locator('[data-message-long="collapsed"]').waitFor({ timeout: 15_000 })
  await msg.locator('[data-message-expand]').click()
  await msg.locator('[data-message-long="open"]').waitFor({ timeout: 5_000 })
  await msg.locator('[data-message-expand]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })

  await clearComposer(page)
  await send(page, '清理构建目录 [approval]', ['p:'])
  await page.locator('[data-approval-card][data-approval-status="pending"]').waitFor({ timeout: 20_000 })
  await page.waitForTimeout(800)
  assert.equal(await pendingVisible(page), true, '停在底部时新审批卡自动可见')

  await scrollTimelineTop(page)
  const jump = page.locator('[data-pending-jump]')
  await jump.waitFor({ timeout: 5_000 })
  assert.match(await jump.innerText(), /有 1 项待你处理/u)
  await jump.click()
  await page.waitForTimeout(800)
  assert.equal(await pendingVisible(page), true, '点跳转后审批卡可见')
  await page.waitForTimeout(1200)
  assert.equal(await jump.count(), 0, '可见后提示消失')
  await page.close()
})
