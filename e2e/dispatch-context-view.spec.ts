/**
 * F004 T022 —「这次给了它什么」（spec NFR-001、AC-002；对照基线稿 B15 / VS-21 与 B14 的历史派工行 / VS-22）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('按角色分组列出来源，续派时会话里已有的项标「已在会话中」，可跳到来源；不显示手工转述（BUG-20261017008）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '这次给了它什么')
  await send(page, '先写安装段', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  // F033：开发实例里实现结算后默认行为是检视（冷启动新成员）；续派到同一成员要显式选「实现」。
  await pickMode(page, 'implement')
  await send(page, '再补卸载段', ['p:'])
  const second = page.locator('[data-dispatch-row]').nth(1)
  await second.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await second.locator('[data-context-given] summary').click()
  const given = second.locator('[data-context-given]')
  assert.match(await given.locator('summary').innerText(), /· 实现$/) // F033：「模式」改称「行为」，摘要只写行为名
  assert.equal(await given.locator('[data-given-role="goal"] [data-delivery="in_session"]').count(), 1, '目标首派已给过')
  assert.ok(await given.locator('[data-given-role="history"] [data-delivery="in_session"]').count() >= 1, '上次的消息已在会话中')
  assert.equal(await given.locator('[data-given-role="instruction"] [data-delivery="rendered"]').count(), 1)
  // F033：首派默认是实现（不再是 Q-004 的规划）：它的回答在第二次派工里归「上次结果」，是该会话自己的回答 → 已在会话中。
  assert.match(await given.locator('[data-given-role="result"]').innerText(), /的回答（实现）/)
  assert.match(await given.locator('[data-given-role="result"]').innerText(), /已在会话中/)
  assert.equal(await given.locator('[data-given-role="result"]').getAttribute('data-given-label'), '上次结果')
  assert.equal(await given.locator('[data-context-manual]').count(), 0)
  assert.doesNotMatch(await given.innerText(), /手工转述|v0\.1|过渡规则/)
  await given.locator('[data-given-role="history"] [data-given-jump]').first().click()
  await page.close()
})
