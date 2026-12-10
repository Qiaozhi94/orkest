/**
 * F040 T032 / AC-017 —— 文本交接通道里成员把交接块写在末尾正文之前（用户规则要求固定结尾时会这样）：严格口径不放宽（#43），
 * 不采纳、不出推荐；回答原文照常可见；该执行的回答下方一行中性提示「成员给出的交接块不在回答末尾，未采纳」，不弹窗。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv({ textBlock: ['e2e-full'] })

test('交接块不在末尾：原文可见、不出推荐、回答下方一行中性提示（不弹窗）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '交接块未采纳')
  await send(page, '做一版 [block-tail]', ['c:e2e-full'])
  const row = page.locator('[data-dispatch-row]').last()
  await row.locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  assert.match(await row.locator('[data-answer-text]').innerText(), /ZEBRA-E2E/u, '原文可见')
  assert.match(await row.locator('[data-answer-text]').innerText(), /orkest-handoff/u, '未采纳的块不剔除')
  assert.equal(await row.locator('[data-handoff-block-rejected]').innerText(), '成员给出的交接块不在回答末尾，未采纳')
  assert.equal(await page.locator('[role="dialog"], [role="alertdialog"]').count(), 0, '不弹窗')
  assert.equal(await page.locator('[data-recommendation-row]').count(), 0, '不出推荐')
  await page.close()
})
