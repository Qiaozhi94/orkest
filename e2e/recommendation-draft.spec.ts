/**
 * F033 T043 / FR-013 / AC-013（原 F009 T030 推荐卡）—— 推荐即输入框草稿：替身成员经宿主工具真实调用 `handoff` → 推荐落 `proposed` →
 * 输入框出现草稿（@ 目标成员 + 行为 + 给下一成员的信息 + 来源说明），时间线没有推荐卡、只有一行推荐（标「在输入框里」）；
 * 原样发出 = 原样确认（时间线多一条「我」的消息与对应派工）；输入框有字时不覆盖、只提示替换；拒绝后行显示「已拒绝」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, mention, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

async function recommended(goal: string) {
  const page = await env.current.open()
  await newTask(page, goal)
  // F033：开发实例的实现节点只允许交给检视（出边校验），实现之后的成员建议是检视。
  await send(page, '先做一版 [handoff:e2e-limited:verify]', ['c:e2e-full'])
  const row = page.locator('[data-recommendation-row][data-form="member"][data-state="pending"]')
  await row.waitFor({ timeout: 30_000 })
  return { page, row, id: await row.getAttribute('data-recommendation-row') ?? '' }
}

test('成员建议 → 输入框草稿（@ 目标、行为检视、信息、来源说明与检视警示），没有推荐卡；会话 tab 带数字；概览下一步给入口', { skip: SKIP }, async () => {
  const { page, row, id } = await recommended('草稿：出现')
  assert.equal(await page.locator('[data-recommendation-card]').count(), 0, '不再有推荐卡')
  assert.equal(await row.getAttribute('data-in-draft'), 'true', '排序第一的推荐就是输入框里的草稿')
  assert.match(await row.locator('[data-card-header]').innerText(), /^来自成员 .+ 的建议$/)
  await page.locator(`[data-draft-note="${id}"]`).waitFor({ timeout: 10_000 })
  // BUG-20261012006：行上只有「拒绝」，必须看得出「发送 = 接受」
  assert.match(await row.locator('[data-row-in-draft]').innerText(), /点「接受并发送」即接受/)
  assert.equal(await page.locator('[data-send-key="send"]').innerText(), '接受并发送 ▸', '推荐草稿在输入框里时发送键写明是接受')
  assert.equal(await page.locator('[data-mention-chip]').count(), 1, '草稿 @ 一位目标成员')
  assert.match(await page.locator('[data-mention-chip]').innerText(), /e2e-limited|limited/)
  assert.ok((await page.locator('[data-orkest-composer-input]').inputValue()).length > 0, '正文 = 给下一成员的信息')
  assert.match(await page.locator('[data-mode-button]').innerText(), /检视/)
  assert.match(await page.locator('[data-draft-warning]').innerText(), /这段信息来自实现者，可能带入实现过程/)
  assert.equal(await page.locator('[data-tab="room"] [data-tab-count]').getAttribute('data-tab-count'), '1')
  await page.locator('[data-tab="overview"]').click()
  await page.locator('[data-overview-next] [data-recommendation-row]').waitFor({ timeout: 10_000 })
  await page.close()
})

test('原样发出草稿 = 原样确认：推荐转为派工行（同一 id），时间线多一条「我」的消息，推荐行写「已原样确认」，计数消失', { skip: SKIP }, async () => {
  const { page, id } = await recommended('草稿：原样发出')
  await page.locator(`[data-draft-note="${id}"]`).waitFor({ timeout: 10_000 })
  const myBefore = await page.locator('[data-message][data-from="user"]').count()
  await page.click('[data-send-key="send"]')
  await page.locator(`[data-dispatch-row="${id}"]`).waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-message][data-from="user"]').count(), myBefore + 1, '以「我」的名义写一条消息')
  await page.locator('[data-tab="room"] [data-tab-count]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '', '发出后草稿清空')
  await page.close()
})

test('输入框里有我写了一半的内容 → 推荐落下时不覆盖，只提示「有一条建议，替换？」；点替换才换成草稿', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '草稿：不覆盖')
  // [slow]：成员 3 秒后才交 handoff——趁这段时间在输入框里写字，推荐落下时输入框非空。
  await send(page, '先做一版 [slow] [handoff:e2e-limited:verify]', ['c:e2e-full'])
  // 等这次发送收尾（成功回调会清空输入框与 @），再写字——否则写的字会被收尾清掉。
  await page.locator('[data-mention-chip]').waitFor({ state: 'detached', timeout: 10_000 })
  await page.fill('[data-orkest-composer-input]', '我自己写了一半')
  const offer = page.locator('[data-draft-offer]')
  await offer.waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '我自己写了一半', '不覆盖')
  assert.match(await offer.innerText(), /有一条建议，替换？/)
  assert.equal(await page.locator('[data-draft-note]').count(), 0, '没替换前不关联推荐')
  await offer.locator('[data-draft-replace]').click()
  assert.notEqual(await page.locator('[data-orkest-composer-input]').inputValue(), '我自己写了一半')
  await page.locator('[data-draft-note]').waitFor({ timeout: 5_000 })
  await page.close()
})

test('拒绝 → 推荐行显示「已拒绝」且不再有动作，草稿随之撤掉', { skip: SKIP }, async () => {
  const { page, row, id } = await recommended('草稿：拒绝')
  await row.locator('[data-action="reject"]').click()
  const done = page.locator(`[data-recommendation-row="${id}"][data-state="rejected"]`)
  await done.waitFor({ timeout: 20_000 })
  assert.match(await done.locator('[data-card-outcome]').innerText(), /已拒绝/)
  assert.equal(await done.locator('[data-action]').count(), 0)
  await page.locator('[data-draft-note]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '', '没动过的草稿随推荐撤掉，不留残文')
  assert.equal(await page.locator('[data-mention-chip]').count(), 0)
  await page.close()
})

test('草稿的 @ 被删光 → 不再关联推荐：之后再 @ 一位成员发出是普通派工，推荐仍待确认', { skip: SKIP }, async () => {
  const { page, id } = await recommended('草稿：@ 删光')
  await page.locator(`[data-draft-note="${id}"]`).waitFor({ timeout: 10_000 })
  await page.locator('[data-mention-chip] button').click()
  assert.equal(await page.locator('[data-draft-note]').count(), 0, '@ 删光后不再关联')
  await mention(page, 'p:')
  await page.fill('[data-orkest-composer-input]', '[hold] 另起一件事')
  await page.click('[data-send-key="send"]')
  await page.locator('[data-dispatch-row]').nth(1).waitFor({ timeout: 20_000 })
  assert.equal(await page.locator(`[data-recommendation-row="${id}"]`).getAttribute('data-state'), 'pending', '推荐没有被这次发送确认')
  await page.close()
})

test('BUG-20261004003：从列表进入需要介入的任务时派工行有描边；处理掉之后描边消失，轨迹副栏仍指向该派工', { skip: SKIP }, async () => {
  const page = await env.current.open()
  // 有事待处理：成员完成且没给建议 → 提醒关联到这次派工，从列表进入时它带描边。
  await newTask(page, '描边：待处理时有')
  await send(page, '做完就停，不给建议', ['c:e2e-full'])
  const done = lastDispatch(page)
  await page.locator('[data-attention-row="member_done_no_suggestion"]').waitFor({ timeout: 30_000 })
  const doneId = await done.getAttribute('data-dispatch-row')
  await newTask(page, '描边：别的任务')
  await page.click('[data-task-row]:has-text("描边：待处理时有")')
  const focusedRow = page.locator(`[data-dispatch-row="${doneId}"]`)
  await focusedRow.waitFor({ timeout: 10_000 })
  assert.equal(await focusedRow.getAttribute('data-focused'), 'true', '仍需介入时聚焦描边')
  assert.equal(await focusedRow.evaluate(el => getComputedStyle(el).outlineStyle), 'solid')
  await page.close()

  // 处理掉：从输入框原样发出草稿（= 确认推荐）后，这条派工不再需要介入，描边消失；聚焦本身保留给轨迹副栏。
  const rec = await recommended('描边：处理后消失')
  await newTask(rec.page, '描边：再换一个')
  await rec.page.click('[data-task-row]:has-text("描边：处理后消失")')
  await rec.page.locator('[data-tab="room"]').click()
  await rec.page.locator(`[data-draft-note="${rec.id}"]`).waitFor({ timeout: 10_000 })
  await rec.page.click('[data-send-key="send"]')
  const row = rec.page.locator(`[data-dispatch-row="${rec.id}"]`)
  await row.waitFor({ timeout: 20_000 })
  await rec.page.locator('[data-tab="room"] [data-tab-count]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await row.getAttribute('data-focused'), null, '处理完不再标聚焦')
  assert.equal(await row.evaluate(el => getComputedStyle(el).outlineStyle), 'none', '处理完不再有黄色描边')
  assert.equal(await rec.page.locator('[data-trajectory-panel]').getAttribute('data-trajectory-dispatch'), rec.id, '轨迹副栏仍指向该派工')
  await rec.page.close()
})
