/**
 * T024 — 主栏 Room 时间线（spec UX-005 / AC-010 / AC-013；基线稿 VS-12 / VS-13 / VS-14 / VS-35）：
 * `pending_start` 三节点、成员消息的 v2 呈现（CLI 徽章头像、名字 = 模型组合、灰字 = 状态 + 耗时、左侧色条、用户靠右、
 * 工具事件默认折叠）、多节长回答完整可读、正本不可达显示 typed unavailable、`interrupted` 与悬挂引用状态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { openMemberProcess, lastDispatch, newTask, pickMode, send, SKIP, stopViaComposer, useEnv } from './support/orkest.ts'

const env = useEnv()

// 重启期间让替身续接失败，接管必然失败 → unknown；重新探测前撤销，接管成功后从日志判成 interrupted。
// （原来靠启动 claim 与对账接管抢写句柄撞车来造 unknown，BUG-20261005001 合流后不再撞。）
test('interrupted：在飞执行遇到重启 → 「状态未知」（可重新探测 / 放弃，引导与停止不可用）；重新探测确认轮次没结束 → 已中断', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '时间线：中断')
  await send(page, '[hold] 做到一半', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  await page.close()
  // 重启后接管必然失败 → 落 unknown（原来靠启动 claim 与对账接管撞车，BUG-20261005001 合流后不再撞）。
  await env.current.dsh.setResumeFailure('e2e-full', '替身：续接失败')
  await env.current.dsh.restart()
  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("时间线：中断")')
  await again.locator('[data-dispatch-row][data-observed="unknown"]').waitFor({ timeout: 20_000 })
  // F033 T059：状态未知的处置在该派工的消息头；发送键照常（状态未知不进停止列表）。
  const header = again.locator('[data-dispatch-row][data-observed="unknown"] [data-member-header]')
  assert.match(await header.innerText(), /状态未知/)
  assert.equal(await header.locator('[data-member-ops] [data-abandon]').count(), 1)
  assert.equal(await again.locator('[data-send-key]').getAttribute('data-send-key'), 'send')
  await env.current.dsh.setResumeFailure('e2e-full', undefined)
  await header.locator('[data-reprobe]').click()
  const row = again.locator('[data-dispatch-row][data-observed="interrupted"]')
  await row.waitFor({ timeout: 20_000 })
  assert.equal(await row.getAttribute('data-dispatch-state'), 'failed')
  assert.match(await row.locator('[data-answer="interrupted"]').innerText(), /执行被中断/)
  assert.equal(await again.locator('[data-member-ops]').count(), 0, '中断后消息头不再有处置按钮')
  await again.close()
})

test('pending_start：提交瞬间出现带倒计时与撤销的行，到点转「✓ 已指派」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '时间线：倒计时')
  await send(page, '[hold] 先挂着', ['c:e2e-full'])
  const pending = lastDispatch(page).locator('[data-pending-row]')
  await pending.waitFor({ timeout: 3_000 })
  assert.match(await pending.innerText(), /正在指派给 full-model/)
  assert.ok(Number(await pending.locator('[data-countdown]').getAttribute('data-countdown')) >= 1)
  assert.equal(await pending.locator('[data-undo]').count(), 1)
  await lastDispatch(page).locator('.nameplate[title*="✓ 已指派"]').waitFor({ timeout: 10_000 })
  assert.equal(await lastDispatch(page).locator('[data-pending-row]').count(), 0)
  await stopViaComposer(page)
  await page.close()
})

test('窗口内撤销：行变成「⊘ 已撤销 · 未产生执行记录」，没有成员消息', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '时间线：撤销')
  await send(page, '这条马上撤回', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-undo]').click()
  await lastDispatch(page).locator('text=⊘ 已撤销 · 未产生执行记录').waitFor({ timeout: 5_000 })
  assert.equal(await lastDispatch(page).getAttribute('data-dispatch-state'), 'cancelled')
  assert.equal(await lastDispatch(page).locator('[data-bubble]').count(), 0)
  await page.close()
})

test('v2 对话呈现：用户消息靠右；成员消息有 CLI 徽章、名字不带 adapter 前缀、灰字状态 + 耗时、左侧色条、工具事件在过程栏展示', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '时间线：对话呈现')
  await send(page, '读一下 README', ['c:e2e-full'])
  const row = lastDispatch(page)
  await row.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const user = page.locator('[data-message][data-from="user"]').last()
  const userBox = await user.boundingBox()
  const timelineBox = await page.locator('[data-timeline]').boundingBox()
  assert.ok(userBox !== null && timelineBox !== null && userBox.x + userBox.width > timelineBox.x + timelineBox.width * 0.8, '用户消息靠右')
  assert.equal((await row.locator('[data-avatar]').innerText()).trim(), 'F')
  assert.equal(await row.locator('[data-member-name]').innerText(), 'full-model', '名字 = 模型组合，不带 adapter 前缀')
  assert.match(await row.locator('[data-member-status]').textContent() ?? '', /^已完成\d+s$/u)
  assert.match(await row.locator('[data-member-status]').locator('[data-member-reply-elapsed]').innerText(), /^\d+s$/u)
  const bg = await row.locator('[data-bubble]').evaluate(el => getComputedStyle(el).backgroundColor)
  assert.equal(bg, 'rgba(0, 0, 0, 0)', '成员正文使用工作面背景')
  assert.equal(await row.locator('[data-bubble]').evaluate(el => getComputedStyle(el).borderLeftWidth), '3px')
  assert.match(await row.locator('[data-member-reply-time]').innerText(), /\d+:\d+:\d+/u)
  const details = (await openMemberProcess(row)).locator('[data-tool-events]')
  assert.equal(await details.getAttribute('data-tool-events'), '1')
  assert.equal(await details.locator('li').count(), 1, '侧栏只列一次工具事件')
  assert.match(await row.locator('[data-answer-text]').innerText(), /收到：/)
  await page.close()
})

test('多节长回答：超过首屏也在 Room 内完整展开，最后一节与结束标记都在（不以摘要替代正文）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '时间线：长回答')
  await send(page, '[long] 讲讲方案', ['c:e2e-full'])
  const answer = lastDispatch(page).locator('[data-answer="complete"]')
  await answer.waitFor({ timeout: 20_000 })
  const text = await answer.innerText()
  for (const heading of ['做法', '三个边界', '没做的']) assert.match(text, new RegExp(heading))
  assert.match(text, /LONG-ANSWER-END/)
  assert.ok(text.length > 400, `正文应完整（${text.length} 字）`)
  const box = await answer.boundingBox()
  assert.ok(box !== null && box.height > 300, '长回答超过一屏的一大段，照样完整展开')
  await page.close()
})

test('BUG-20260929001：成员回答按 Markdown 排版（列表、强调、代码块、表格），不露出原始符号', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '时间线：Markdown 回答')
  await send(page, '[md] 给个方案', ['c:e2e-full'])
  const answer = lastDispatch(page).locator('[data-answer="complete"]')
  await answer.waitFor({ timeout: 20_000 })
  assert.equal(await answer.locator('ol li').count(), 3, '有序列表渲染成列表')
  assert.equal(await answer.locator('strong:has-text("回归测试")').count(), 1, '强调渲染成粗体')
  assert.ok(await answer.locator('pre, code').count() >= 2, '行内代码与代码块渲染成代码')
  assert.equal(await answer.locator('table').count(), 1, '表格渲染成表格')
  assert.doesNotMatch(await answer.innerText(), /\*\*|```|\|---\|/, '不露出 Markdown 原始符号')
  assert.match(await answer.innerText(), /MD-ANSWER-END/)
  await page.close()
})

test('BUG-20261004001：宽表格不撑出主栏，在回答内横向滚动', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.setViewportSize({ width: 1920, height: 1080 })
  await newTask(page, '时间线：宽表格')
  await send(page, '[md-wide] 列一下进展', ['c:e2e-full'])
  const answer = lastDispatch(page).locator('[data-answer="complete"]')
  await answer.waitFor({ timeout: 20_000 })
  await answer.locator('text=MD-WIDE-END').waitFor({ timeout: 20_000 })
  const widths = await answer.evaluate(el => {
    const paragraph = el.querySelector('[data-answer-text] > div > p')!
    return {
      prose: paragraph.getBoundingClientRect().width,
      limit: 72 * parseFloat(getComputedStyle(paragraph).fontSize),
      table: el.querySelector('table')!.parentElement!.clientWidth,
    }
  })
  assert.equal(widths.prose, widths.limit, '普通段落与设计稿一样限宽 72em')
  assert.ok(widths.table > widths.prose, '表格可以使用段落以外的可用宽度')

  await page.setViewportSize({ width: 1400, height: 900 })
  const m = await answer.evaluate(el => {
    const timeline = document.querySelector('[data-timeline]')!.getBoundingClientRect()
    const table = el.querySelector('table')!
    let scroller: HTMLElement | null = table
    while (scroller !== null && scroller !== el && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement
    return {
      answerRight: el.getBoundingClientRect().right, timelineRight: timeline.right,
      scrollable: scroller !== null && scroller !== el && scroller.scrollWidth > scroller.clientWidth,
      scrollerRight: scroller === null ? Infinity : scroller.getBoundingClientRect().right,
    }
  })
  assert.ok(m.answerRight <= m.timelineRight + 1, `回答右边界 ${m.answerRight} 不得超出时间线 ${m.timelineRight}`)
  assert.ok(m.scrollable, '宽表格在回答内的横向滚动容器里')
  assert.ok(m.scrollerRight <= m.timelineRight + 1, `滚动容器右边界 ${m.scrollerRight} 不得超出时间线 ${m.timelineRight}`)
  await page.close()
})

test('正本不可达：session 日志没了时显示 typed unavailable，不拿摘要冒充正文；悬挂引用：来源消息记录丢失时标出缺失', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '时间线：不可达与悬挂')
  await send(page, '读一下 README', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await page.close()
  const { root } = env.current.dsh
  await env.current.dsh.restart(async () => {
    await rm(join(root, 'sessions'), { recursive: true, force: true })
    const dir = join(root, 'storages', 'orkest_core', 'messages')
    for (const f of await readdir(dir)) await rm(join(dir, f))
  })
  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("时间线：不可达与悬挂")')
  const row = lastDispatch(again)
  await row.locator('[data-answer="unavailable"]').waitFor({ timeout: 20_000 })
  assert.match(await row.locator('[data-answer="unavailable"]').innerText(), /回答正本不可达/)
  assert.equal(await row.locator('[data-answer-text]').count(), 0, '不可达时不显示任何正文')
  assert.match(await row.locator('[data-dangling]').getAttribute('data-dangling') ?? '', /source_message/)
  await again.close()
})

test('BUG-20260927003 → F033 D-022：时间线上方没有在飞区；消息头 = 名字 → 转圈 + 状态 + 耗时（用户 2026-09-29 更正）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '时间线：在飞区位置')
  await send(page, '[hold] 做一会儿', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  // F033 T059（用户 2026-10-04 裁决）：在飞区撤掉，停止在发送键位置；时间线之上不再有任何在飞操作区。
  assert.equal(await page.locator('[data-inflight-panel], [data-inflight-dispatch], [data-inflight-action]').count(), 0, '时间线上方没有在飞区')
  assert.equal(await page.locator('[data-send-key]').getAttribute('data-send-key'), 'stop', '发送后沿用实际成员，清空正文后停止键指向该成员')
  const header = lastDispatch(page).locator('[data-member-header]')
  const order = await header.evaluate(el => [...el.querySelectorAll('[data-member-status], [data-member-name]')].map(n => (n.hasAttribute('data-member-status') ? 'status' : 'name')))
  assert.deepEqual(order, ['name', 'status'], '消息头：名字在前，状态在后')
  const status = header.locator('[data-member-status]')
  assert.equal(await status.locator('[data-member-spinner]').count(), 1, '执行中有转圈')
  assert.match(await status.textContent() ?? '', /^执行中\d+s$/u)
  assert.match(await status.locator('[data-member-reply-elapsed]').innerText(), /^\d+s$/u)
  await stopViaComposer(page)
  await lastDispatch(page).locator('[data-member-status]').filter({ hasNotText: '执行中' }).waitFor({ timeout: 20_000 })
  assert.equal(await lastDispatch(page).locator('[data-member-spinner]').count(), 0, '结束后不再转圈')
  await page.close()
})

test('BUG-20261004008：成员被额度挡下——显示 CLI 原文（含重置时刻）与「额度已用尽：重置后对同一成员续派」，不写「协议错误」；续派同一成员照常完成', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '额度用尽后续派')
  await send(page, '[rate-limited] 收口', ['c:e2e-full'])
  const failed = lastDispatch(page).locator('[data-answer="failed"]')
  await failed.waitFor({ timeout: 20_000 })
  const text = await failed.innerText()
  assert.match(text, /You've hit your session limit · resets 10:20pm \(Asia\/Shanghai\)/u, 'CLI 原文（含重置时刻）照常显示')
  assert.match(text, /执行失败：额度已用尽：重置后对同一成员续派即可接着做/u)
  assert.doesNotMatch(text, /协议错误/u)
  assert.equal(await lastDispatch(page).getAttribute('data-dispatch-state'), 'failed')
  await send(page, '[md] 额度已恢复，继续', ['p:'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-dispatch-row]').count(), 2, '续派的是同一位成员的新派工')
  await page.close()
})

test('F056-CODE-016 显式回复可取消、发送、重开并回跳，普通派工只显示回执', { skip: SKIP }, async () => {
  const title = '引用定位 ' + Date.now()
  const page = await env.current.open()
  await newTask(page, title)
  await pickMode(page, 'discuss')
  await send(page, '第一条指令', ['c:e2e-full'])
  const completed = page.locator('[data-answer="complete"]')
  await completed.first().waitFor({ timeout: 20_000 })
  const first = page.locator('[data-reply-execution]').first()
  const firstId = await first.getAttribute('data-reply-execution')
  const prompt = page.locator('.bubble[data-message]').first()
  const promptId = await prompt.getAttribute('data-message')
  assert.equal(await page.locator('.quote').count(), 0)
  await page.locator('.delivery-line .jump').click()
  await first.locator('xpath=self::*[@data-link-highlight]').waitFor()
  assert.equal(await page.locator(':focus').getAttribute('data-reply-execution'), firstId)
  const input = page.locator('[data-orkest-composer-input]')
  await input.fill('保留草稿')
  await first.locator('.member-message').hover()
  const action = first.locator('.reply-action').first()
  assert.equal(await action.evaluate(el => getComputedStyle(el).opacity), '1')
  await action.click()
  const draft = page.locator('[data-draft-quote]')
  assert.match(await draft.innerText(), /full-model/u)
  assert.ok(await input.evaluate(el => el === document.activeElement))
  await page.getByRole('button', { name: '取消引用' }).click()
  assert.equal(await draft.count(), 0)
  assert.equal(await input.inputValue(), '保留草稿')
  await prompt.hover()
  await page.locator('.sent-stamp .reply-action').first().click()
  assert.match(await draft.innerText(), /第一条指令/u)
  await send(page, '引用我的指令', [])
  await completed.nth(1).waitFor({ timeout: 20_000 })
  assert.equal(await draft.count(), 0)
  await action.click()
  await send(page, '引用第一条回答', [])
  await completed.nth(2).waitFor({ timeout: 20_000 })
  await page.close()
  const reopened = await env.current.open()
  await reopened.locator('[data-task-row]').filter({ hasText: title }).click()
  await reopened.locator('[data-answer="complete"]').nth(2).waitFor({ timeout: 20_000 })
  const quotes = reopened.locator('.bubble .quote button')
  assert.equal(await quotes.count(), 2)
  assert.match(await quotes.first().innerText(), /第一条指令/u)
  assert.match(await quotes.last().innerText(), /full-model/u)
  assert.doesNotMatch(await quotes.last().innerText(), /暂不可读|正在读取/u)
  await quotes.last().click()
  await reopened.locator('[data-reply-execution]:focus').waitFor()
  assert.equal(await reopened.locator(':focus').getAttribute('data-reply-execution'), firstId)
  await quotes.first().click()
  await reopened.locator('.bubble:focus').waitFor()
  assert.equal(await reopened.locator(':focus').getAttribute('data-message'), promptId)
  assert.equal(await reopened.locator('[data-link-highlight]').count(), 1)
  await reopened.close()
})
