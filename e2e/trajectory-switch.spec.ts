/**
 * BUG-20261005002 — 轨迹副栏切换对象（最近一次已交付的派工不断变化）时，不得把已释放的会话引用交给渲染。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261005002：连续派给不同成员、副栏对象接连切换，页面没有「Session reference … is released」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const errors: string[] = []
  page.on('pageerror', e => { errors.push(e.message) })
  await newTask(page, '副栏：对象切换')
  await page.click('[data-layout-mode="inspect"]')
  await send(page, '做一件事', ['c:e2e-full'])
  await page.waitForTimeout(400)
  await send(page, '做另一件事', ['c:e2e-limited'])
  await page.locator('[data-dispatch-row][data-observed="completed"]').nth(1).waitFor({ timeout: 30_000 })
  await send(page, '接着做', ['p:'])
  await page.locator('[data-dispatch-row][data-observed="completed"]').nth(2).waitFor({ timeout: 30_000 })
  await page.click('[data-process-trace] summary')
  await page.locator('[data-trajectory-run]').waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1500)
  assert.deepEqual(errors.filter(m => /is released/.test(m)), [], `页面错误：${errors.join(' | ')}`)
  await page.close()
})
