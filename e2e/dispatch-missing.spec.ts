/**
 * F004 T019 — 缺项预检与补齐路径（spec UX-003、AC-003；对照基线稿 B6 / VS-11）；提交后按缺项落 typed failure。
 * F033 T039：返工不再可选（并入「检视不通过 → 回到实现」），第一例改为检视一个读不出的文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { mention, newTask, pickMode, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('检视一个读不出的文件：预检写明读不出与怎么补；硬提交则派工失败并写明原因，不是「启动被中断」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '派工弹窗：缺项')
  await pickMode(page, 'verify')
  await mention(page, 'c:e2e-full')
  await page.fill('[data-dispatch-panel] [data-subject-paths]', 'docs/__并不存在__.md')
  const precheck = page.locator('[data-dispatch-panel] [data-precheck]')
  await precheck.waitFor()
  assert.match(await precheck.innerText(), /读不出来/)
  assert.match(await precheck.locator('[data-precheck-remedy]').innerText(), /确认文件路径存在且可读/)
  await page.fill('[data-orkest-composer-input]', '检视这个文件')
  await page.click('[data-send]')
  const failed = page.locator('[data-dispatch-row][data-dispatch-mode="verify"] [data-dispatch-failure]')
  await failed.waitFor({ timeout: 20_000 })
  assert.equal(await failed.getAttribute('data-dispatch-failure'), 'unreadable_source')
  assert.match(await failed.innerText(), /读不出/)
  // F004-CODE-010：交付前就失败的派工不渲染来源表（否则像是交付了空上下文），写明未交付及原因。
  const given = page.locator('[data-dispatch-row][data-dispatch-mode="verify"] [data-context-given]')
  assert.equal(await given.getAttribute('data-context-given'), 'undelivered')
  assert.match(await given.innerText(), /未交付/)
  assert.equal(await given.locator('[data-given-role]').count(), 0)
  await page.close()
})

test('检视但还没有实现（也没选对象 / 文件）：预检提示先完成一次实现', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '派工弹窗：无可验证结果')
  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="verify"] input')
  await mention(page, 'c:e2e-full')
  const precheck = page.locator('[data-dispatch-panel] [data-precheck]')
  await precheck.waitFor()
  assert.match(await precheck.locator('[data-precheck-remedy]').innerText(), /先完成一次实现/)
  await page.close()
})
