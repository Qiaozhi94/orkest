/**
 * T036 — Room 内审批卡（spec FR-010 / AC-014，基线稿 VS-15）：工具与参数摘要、允许 / 拒绝（单次应答）、已应答态；
 * `approvals = false` 置灰「<执行器> 不支持审批转交：<原因>」；`approvals_active = false` 显示可读原因（不是置灰）。
 * F018 T029：来问原因与 Orkest 的选项（替身不带调用摘要 → 摘要缺失卡）；Room 级「全部允许 / 全部拒绝」先确认快照、逐项回显。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page, WebSocketRoute } from 'playwright'

import { openMemberProcess, openApprovalDetails, lastDispatch, newTask, PENDING_APPROVAL_CARD, send, SKIP, useEnv } from './support/orkest.ts'
import { assertModalFits } from './support/modal-fit.ts'

const env = useEnv()


/** 核对在后台进行，只有可处理的请求显示待审批卡（BUG-20261211004）。 */
const PENDING_CARD = PENDING_APPROVAL_CARD

async function selectStandardTier(page: Page): Promise<void> {
  await page.locator('[data-task-tier-badge]').click()
  await page.locator('[data-rules-tier-pick="standard"]').click()
  await page.locator('[data-task-tier-badge="standard"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-rules-done]').click()
}

test('审批卡：显示执行器与参数摘要；允许后执行继续、卡片转「已允许」，回答表明命令执行了', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：允许')
  await send(page, '[approval] 清理构建产物', ['c:e2e-full'])
  const card = page.locator(PENDING_CARD)
  await card.waitFor({ timeout: 20_000 })
  await openApprovalDetails(card)
  assert.match(await card.innerText(), /审批 · e2e-full 请求执行命令/)
  assert.equal(await card.locator('[data-approval-detail]').innerText(), 'rm -rf build/')
  assert.equal(await card.locator('[data-approval-action]').count(), 2, '选项跟执行器事件走：allow / deny 两个')
  await card.locator('[data-approval-action="allow"]').click()
  await page.locator('[data-approval-card][data-approval-status="allow"]').waitFor({ timeout: 10_000 })
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await lastDispatch(page).locator('[data-answer-text]').innerText(), /已执行：rm -rf build\//)
  assert.equal(await page.locator('[data-approval-action]').count(), 0, '应答后不再有可点的按钮')
  await page.close()
})

test('审批卡：拒绝后工具不执行，卡片转「已拒绝」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：拒绝')
  await send(page, '[approval] 清理构建产物', ['c:e2e-full'])
  const card = page.locator(PENDING_CARD)
  await card.waitFor({ timeout: 20_000 })
  await openApprovalDetails(card)
  await card.locator('[data-approval-action="deny"]').click()
  await page.locator('[data-approval-card][data-approval-status="deny"]').waitFor({ timeout: 10_000 })
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await lastDispatch(page).locator('[data-answer-text]').innerText(), /已取消：审批被拒绝，命令没有执行/)
  await page.close()
})

test('BUG-20261004004 / 005：连接断开后审批卡不判失效——自动重连后仍待应答，允许后执行继续', { skip: SKIP }, async () => {
  // dsh 浏览器端所有 Remote 流共用一条 WebSocket（/api/remote.mux），断开时一起失败；代理它以便在测试里切断。
  const sockets: WebSocketRoute[] = []
  const page = await env.current.open({
    beforeGoto: p => p.routeWebSocket(url => url.pathname === '/api/remote.mux', ws => { ws.connectToServer(); sockets.push(ws) }),
  })
  await newTask(page, '审批：断线')
  await send(page, '[approval] 清理构建产物', ['c:e2e-full'])
  await page.locator(PENDING_CARD).waitFor({ timeout: 20_000 })
  const before = sockets.length
  assert.ok(before > 0, '连接经过代理')
  await page.evaluate(() => { (globalThis as { __orkestSeenStates?: string[] }).__orkestSeenStates?.splice(0) })
  await sockets[before - 1]?.close({ code: 4001, reason: 'e2e 断线' })
  await page.waitForFunction(() => ((globalThis as { __orkestSeenStates?: string[] }).__orkestSeenStates ?? []).includes('timeline:reconnecting'), undefined, { timeout: 10_000 })
  // 重连期间保留断开前的时间线（卡片照旧可见）：等重连完成再断言。
  await page.locator('[data-timeline-state="reconnecting"]').waitFor({ state: 'detached', timeout: 20_000 })
  // Room 推送与实时事件流随连接一起失败，各自自动重订阅（BUG-20261004005 / 004），不点任何按钮。
  const card = page.locator(PENDING_CARD)
  await card.waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-approval-card][data-approval-status="expired"]').count(), 0, '断线不得把还在等的审批判成已失效')
  assert.ok(sockets.length > before, 'dsh 客户端已重连')
  assert.equal(await page.locator('[data-timeline-state="error"]').count(), 0, '自动重连，不落到错误态')
  await openApprovalDetails(card)
  await card.locator('[data-approval-action="allow"]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await lastDispatch(page).locator('[data-answer-text]').innerText(), /已执行：rm -rf build\//)
  await page.close()
})

test('BUG-20260929010：同一轮串行两次审批——批完第一条、刷新页面后，第一张卡是已应答，只有第二张待批准；批完即完成', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：串行两次')
  await send(page, '[approval-twice] 两条命令', ['c:e2e-full'])
  const pending = page.locator(PENDING_CARD)
  await openApprovalDetails(pending.first())
  await pending.first().locator('[data-approval-action="allow"]').click()
  await page.locator('[data-approval-card]', { hasText: 'git push' }).waitFor({ timeout: 20_000 })
  await page.reload()
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })  // F033 T023：竖栏「任务」替代旧的 Orkest 入口按钮
  await page.locator('[data-task-row]', { hasText: '审批：串行两次' }).first().click()
  const second = page.locator('[data-approval-card]', { hasText: 'git push' })
  await second.waitFor({ timeout: 20_000 })
  assert.equal(await second.getAttribute('data-approval-status'), 'pending')
  const process = await openMemberProcess(lastDispatch(page))
  const prior = process.locator('[data-approval-card]', { hasText: 'git status' })
  await prior.waitFor({ timeout: 10_000 })
  assert.notEqual(await prior.getAttribute('data-approval-status'), 'pending', '刷新后旧卡进入过程记录')
  assert.equal(await pending.count(), 1, '同一时刻只有一张待批准')
  await openApprovalDetails(second)
  await second.locator('[data-approval-action="allow"]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await page.close()
})

test('F018 T029：摘要缺失卡写明来问原因、不给「切到自动档」、「记住」置灰；选「总是允许（本次派工）」后执行继续，卡上写明', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：Orkest 选项')
  await selectStandardTier(page)
  await send(page, '[approval] 清理构建产物', ['c:e2e-full'])
  const card = page.locator(PENDING_CARD)
  await openApprovalDetails(card)
  await card.locator('[data-approval-orkest]').waitFor({ timeout: 20_000 })
  assert.equal(await card.locator('[data-approval-reason]').getAttribute('data-approval-reason'), 'subject_missing')
  assert.match(await card.locator('[data-approval-reason]').innerText(), /来问原因：摘要缺失或目标无法确定/)
  assert.match(await card.locator('[data-approval-orkest]').innerText(), /本任务标准档/)
  assert.equal(await card.locator('[data-approval-orkest-action="upgrade"]').count(), 0, '摘要缺失卡不给切到自动档')
  assert.equal(await card.locator('[data-approval-orkest-action="remember"]').isDisabled(), true, '没有摘要就没有可记住的规则')
  assert.equal(await card.locator('[data-approval-action]').count(), 2, '执行器的选项仍是 allow / deny 两个')
  await card.locator('[data-approval-orkest-action="grant"]').click()
  const done = page.locator('[data-approval-card][data-approval-status="allow"]')
  await done.waitFor({ timeout: 10_000 })
  assert.match(await done.locator('[data-approval-note]').innerText(), /本次派工总是允许/)
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await lastDispatch(page).locator('[data-answer-text]').innerText(), /已执行：rm -rf build\//)
  await page.close()
})

test('F018-CODE-007：待审批卡在任务改档后刷新——切到严格档，档名随之变、「总是允许（本次派工）」收起并写明严格档说明', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：改档刷新')
  await selectStandardTier(page)
  await send(page, '[approval] 清理构建产物', ['c:e2e-full'])
  const card = page.locator(PENDING_CARD)
  await openApprovalDetails(card)
  await card.locator('[data-approval-orkest]').waitFor({ timeout: 20_000 })
  assert.match(await card.locator('[data-approval-orkest]').innerText(), /本任务标准档/)
  assert.equal(await card.locator('[data-approval-orkest-action="grant"]').count(), 1)
  await page.locator('[data-task-tier-badge]').click()
  await page.locator('[data-rules-tier-pick="strict"]').click()
  await page.locator('[data-task-tier-badge="strict"]').waitFor({ timeout: 10_000 })
  await page.click('[data-rules-done]')
  await card.locator('[data-approval-strict-note]').waitFor({ timeout: 10_000 })
  assert.match(await card.locator('[data-approval-orkest]').innerText(), /本任务严格档/)
  assert.equal(await card.locator('[data-approval-orkest-action="grant"]').count(), 0, '严格档不给「总是允许（本次派工）」')
  await card.locator('[data-approval-action="deny"]').click()
  await page.locator('[data-approval-card][data-approval-status="deny"]').waitFor({ timeout: 10_000 })
  await page.close()
})

test('F018-CODE-004：同时在等的两张卡，单独答掉一张后另一张仍待批准、按钮还在；答完第二张执行才结束', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：并行单答')
  await send(page, '[approval-pair] 清理两处产物', ['c:e2e-full'])
  const pending = page.locator(PENDING_CARD)
  const buildRequest = pending.filter({ has: page.locator('[data-approval-detail]', { hasText: /^rm -rf build\/$/u }) })
  const distRequest = pending.filter({ has: page.locator('[data-approval-detail]', { hasText: /^rm -rf dist\/$/u }) })
  await page.locator('[data-approval-batch="2"]').waitFor({ timeout: 20_000 })
  await openApprovalDetails(buildRequest)
  await buildRequest.locator('[data-approval-action="allow"]').click()
  await page.locator('[data-approval-card][data-approval-status="allow"]').waitFor({ timeout: 10_000 })
  await (await openMemberProcess(lastDispatch(page))).locator('[data-tool-events] li').first().waitFor({ timeout: 10_000 })
  assert.equal(await pending.count(), 1, '第二张不被已答那张的进展收掉')
  await openApprovalDetails(distRequest)
  assert.equal(await distRequest.locator('[data-approval-action="deny"]').isEnabled(), true)
  await distRequest.locator('[data-approval-action="deny"]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await lastDispatch(page).locator('[data-answer-text]').innerText(), /rm -rf build\/ → allow；rm -rf dist\/ → deny/)
  await page.close()
})

test('F018-CODE-005：两个任务各有待审批 → 任务列表顶部出现跨任务批量条；「全部拒绝」先确认，确认框逐项写所属任务、写明跨几个任务；确认后两边的卡都转「拒绝（批量）」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  for (const goal of [`跨任务批量甲 ${stamp}`, `跨任务批量乙 ${stamp}`]) {
    await newTask(page, goal)
    await send(page, '[approval] 清理构建产物', ['c:e2e-full'])
    await page.locator(PENDING_CARD).waitFor({ timeout: 20_000 })
  }
  const bar = page.locator('[data-approval-batch-all]')
  await bar.waitFor({ timeout: 20_000 })
  assert.ok(Number(await bar.getAttribute('data-approval-batch-all')) >= 2, '至少两个任务在等审批')
  await bar.locator('[data-approval-batch-all-pick="deny"]').click()
  const dialog = page.locator('[data-batch-confirm-dialog][data-batch-scope="all"]')
  await dialog.waitFor({ timeout: 10_000 })
  await assertModalFits(dialog, ['[data-batch-cancel]', '[data-batch-confirm]']) // BUG-20261011001
  const list = await dialog.locator('[data-batch-list]').innerText()
  assert.match(list, new RegExp(`跨任务批量甲 ${stamp}`))
  assert.match(list, new RegExp(`跨任务批量乙 ${stamp}`))
  assert.match(await dialog.locator('[data-batch-note]').innerText(), /跨 \d+ 个任务[\s\S]*确认之后才到的请求留在原处/)
  assert.match(await page.locator('[role="dialog"]').filter({ has: dialog }).innerText(), /全部任务：全部拒绝这 \d+ 张待审批（\d+ 个任务）？/)
  await page.locator('[data-batch-confirm]').click()
  await bar.locator('[data-batch-results]').waitFor({ timeout: 10_000 })
  assert.equal(await bar.locator('[data-batch-result][data-batch-result-ok="false"]').count(), 0)
  // 当前打开的是乙：它的卡已转「拒绝（批量）」，执行随之结束
  await page.locator('[data-approval-card][data-approval-status="deny"]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-approval-card][data-approval-status="deny"] [data-approval-note]').innerText(), /拒绝（批量）/)
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await bar.locator('[data-batch-results-close]').click()
  assert.equal(await page.locator('[data-approval-batch-all]').count(), 0, '没有在等审批的任务了：条收起')
  await page.close()
})

test('BUG-20261211004：自动放行留在过程栏记录里，正文无核对占位', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：自动应答只记一行')
  await page.locator('[data-task-tier-badge]').click()
  await page.locator('[data-rules-tier-pick="auto"]').click()
  await page.locator('[data-task-tier-badge="auto"]').waitFor({ timeout: 10_000 })
  await page.click('[data-rules-done]')
  await send(page, '[approval-auto] 复制一份 README', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const dispatch = lastDispatch(page)
  assert.equal(await dispatch.locator('[data-approval-card]').count(), 0, '时间线不挂载审批历史')
  assert.doesNotMatch(await dispatch.innerText(), /审批请求 · 正在核对/u)
  const process = await openMemberProcess(dispatch)
  const line = process.locator('[data-approval-card][data-approval-status="auto"][data-approval-auto="tier_auto"]')
  await line.waitFor({ timeout: 10_000 })
  assert.match(await line.innerText(), /放行 · 依据：自动档 · Bash install -m 644 README\.md copy\.md/)
  assert.equal(await process.locator('section[data-approval-card]').count(), 0, '不画审批卡')
  assert.equal(await lastDispatch(page).locator('[data-approval-action]').count(), 0, '没有应答按钮')
  await page.close()
})

test('F018 T029：本会话两张待审批 → 「全部拒绝」先弹确认框逐项列出快照，确认后逐张回显「拒绝（批量）」，批量条随之收起', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：批量')
  await send(page, '[approval-pair] 清理两处产物', ['c:e2e-full'])
  const bar = page.locator('[data-approval-batch="2"]')
  await bar.waitFor({ timeout: 20_000 })
  const pending = page.locator(PENDING_CARD)
  await pending.nth(1).waitFor({ timeout: 10_000 })
  assert.equal(await pending.count(), 2)
  await bar.locator('[data-approval-bar-open]').click()
  await page.locator('[data-approval-batch-pick="deny"]').click()
  const dialog = page.locator('[data-batch-confirm-dialog]')
  await dialog.waitFor({ timeout: 10_000 })
  assert.equal(await dialog.locator('[data-batch-item]').count(), 2, '确认框逐项列出快照')
  assert.match(await dialog.locator('[data-batch-list]').innerText(), /来问原因：摘要缺失或目标无法确定/)
  assert.match(await dialog.locator('[data-batch-note]').innerText(), /确认之后才到的请求留在原处/)
  await page.locator('[data-batch-confirm]').click()
  await page.locator('[data-batch-results]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-batch-result][data-batch-result-ok="true"]').count(), 2, '逐项回显：两张都已拒绝')
  const denied = page.locator('[data-approval-card][data-approval-status="deny"]')
  await denied.nth(1).waitFor({ timeout: 10_000 })
  assert.equal(await denied.count(), 2)
  assert.deepEqual(await denied.locator('[data-approval-note]').allInnerTexts(), ['拒绝（批量）', '拒绝（批量）'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.match(await lastDispatch(page).locator('[data-answer-text]').innerText(), /rm -rf build\/ → deny；rm -rf dist\/ → deny/)
  await page.locator('[data-batch-results-close]').click()
  assert.equal(await page.locator('[data-approval-batch]').count(), 0, '没有待审批、结果已看过：批量条收起')
  await page.close()
})

test('approvals = false：在飞成员处置灰写「<执行器> 不支持审批转交：<原因>」，不写「暂未开放」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：不支持')
  await send(page, '[hold] 做着', ['c:e2e-limited'])
  const greyed = page.locator('[data-approvals-greyed]')
  await greyed.waitFor({ timeout: 20_000 })
  assert.equal(await greyed.getAttribute('title'), 'e2e-limited 不支持审批转交：替身协议没有审批帧')
  assert.doesNotMatch(await greyed.innerText(), /暂未开放/)
  await page.close()
})

test('approvals_active = false：不是置灰，而是一句可读原因「本机不经审批：…」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '审批：本机不启用')
  await send(page, '[hold] 做着', ['c:e2e-maxed'])
  const note = page.locator('[data-approvals-note]')
  await note.waitFor({ timeout: 20_000 })
  assert.match(await note.innerText(), /^本机不经审批：审批策略为 on-request/)
  assert.equal(await page.locator('[data-approvals-greyed]').count(), 0)
  await page.close()
})
