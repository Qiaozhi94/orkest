/** The existing model-catalog refresh updates the approved depth strip without adding controls to it. */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, SKIP, useEnv } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'

const env = useEnv()
const model = '[data-mention-model^="c:e2e-limited/"]'

test('重新读取模型目录后，选择器按更新后的档位呈现定稿深度区', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '深度：重新读取目录')
  const open = async () => {
    await page.click('[data-mention-picker]')
    await page.locator(model).first().click({ timeout: 30_000 })
  }
  const efforts = () => page.locator('.depths [data-effort]').evaluateAll(els => els.map(el => el.getAttribute('data-effort')))
  const refresh = () => callRemote<{ status: string; reason?: string }>(page, 'orkestProjection/refreshModelEfforts', { input: { executorId: 'e2e-limited' } })
  await open()
  assert.deepEqual(await efforts(), ['low', 'high'])
  assert.deepEqual(await page.locator('.footer-actions button').allTextContents(), ['跟随 CLI（低）', '低', '高', '使用此组合'])
  await page.keyboard.press('Escape')

  await env.current.dsh.setEffortsRefreshFailure('e2e-limited', '探测进程起不来（替身）')
  const failure = await refresh()
  assert.equal(failure.status, 'failed')
  assert.match(failure.reason ?? '', /探测进程起不来/)
  await env.current.dsh.setEffortsRefreshFailure('e2e-limited', undefined)
  assert.equal((await refresh()).status, 'done')

  await open()
  await page.locator('.depths [data-effort="max"]').waitFor({ timeout: 30_000 })
  assert.deepEqual(await efforts(), ['low', 'high', 'max'])
  await page.close()
})
