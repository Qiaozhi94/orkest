/**
 * F038 [TEST] T105（US-006 / US-007 / AC-007 / AC-008 / AC-010）—— 旅程 J5：居中新建页。
 * 任务页：标题「开始一个任务」、卡片底部「附加 · 审批档 · 行为 · 模型组合 · 发送（▾ 仅创建）」、发送建任务 + 首派（审批档冻结）、
 * 仅创建只建任务、附加文本文件进指令、快捷起手不发送（已有内容先确认）、发送前零写入、草稿切走不丢；
 * 会话页（独立上下文）：说明、审批档写入会话、发送建独立会话 + 首派。
 * 真机 e2e，`ORKEST_E2E=1` 才跑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { lastDispatch, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, endRoomDirect, startSoloRoom } from './support/remote.ts'

const env = useEnv()

async function openTaskEntry(page: Page): Promise<void> {
  await page.locator('[data-task-new]').click()
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
}

/** 新建页里所选组合已就绪（执行器信息读到、默认组合已选中）。 */
async function waitCombo(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-new-entry-combo-menu]')
    return el !== null && (el.getAttribute('data-new-entry-combo-menu') ?? '') !== ''
  }, undefined, { timeout: 20_000 })
}

/** 建空任务并打开它；返回任务与主会话 id。 */
async function newTaskWithId(page: Page, goal: string): Promise<{ taskId: string; roomId: string }> {
  await newTask(page, goal)
  const row = page.locator(`[data-task-row]:has-text("${goal.slice(0, 20)}")`).first()
  const taskId = await row.getAttribute('data-task-row')
  assert.ok(taskId !== null)
  const list = await callRemote<readonly { taskId: string; roomId?: string }[]>(page, 'orkestProjection/taskList', { _input: {} })
  const roomId = list.find(t => t.taskId === taskId)?.roomId
  assert.ok(roomId !== undefined)
  return { taskId, roomId }
}

/** 轮询输入框的值直到满足（React 的 effect 填入是异步的，点完立刻读会读到旧值）。 */
async function inputValueMatching(page: Page, selector: string, test: (v: string) => boolean, timeout = 5_000): Promise<string> {
  const deadline = Date.now() + timeout
  let value = await page.locator(selector).inputValue()
  while (!test(value) && Date.now() < deadline) { await page.waitForTimeout(100); value = await page.locator(selector).inputValue() }
  return value
}

const taskIdOfRow = async (page: Page, text: string): Promise<string> => {
  const row = page.locator(`[data-task-row]:has-text("${text}")`).first()
  await row.waitFor({ timeout: 20_000 })
  const id = await row.getAttribute('data-task-row')
  assert.ok(id !== null)
  return id
}

test('J5 新建任务页：标题「开始一个任务」、卡片底部五件、项目可选（US-006 / AC-007 / F038-CODE-007；F012）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  assert.match(await page.locator('[data-room-hero-headline]').innerText(), /开始一个任务/u)
  assert.doesNotMatch(await page.locator('[data-room-hero-headline]').innerText(), /开始一个会话/u)
  const bar = page.locator('[data-new-entry-toolbar]')
  for (const sel of ['[data-new-entry-attach]', '[data-new-entry-tier]', '[data-new-entry-behavior-menu]', '[data-new-entry-combo-menu]', '[data-new-entry-send]', '[data-new-entry-more]']) {
    assert.equal(await bar.locator(sel).count(), 1, `卡片底部有 ${sel}`)
  }
  assert.equal(await page.locator('[data-new-entry-chip="project"]').getAttribute('aria-disabled'), null)
  assert.match(await page.locator('[data-new-entry-chip="project"]').innerText(), /未归属项目/u)
  assert.match(await page.locator('[data-new-entry-behavior-menu]').innerText(), /讨论/u)
  await page.close()
})

test('J5 发送建任务 + 首派；审批档按所选冻结，快照进首派（US-006 / AC-007 / AC-010）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  await waitCombo(page)
  const goal = `新建页发送 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', goal)
  await page.locator('[data-new-entry-tier]').click()
  await page.locator('[data-new-entry-tier-option="strict"]').click()
  assert.match(await page.locator('[data-new-entry-tier]').innerText(), /严格/u)
  await page.locator('[data-new-entry-send]').click()
  const taskId = await taskIdOfRow(page, '新建页发送')
  await page.locator('[data-dispatch-row]').first().waitFor({ timeout: 20_000 })
  const task = await callRemote<{ approval_tier?: string }>(page, 'orkestTasks/getTask', { input: { taskId } })
  assert.equal(task.approval_tier, 'strict', '建任务时按所选档冻结')
  const list = await callRemote<readonly { taskId: string; roomId?: string }[]>(page, 'orkestProjection/taskList', { _input: {} })
  const roomId = list.find(t => t.taskId === taskId)?.roomId
  assert.ok(roomId !== undefined)
  // 快照随首派提交时写入（pending_start → submitted）：轮询到写入为止。
  let snapshot: string | undefined
  for (let i = 0; i < 40 && snapshot === undefined; i++) {
    const view = await callRemote<{ dispatches: readonly { approval_tier_snapshot?: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
    assert.ok(view.dispatches.length >= 1, '首派已发出')
    snapshot = view.dispatches[0]?.approval_tier_snapshot
    if (snapshot === undefined) await page.waitForTimeout(250)
  }
  assert.equal(snapshot, 'strict', '首派快照取任务档')
  await page.close()
})

test('J5 仅创建（发送旁 ▾）：只建任务、不派工（US-006 / AC-007）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  const before = await page.locator('[data-task-row]').count()
  await page.fill('[data-new-entry-goal]', `仅创建 ${String(Date.now())}`)
  assert.equal(await page.locator('[data-new-entry-create]').count(), 0, '「仅创建」收在 ▾ 菜单里，平时不显示')
  await page.locator('[data-new-entry-more]').click()
  await page.locator('[data-new-entry-create]').click()
  await page.locator('[data-task-row]:has-text("仅创建")').first().waitFor({ timeout: 20_000 })
  await page.locator('[data-mode-button="discuss"]').waitFor({ timeout: 20_000 })
  // 不派工：经 Core 读该任务的主会话，观察 1.5 秒内始终没有派工（不靠界面上「立即取一次计数」——那样在派工还没推送到时恒真）。
  const list = await callRemote<readonly { title: string; roomId?: string }[]>(page, 'orkestProjection/taskList', { _input: {} })
  const roomId = list.find(t => t.title.startsWith('仅创建'))?.roomId
  assert.ok(roomId !== undefined, '找到刚建的任务')
  for (let i = 0; i < 6; i++) {
    const roomView: { dispatches: readonly unknown[] } = await callRemote(page, 'orkestProjection/roomView', { input: { roomId } })
    assert.equal(roomView.dispatches.length, 0, '仅创建不派工')
    await page.waitForTimeout(250)
  }
  assert.equal(await page.locator('[data-task-row]').count(), before + 1, '只多一个任务')
  await page.close()
})

test('J5 发送前零写入：写了目标、选了档位，点发送之前任务数不变；快捷起手不发送（US-007 / AC-008）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  const before = (await callRemote<readonly unknown[]>(page, 'orkestProjection/taskList', { _input: {} })).length
  await page.fill('[data-new-entry-goal]', '只是写写，还没发')
  await page.locator('[data-new-entry-tier]').click()
  await page.locator('[data-new-entry-tier-option="auto"]').click()
  await page.locator('[data-quick-start="bug"]').click()  // 已有内容 → 先确认
  await page.waitForTimeout(300)
  const after = (await callRemote<readonly unknown[]>(page, 'orkestProjection/taskList', { _input: {} })).length
  assert.equal(after, before, '发送前零写入')
  await page.close()
})

test('J5 快捷起手：空输入直接填模板并设行为；已有内容时先确认，取消则不替换（US-007 / AC-008）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  await page.locator('[data-new-entry-behavior-menu]').click()
  await page.locator('[data-new-entry-behavior="discuss"]').click()
  assert.match(await page.locator('[data-new-entry-behavior-menu]').innerText(), /讨论/u)
  await page.locator('[data-quick-start="bug"]').click()
  assert.match(await inputValueMatching(page, '[data-new-entry-goal]', v => v !== ''), /修复/u, '模板已填入')
  assert.match(await page.locator('[data-new-entry-behavior-menu]').innerText(), /实现/u, '行为按起手设为实现')
  // 已有内容：先确认；取消 → 原文保留
  const before = await page.locator('[data-new-entry-goal]').inputValue()
  page.once('dialog', d => { void d.dismiss() })
  await page.locator('[data-quick-start="feature"]').click()
  await page.waitForTimeout(500)   // 给「错误地替换了」留出生效的时间，再断言没变
  assert.equal(await page.locator('[data-new-entry-goal]').inputValue(), before, '取消 = 不替换')
  page.once('dialog', d => { void d.accept() })
  await page.locator('[data-quick-start="feature"]').click()
  assert.match(await inputValueMatching(page, '[data-new-entry-goal]', v => v !== before), /实现：/u, '确认 = 替换')
  await page.close()
})

/** BUG-20261025002：真实界面里起手的版式（dsh 全局样式可能覆盖按钮，单测只看得到样式表）。返回问题描述，没问题返回空串。 */
async function quickStartLayoutIssue(page: Page): Promise<string> {
  return page.evaluate(() => {
    // 只快进有终点的动画：无限循环的（如加载指示）finish() 会抛 InvalidStateError（BUG-20261122001），且与起手版式无关。
    document.getAnimations().forEach(a => { if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish() })
    const bs = [...document.querySelectorAll<HTMLElement>('[data-quick-start]')]
    if (bs.length !== 4) return `应有 4 个起手，实际 ${String(bs.length)}`
    for (const b of bs) {
      const cs = getComputedStyle(b), h = Math.round(b.getBoundingClientRect().height)
      if (b.querySelector('svg') === null) return `${b.dataset.quickStart ?? ''} 缺图标`
      if (h !== 32) return `${b.dataset.quickStart ?? ''} 高应为 32px，实际 ${String(h)}`
      if (cs.borderTopLeftRadius !== '8px') return `${b.dataset.quickStart ?? ''} 圆角应为 8px，实际 ${cs.borderTopLeftRadius}`
      if (cs.opacity !== '1') return `${b.dataset.quickStart ?? ''} 进场后应完全显示，实际 opacity ${cs.opacity}`
    }
    if (new Set(bs.map(b => Math.round(b.getBoundingClientRect().top))).size !== 1) return '起手应在同一行'
    const row = bs[0]!.parentElement!, gap = getComputedStyle(row).columnGap
    if (gap !== '16px') return `间距应为 16px，实际 ${gap}`
    const box = row.parentElement!.getBoundingClientRect(), r = row.getBoundingClientRect()
    return Math.abs((r.left - box.left) - (box.right - r.right)) <= 1 ? '' : '起手行应居中'
  })
}

test('BUG-20261025002：快捷起手照 zcode——居中单行、间距 16px、描边按钮高 32px 圆角 8px、每个带线框图标（任务页与会话页）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  await page.locator('[data-quick-start="bug"]').waitFor({ timeout: 10_000 })
  // BUG-20261122001 回归：页面上同时有无限循环动画（如加载指示）时，版式检查不得因 finish() 抛错而偶发失败。
  // 挂一个与起手无关、不可见的无限动画，把偶发情形变成必现。
  await page.evaluate(() => { const el = document.body.appendChild(document.createElement('div')); el.dataset.bug20261122001 = ''; el.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1000, iterations: Infinity }) })
  assert.equal(await quickStartLayoutIssue(page), '', '任务页')
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-new]')
  await page.locator('[data-quick-start="progress"]').waitFor({ timeout: 10_000 })
  assert.equal(await quickStartLayoutIssue(page), '', '会话页')
  await page.close()
})

test('J5 附加：本机文本文件附进第一条指令；二进制被拒并写明原因（FR-007）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  await waitCombo(page)
  const marker = `附件内容-${String(Date.now())}`
  await page.locator('[data-new-entry-attach-input]').setInputFiles([
    { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from(`# 笔记\n${marker}\n`) },
    { name: 'blob.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0x41, 0x00, 0x42]) },
  ])
  await page.locator('[data-new-entry-attachment="notes.md"]').waitFor({ timeout: 5_000 })
  assert.equal(await page.locator('[data-new-entry-attachment="blob.bin"]').count(), 0)
  assert.match(await page.locator('[data-new-entry-attach-notice]').innerText(), /blob\.bin.*不是文本文件/u)
  const goal = `看附件 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', goal)
  await page.locator('[data-new-entry-send]').click()
  const taskId = await taskIdOfRow(page, '看附件')
  const task = await callRemote<{ goal: string }>(page, 'orkestTasks/getTask', { input: { taskId } })
  assert.equal(task.goal, goal, '任务目标只有用户写的目标，不含附件（用户裁决 #3）')
  const list = await callRemote<readonly { taskId: string; roomId?: string }[]>(page, 'orkestProjection/taskList', { _input: {} })
  const roomId = list.find(t => t.taskId === taskId)?.roomId
  // 任务行先于首派落盘出现（建任务 → 写消息 → 建派工，相隔约 100ms）：等首派出现再断言（BUG-20261123001）
  let first: { instruction?: string } | undefined
  for (const deadline = Date.now() + 20_000; first === undefined && Date.now() < deadline; await page.waitForTimeout(200)) {
    const view = await callRemote<{ dispatches: readonly { instruction?: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
    first = view.dispatches[0]
  }
  assert.ok(first?.instruction?.includes(marker), '附件正文随首派指令下发')
  await page.close()
})

test('J5 模型组合下拉：列出可选组合（带三态附注），选中后触发键显示它（FR-007 / FR-016）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  await waitCombo(page)
  await page.locator('[data-new-entry-combo-menu]').click()
  const options = page.locator('[data-new-entry-option]')
  await options.first().waitFor({ timeout: 5_000 })
  assert.ok(await options.count() >= 1)
  const ref = await options.first().getAttribute('data-new-entry-option')
  const availability = await options.first().getAttribute('data-availability')
  assert.ok(ref !== null && ['available', 'unknown', 'unavailable'].includes(availability ?? ''))
  if (availability !== 'unavailable') {
    await options.first().click()
    assert.equal(await page.locator('[data-new-entry-combo-menu]').getAttribute('data-new-entry-combo-menu'), ref)
  }
  await page.close()
})

test('J5 草稿切走不丢：写了目标切到别的任务再回新建页，草稿还在（DR-003 / F038-CODE-009）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { createTaskDirect } = await import('./support/remote.ts')
  const other = await createTaskDirect(page, `别的任务 ${String(Date.now())}`)
  await openTaskEntry(page)
  const text = `草稿 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', text)
  await page.locator(`[data-task-row="${other.task.task_id}"]`).click()
  await page.locator('[data-new-entry-card]').waitFor({ state: 'detached', timeout: 10_000 })
  await openTaskEntry(page)
  assert.equal(await page.locator('[data-new-entry-goal]').inputValue(), text)
  await page.close()
})

test('J5 会话·独立新建页：写明独立会话、审批档写入会话、发送建出独立会话 + 首派（US-006 / AC-007 / AC-010）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  await page.click('[data-threads-new]')
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-room-hero-headline]').innerText(), /开始一个会话/u)
  assert.match(await page.locator('[data-room-hero-headline]').innerText(), /独立会话/u)
  assert.equal(await page.locator('[data-new-entry-more]').count(), 0, '会话页没有「仅创建」')
  await waitCombo(page)
  await page.locator('[data-new-entry-tier]').click()
  await page.locator('[data-new-entry-tier-option="strict"]').click()
  await page.fill('[data-new-entry-goal]', '独立新建页旅程')
  await page.locator('[data-new-entry-send]').click()
  const row = page.locator('[data-room-row]:has-text("独立新建页旅程")').first()
  await row.waitFor({ timeout: 20_000 })
  const roomId = await row.getAttribute('data-room-row')
  const view = await callRemote<{ room: { approval_tier?: string } | null }>(page, 'orkestProjection/roomView', { input: { roomId } })
  assert.equal(view.room?.approval_tier, 'strict', '审批档写入独立会话')
  await page.close()
})

// ---------------------------------------------------------------- 任务内上下文（FR-007 / F038-CODE-006）

test('J5 任务内新建页：标题 + 「任务 · 名」说明 + 只读「随任务」审批档、没有项目选择（F012）；快捷起手填模板、不发送（US-006 / US-007）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '任务内新建页旅程')
  await page.locator('[data-room-new]').click()
  const head = page.locator('[data-room-hero-headline][data-room-draft-note]')
  await head.waitFor({ timeout: 5_000 })
  assert.match(await head.innerText(), /开始一个会话/u)
  assert.match(await head.innerText(), /任务 · 任务内新建页旅程/u)
  assert.equal(await page.locator('[data-new-entry-chip="project"]').count(), 0, '任务内新会话随任务的项目')
  const tier = page.locator('[data-new-entry-tier="follow"]')
  assert.match(await tier.innerText(), /随任务/u)
  assert.equal(await tier.isDisabled(), true, '审批档只读')
  const rooms = await page.locator('[data-room-chip]').count()
  await page.locator('[data-quick-start="design"]').click()
  assert.match(await inputValueMatching(page, '[data-orkest-composer-input]', v => v !== ''), /先一起把方案想清楚/u, '模板已填入输入框')
  assert.match(await page.locator('[data-mode-button]').innerText(), /讨论/u, '行为按起手设好')
  assert.equal(await page.locator('[data-room-chip]').count(), rooms, '填模板不发送、不建会话')
  await page.close()
})

test('J5 任务内新建页：附加文本文件 + 发送 → 同一任务下建出第二个会话，不建新任务（归属 / 附件）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const created = await newTaskWithId(page, '任务内第二会话')
  const tasksBefore = await page.locator('[data-task-row]').count()
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  const marker = `内联附件-${String(Date.now())}`
  await page.locator('[data-new-entry-attach-input]').setInputFiles([{ name: 'ctx.md', mimeType: 'text/markdown', buffer: Buffer.from(`${marker}\n`) }])
  await page.locator('[data-new-entry-attachment="ctx.md"]').waitFor({ timeout: 5_000 })
  await send(page, '带着附件调研', ['c:e2e-full'])
  await page.locator('[data-room-chip]').nth(1).waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-task-row]').count(), tasksBefore, '不建新任务')
  const newRoom = await page.locator('[data-room-chip][data-room-active="true"]').getAttribute('data-room-chip')
  const view = await callRemote<{ room: { task_id?: string } | null; dispatches: readonly { instruction?: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId: newRoom } })
  assert.equal(view.room?.task_id, created.taskId, '新会话属于同一任务')
  assert.ok(view.dispatches[0]?.instruction?.includes(marker), '附件正文随首条指令送达')
  await page.close()
})

test('J5 任务内新建页：发送前零写入；草稿按任务存本机，刷新后还在（DR-003）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const created = await newTaskWithId(page, '任务内草稿')
  const roomCount = async (): Promise<number> => {
    const view = await callRemote<{ taskRooms?: readonly unknown[] }>(page, 'orkestProjection/roomView', { input: { roomId: created.roomId } })
    assert.ok(Array.isArray(view.taskRooms), 'roomView 带 taskRooms（不靠 ?? 0 兜底）')
    return view.taskRooms.length
  }
  const roomsBeforeOpen = await roomCount()
  assert.equal(roomsBeforeOpen, 1, '前提：点击新会话之前只有任务主会话')
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  assert.equal(await roomCount(), roomsBeforeOpen, '打开新建页不写入会话')
  const text = `只写不发 ${String(Date.now())}`
  await page.fill('[data-orkest-composer-input]', text)
  assert.equal(await roomCount(), roomsBeforeOpen, '填写草稿不写入会话')
  await page.waitForTimeout(1_000)
  assert.equal(await roomCount(), roomsBeforeOpen, '只写不发：观察 1 秒仍等于点击前基线（发送前零写入）')
  await page.reload()
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await page.locator(`[data-task-row="${created.taskId}"]`).click()
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  assert.equal(await inputValueMatching(page, '[data-orkest-composer-input]', v => v !== ''), text, '刷新后草稿还在')
  await page.close()
})

test('J5 任务内新建页的只读闸：草稿打开着时任务被关闭 → 输入框换成只读条，「＋ 新会话」置灰并写明原因（FR-007）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTaskWithId(page, '任务内只读闸')
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  await page.locator('[data-task-menu-toggle]').click()
  await page.locator('[data-task-menu-item="close"]').click()
  await page.locator('[data-wind-down-confirm]').click()
  await page.locator('[data-composer-lock="task_closed"]').waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-orkest-composer-input]').count(), 0, '新建页的输入框被只读条替换')
  assert.equal(await page.locator('[data-room-new]').isDisabled(), true)
  assert.match(await page.locator('[data-room-new-why]').innerText(), /已关闭/u)
  await page.close()
})

// ---------------------------------------------------------------- 独立会话的审批档（AC-010 / DR-004 / IR-002）

async function openSolo(page: Page, roomId: string): Promise<void> {
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  await page.locator(`[data-room-row="${roomId}"]`).click()
  await page.locator(`[data-room-head="${roomId}"]`).waitFor({ timeout: 10_000 })
}

test('AC-010 独立会话按会话档应答：严格档的审批请求出卡等人；自动档自动放行、不出卡', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const strictRoom = await startSoloRoom(page, `[approval-auto] 严格档 ${String(Date.now())}`, 'strict')
  await openSolo(page, strictRoom)
  await page.locator('[data-approval-card][data-approval-status="pending"]:not([data-approval-deciding])').waitFor({ timeout: 20_000 })
  const autoRoom = await startSoloRoom(page, `[approval-auto] 自动档 ${String(Date.now())}`, 'auto')
  await openSolo(page, autoRoom)
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-approval-card][data-approval-status="pending"]').count(), 0, '自动档自动放行，没有待答卡')
  await page.close()
})

test('AC-010 会话头设档：独立会话可改并落盘；任务里的会话显示「随任务：<档>」，点击跳到任务面并选中该任务（F038-CODE-023 / 032）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const roomId = await startSoloRoom(page, `会话头设档 ${String(Date.now())}`)
  await openSolo(page, roomId)
  await page.click('[data-room-tier]')
  await page.click('[data-room-tier-option="strict"]')
  await page.waitForTimeout(500)
  const view = await callRemote<{ room: { approval_tier?: string } | null }>(page, 'orkestProjection/roomView', { input: { roomId } })
  assert.equal(view.room?.approval_tier, 'strict', '会话头改档落盘')

  // 任务里的会话：随任务（先建任务，把独立会话转进去，使其成为任务会话）
  await page.click('[data-rail-item="task"]')
  const created = await newTaskWithId(page, `随任务跳转 ${String(Date.now())}`)
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-tab="task"]')
  await page.locator(`[data-room-row="${created.roomId}"]`).click()
  const follow = page.locator('[data-room-tier-follow]')
  await follow.waitFor({ timeout: 10_000 })
  assert.match(await follow.innerText(), /随任务 · 自动/u)
  await follow.click()
  await page.locator(`[data-task-row="${created.taskId}"][aria-current="true"]`).waitFor({ timeout: 10_000 })
  await page.close()
})

test('AC-010 转成任务继承会话档：对话框默认带会话档（严格 / 自动不改选即继承），主动改选以改选为准', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const strict = await startSoloRoom(page, `转任务继承 ${String(Date.now())}`, 'strict')
  await openSolo(page, strict)
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.click('[data-room-convert]')
  await page.locator('[data-convert-dialog]').waitFor({ timeout: 5_000 })
  assert.equal(await page.locator('[data-convert-tier="strict"] input').isChecked(), true, '默认带会话档（严格）')
  await page.click('[data-convert-confirm]')
  await page.locator('[data-convert-dialog]').waitFor({ state: 'detached', timeout: 10_000 })
  const tasks = await callRemote<readonly { taskId: string; roomId?: string }[]>(page, 'orkestProjection/taskList', { _input: {} })
  const t1 = tasks.find(t => t.roomId === strict)
  assert.ok(t1 !== undefined)
  assert.equal((await callRemote<{ approval_tier?: string }>(page, 'orkestTasks/getTask', { input: { taskId: t1.taskId } })).approval_tier, 'strict', '不改选即继承严格档')

  const auto = await startSoloRoom(page, `转任务改选 ${String(Date.now())}`, 'auto')
  await openSolo(page, auto)
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.click('[data-room-convert]')
  await page.locator('[data-convert-dialog]').waitFor({ timeout: 5_000 })
  assert.equal(await page.locator('[data-convert-tier="auto"] input').isChecked(), true, '默认带会话档（自动）')
  await page.locator('[data-convert-tier="standard"] input').check()
  await page.click('[data-convert-confirm]')
  await page.locator('[data-convert-dialog]').waitFor({ state: 'detached', timeout: 10_000 })
  const tasks2 = await callRemote<readonly { taskId: string; roomId?: string }[]>(page, 'orkestProjection/taskList', { _input: {} })
  const t2 = tasks2.find(t => t.roomId === auto)
  assert.ok(t2 !== undefined)
  assert.equal((await callRemote<{ approval_tier?: string }>(page, 'orkestTasks/getTask', { input: { taskId: t2.taskId } })).approval_tier, 'standard', '主动改选以改选为准')
  await page.close()
})

test('F038-CODE-038 任务内会话全部结束后仍能开新会话：选中已结束的会话点「＋ 新会话」出新建页并能发送', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const created = await newTaskWithId(page, `会话全结束 ${String(Date.now())}`)
  await send(page, '先聊一句', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await endRoomDirect(page, created.roomId)
  await page.locator('[data-composer-lock="room_ended"]').waitFor({ timeout: 15_000 })
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  assert.equal(await page.locator('[data-composer-lock]').count(), 0, '新建页不被「会话已结束」只读条挡住')
  await send(page, '结束之后的第二个会话', ['c:e2e-full'])
  await page.locator('[data-room-chip]').nth(1).waitFor({ timeout: 20_000 })
  const view = await callRemote<{ room: { task_id?: string } | null }>(page, 'orkestProjection/roomView', { input: { roomId: await page.locator('[data-room-chip][data-room-active="true"]').getAttribute('data-room-chip') } })
  assert.equal(view.room?.task_id, created.taskId)
  await page.close()
})

test('F038-CODE-039：有附件时发送旁 ▾ 的「仅创建」置灰并写明原因；移除附件后恢复', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openTaskEntry(page)
  await page.locator('[data-new-entry-attach-input]').setInputFiles([{ name: 'a.md', mimeType: 'text/markdown', buffer: Buffer.from('x\n') }])
  await page.locator('[data-new-entry-attachment="a.md"]').waitFor({ timeout: 5_000 })
  await page.locator('[data-new-entry-more]').click()
  const item = page.locator('[role="menuitem"]', { has: page.locator('[data-new-entry-create]') })
  assert.equal(await item.isDisabled(), true, '有附件：仅创建置灰')
  assert.match(await item.innerText(), /仅创建不带附件/u)
  await page.keyboard.press('Escape')
  await page.locator('[aria-label="移除 a.md"]').click()
  await page.locator('[data-new-entry-more]').click()
  assert.equal(await page.locator('[role="menuitem"]', { has: page.locator('[data-new-entry-create]') }).isDisabled(), false, '移除附件后恢复')
  await page.close()
})

test('F038-CODE-040 任务内新建页发送成功后草稿被清：再点「＋ 新会话」输入框是空的（刷新后也是）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTaskWithId(page, `发送后清草稿 ${String(Date.now())}`)
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  await send(page, `这条发出去 ${String(Date.now())}`, ['c:e2e-full'])
  await page.locator('[data-room-chip]').nth(1).waitFor({ timeout: 20_000 })
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  await page.waitForTimeout(500)
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '', '再开新会话：输入框为空')
  await page.reload()
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await page.locator('[data-task-row]').first().click()
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  await page.waitForTimeout(500)
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '', '刷新后草稿也不在')
  await page.close()
})

test('AC-010 独立会话首派快照取会话档：严格档会话的首派 approval_tier_snapshot = strict，自动档 = auto', { skip: SKIP }, async () => {
  const page = await env.current.open()
  for (const tier of ['strict', 'auto'] as const) {
    const roomId = await startSoloRoom(page, `首派快照 ${tier} ${String(Date.now())}`, tier)
    let snapshot: string | undefined
    for (let i = 0; i < 40 && snapshot === undefined; i++) {
      const view = await callRemote<{ dispatches: readonly { approval_tier_snapshot?: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
      snapshot = view.dispatches[0]?.approval_tier_snapshot
      if (snapshot === undefined) await page.waitForTimeout(250)
    }
    assert.equal(snapshot, tier, `${tier} 会话的首派按会话档冻结`)
  }
  await page.close()
})

test('J5 任务内新建页：选检视后借同任务已有会话做上下文预览', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTaskWithId(page, `任务内预览 ${String(Date.now())}`)
  await send(page, '主会话先聊一句', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await page.locator('[data-room-new]').click()
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 5_000 })
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="c:e2e-full"]:not([data-effort])').first().click()
  await page.fill('[data-orkest-composer-input]', '新会话里的第一句')
  assert.equal(await page.locator('[data-mode-button]').getAttribute('data-mode-button'), 'discuss')
  await pickMode(page, 'verify')
  await page.locator('[data-dispatch-panel]').waitFor({ timeout: 5_000 })
  // 新会话尚无派工，检视预览借同任务主会话的回答。
  await page.locator('[data-subject-select]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-dispatch-panel]').innerText(), /检视对象[\s\S]*的回答/u, '检视对象取自同任务主会话的回答（借同任务会话做预览）')
  assert.equal(await page.locator('[data-dispatch-panel] [role="alert"]').count(), 0, '预览没有报错')
  await page.close()
})
