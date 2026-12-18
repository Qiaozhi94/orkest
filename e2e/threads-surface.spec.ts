/**
 * F011 T024（FR-001 / FR-003 / FR-004，AC-001 / AC-003 / AC-004）——会话面「独立 / 任务」两类（真实 dsh 0.2.1、隔离 DSH_HOME、替身执行器）：
 * 「＋」草稿在首条消息前零写入；首条消息建出独立会话并作答；转成任务后同一会话移到「任务」类、任务列表多一个任务、历史原样。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { openSoloDraft, openMemberProcess, fillRecommendation, lastDispatch, newTask, pickMode, send, SKIP, useEnv, openThreadMenu } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'

const env = useEnv()

async function openThreads(page: Page, tab: 'solo' | 'task'): Promise<void> {
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click(`[data-threads-tab="${tab}"]`)
}

test('F011 AC-003：「＋」草稿在首条消息前零写入；首条消息建出独立会话、成员作答、左栏出现该会话', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openThreads(page, 'solo')
  const before = (await callRemote<unknown[]>(page, 'orkestProjection/taskList', { _input: {} })).length
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  // 零写入观察窗（F011 AC-003 原断言；F038-CODE-017 恢复）：打开新建页后留 1 秒观察，会话与任务都没有变化，之后才发送。
  await page.waitForTimeout(1_000)
  const soloBefore = await page.locator('[data-room-row]').count()
  assert.equal((await callRemote<unknown[]>(page, 'orkestProjection/taskList', { _input: {} })).length, before, '观察窗内没有建出任务')
  const body = `独立会话首条 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', body)
  await page.locator('[data-new-entry-send]').click()
  const row = page.locator('[data-room-row]', { hasText: body.slice(0, 12) })
  await row.waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-room-row]').count(), soloBefore + 1, '只多出一个独立会话')
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  assert.equal((await callRemote<unknown[]>(page, 'orkestProjection/taskList', { _input: {} })).length, before, '独立会话不建任务')
  assert.equal(await page.locator('[data-solo-note]').count(), 0, '不再有独立会话说明（BUG-20261017007）')
  // FR-006：重命名独立会话
  const name = `改名会话 ${String(Date.now())}`
  await page.click('[data-room-rename]')
  await page.fill('[data-room-rename-input]', name)
  await page.keyboard.press('Enter')
  await page.locator('[data-room-row]', { hasText: name }).waitFor({ timeout: 15_000 })
  // FR-006：结束会话（先停再关确认框，此时无在飞）→ 输入框只读、记录仍在
  await page.click('[data-room-menu-toggle]')
  await page.click('[data-room-end]')
  await page.locator('[data-wind-down-confirm]').click({ timeout: 10_000 })
  await page.locator('[data-composer-readonly]').waitFor({ timeout: 15_000 })
  // 只读条先显示「正在关闭…」（生命周期操作进行中），关闭做完才变成「会话已结束」：等终态再断言（BUG-20261123001）
  await page.locator('[data-composer-readonly]', { hasText: '会话已结束' }).waitFor({ timeout: 15_000 }).catch(() => undefined)
  assert.match(await page.locator('[data-composer-readonly]').innerText(), /会话已结束/)
  assert.ok(await page.locator('[data-dispatch-row]').count() > 0, '记录仍可读')
  await page.close()
})

test('F011 AC-004：转成任务——同一会话移到任务类、任务列表多一个任务、消息与派工原样', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openThreads(page, 'solo')
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  const body = `待转换 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', body)
  await page.locator('[data-new-entry-send]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const roomId = await page.locator('[data-room-row][aria-current="true"]').getAttribute('data-room-row')
  assert.ok(roomId !== null)
  const dispatchesBefore = await page.locator('[data-dispatch-row]').count()
  await page.click('[data-room-menu-toggle]')
  await page.click('[data-room-convert]')
  await page.locator('[data-convert-dialog]').waitFor({ timeout: 5_000 })
  assert.match(await page.locator('[data-convert-goal]').inputValue(), /待转换/, '目标预填会话标题')
  await page.fill('[data-convert-goal]', `${body} 的任务`)
  await page.click('[data-convert-confirm]')
  await page.locator('[data-convert-dialog]').waitFor({ state: 'detached', timeout: 10_000 })
  await page.locator(`[data-threads-surface][data-threads-category="task"]`).waitFor({ timeout: 10_000 })
  await page.locator(`[data-room-row="${roomId}"][aria-current="true"]`).waitFor({ timeout: 10_000 })
  await page.locator('[data-lifecycle-event="room_linked"]').waitFor({ timeout: 10_000 }) // F011-CODE-006：转成任务的系统行
  assert.equal(await page.locator('[data-dispatch-row]').count(), dispatchesBefore, '派工原样、不产生副本')
  const tasks = await callRemote<{ title: string; roomId?: string }[]>(page, 'orkestProjection/taskList', { _input: {} })
  assert.ok(tasks.some(t => t.roomId === roomId), '任务列表里多了一个以该会话为主会话的任务')
  await page.close()
})

test('F011-CODE-010：会话面打开任务会话，「这次给了它什么」与任务面一样显示当次目标正文', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const goal = `会话面目标正文 ${String(Date.now())}`
  await newTask(page, goal)
  await send(page, '照目标写', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-dispatch-state="settled"]').first().waitFor({ timeout: 20_000 })
  await openThreads(page, 'task')
  await page.locator(`[data-room-row]:has-text("${goal.slice(0, 8)}")`).first().click()
  await openMemberProcess(page.locator('[data-dispatch-row]').first())
  const given = page.locator('[data-given-goal-text]').first()
  await page.locator('[data-given-goal-text]:has-text("：")').first().waitFor({ timeout: 10_000 })
  assert.match(await given.innerText(), new RegExp(`第 1 版：${goal}`))
  await page.close()
})

test('BUG-20261012005：会话面的时间线在自己的区域里滚动，内容再多也不盖住输入框', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.setViewportSize({ width: 1400, height: 520 })
  await openThreads(page, 'solo')
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  await page.fill('[data-new-entry-goal]', `滚动 ${String(Date.now())}`)
  await page.locator('[data-new-entry-send]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  for (const n of [2, 3]) {
    await page.click('[data-mention-picker]')
    await page.locator('[data-mention-option^="p:"]').first().click()
    await send(page, `第 ${String(n)} 轮`, [])
    await page.waitForFunction(k => document.querySelectorAll('[data-dispatch-row]').length >= k, n, { timeout: 30_000 })
    await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  }
  const facts = await page.evaluate(() => {
    // 时间线的滚动容器 = 时间线的父元素（按结构取，不依赖修复时加的标记，未修代码上也能定位）
    const scroll = (document.querySelector('[data-threads-main] [data-timeline]') as HTMLElement).parentElement as HTMLElement
    const composer = document.querySelector('[data-composer]') as HTMLElement
    scroll.scrollTop = scroll.scrollHeight
    return {
      overflows: scroll.scrollHeight > scroll.clientHeight,
      scrolled: scroll.scrollTop > 0,
      scrollBottom: scroll.getBoundingClientRect().bottom,
      composerTop: composer.getBoundingClientRect().top,
      composerBottom: composer.getBoundingClientRect().bottom,
    }
  })
  assert.ok(facts.overflows, '内容高过区域（前提成立）')
  assert.ok(facts.scrolled, '时间线可以滚动')
  assert.ok(facts.scrollBottom <= facts.composerTop + 1, `时间线区域止于输入框之上：${String(facts.scrollBottom)} ≤ ${String(facts.composerTop)}`)
  assert.ok(facts.composerBottom <= 520 + 1, '输入框完整在视口内')
  await page.close()
})

test('BUG-20261012007：会话面左栏与主界面之间的分隔线可拖动、受最小宽度约束；刷新后保持；双击复原', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.setViewportSize({ width: 1600, height: 900 })
  await openThreads(page, 'solo')
  const pane = page.locator('[data-threads-pane]')
  const width = async (): Promise<number> => Math.round((await pane.boundingBox())?.width ?? 0)
  const splitter = page.locator('[data-threads-surface] [data-pane-splitter="left"]')
  const drag = async (dx: number): Promise<void> => {
    const box = await splitter.boundingBox()
    assert.ok(box !== null, '分隔线可见')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
  }
  await splitter.dblclick()
  assert.equal(await width(), 258, '默认 258px')
  await drag(120)
  assert.equal(await width(), 378, '右拖 120px')
  await drag(-1000)
  assert.equal(await width(), 200, '左栏最小 200px')
  await drag(5000)
  assert.equal(Math.round((await page.locator('[data-threads-main]').boundingBox())?.width ?? 0), 480, '主界面最小 480px')
  await drag(-5000)
  await drag(60)
  await page.reload()
  await openThreads(page, 'solo')
  assert.equal(await width(), 260, '刷新后保持（本机记忆）')
  await splitter.dblclick()
  assert.equal(await width(), 258, '双击恢复默认')
  await page.close()
})

test('BUG-20261012008 / F038：已结束的独立会话可归档——移出默认列表、计数减一；归档视图可见并恢复', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openThreads(page, 'solo')
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  const body = `待归档 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', body)
  await page.locator('[data-new-entry-send]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const roomId = await page.locator('[data-room-row][aria-current="true"]').getAttribute('data-room-row')
  assert.ok(roomId !== null)
  await openThreadMenu(page, roomId)
  assert.equal(await page.locator(`[data-room-archive="${roomId}"]`).count(), 0, '活跃会话没有归档入口')
  await page.keyboard.press('Escape')
  await page.click('[data-room-menu-toggle]')
  await page.click('[data-room-end]')
  await page.locator('[data-wind-down-confirm]').click({ timeout: 10_000 })
  await page.locator('[data-composer-readonly]').waitFor({ timeout: 15_000 })
  const count = async (): Promise<number> => Number((await page.locator('[data-threads-tab="solo"][title]').getAttribute('title'))?.split(' · ')[1])
  const before = await count()
  await openThreadMenu(page, roomId)
  await page.locator(`[data-room-archive="${roomId}"]`).click()
  await page.locator(`[data-room-row="${roomId}"]`).waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await count(), before - 1, '计数不含已归档会话')
  await page.locator('[data-threads-archived]').click()
  await page.locator('[data-threads-archive-header]').waitFor({ timeout: 10_000 })
  const row = page.locator(`[data-room-row="${roomId}"]`)
  await row.waitFor({ timeout: 10_000 })
  assert.match(await row.innerText(), /会话已归档/)
  // 归档不删记录（原断言；F038-CODE-017 恢复）：点开已归档的会话，派工记录仍可读。
  await row.click()
  await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 10_000 })
  assert.ok(await page.locator('[data-dispatch-row]').count() > 0, '归档不删记录')
  await page.locator(`[data-room-restore="${roomId}"]`).click()
  await row.waitFor({ state: 'detached', timeout: 10_000 })
  await page.locator('[data-threads-archive-back]').click()
  await page.locator(`[data-room-row="${roomId}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await count(), before)
  await page.close()
})

test('BUG-20261012006：会话面里两条待确认推荐，点第二条「放进输入框」，输入框草稿换成它', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openThreads(page, 'solo')
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  await page.fill('[data-new-entry-goal]', `两条推荐 ${String(Date.now())}`)
  await page.locator('[data-new-entry-send]').click()
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  // 两条单独的派工先后发出，各自 `[slow]`（3 秒后才交 handoff）：两条推荐都落在最后一次提交之后，不会被「新提交即过期」冲掉；
  // 不放进同一条消息——同一条消息里的多条建议走并行组仲裁，不会并列成两条成员推荐。
  // 显式切为「实现」后两位互相推荐，出边允许交给检视。
  await pickMode(page, 'implement')
  await send(page, '[slow] 建议一 [handoff:e2e-limited:verify]', ['p:'])
  await page.waitForFunction(() => document.querySelectorAll('[data-dispatch-row]').length === 2, undefined, { timeout: 10_000 })
  await send(page, '[slow] 建议二 [handoff:e2e-full:verify]', ['c:e2e-limited'])
  await page.waitForFunction(() => document.querySelectorAll('[data-recommendation-row][data-state="pending"]').length === 2, undefined, { timeout: 30_000 })
  const pending = page.locator('[data-recommendation-row][data-state="pending"]')
  const first = await pending.nth(0).getAttribute('data-recommendation-row')
  const second = await pending.nth(1).getAttribute('data-recommendation-row')
  assert.ok(first !== null && second !== null && first !== second)
  assert.equal(await page.locator('[data-draft-note]').count(), 0, '建议不自动填入')
  await fillRecommendation(page, first)
  await page.locator(`[data-draft-note="${first}"]`).waitFor({ timeout: 10_000 })
  await fillRecommendation(page, second)
  // 修复前会话面的 Composer 收不到「放进输入框」请求：草稿关联与行上的「在输入框里」都不变
  await page.locator(`[data-draft-note="${second}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-recommendation-row="${second}"]`).getAttribute('data-in-draft'), 'true', '第二条成为输入框草稿')
  assert.equal(await page.locator(`[data-recommendation-row="${first}"]`).getAttribute('data-in-draft'), null, '第一条不再标「在输入框里」')
  assert.equal(await page.locator('[data-send-key="send"]').innerText(), '接受并发送 ▸')
  await page.close()
})
