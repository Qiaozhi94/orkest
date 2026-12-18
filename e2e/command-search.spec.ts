/**
 * F038 [TEST] T104（US-005 / AC-006）—— 旅程 J4：全局搜索（Ctrl+Shift+. 打开、命中任务与会话并打开、Esc 关闭、空态）。
 * 真机 e2e，`ORKEST_E2E=1` 才跑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { openSoloDraft, createNativeSession, lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect, startSoloRoom, startTaskRoom } from './support/remote.ts'

const env = useEnv()

test('J4 Ctrl+Shift+. 搜索命中任务并打开（US-005 / AC-006）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '修 README 的安装段')
  await page.locator('[data-rail-search]').focus()
  await page.keyboard.press('Control+Shift+.')
  await page.locator('[data-command-search]').waitFor({ timeout: 10_000 })
  const panel = await page.locator('[data-command-search]').boundingBox()
  const viewport = page.viewportSize()
  assert.ok(panel && viewport)
  assert.equal(panel.width, 460)
  assert.ok(Math.abs(panel.x * 2 + panel.width - viewport.width) <= 1)
  assert.ok(Math.abs(panel.y * 2 + panel.height - viewport.height) <= 1)
  assert.equal((await page.locator('[data-command-search-input]').boundingBox())?.height, 40)
  await page.fill('[data-command-search-input]', 'README')
  await page.locator('[data-command-search-hit]').first().waitFor({ timeout: 5_000 })
  await page.keyboard.press('Enter')
  await page.locator('[data-command-search]').waitFor({ state: 'detached', timeout: 5_000 })
  await page.close()
})

test('J4 空态与 Esc 关闭（US-005 / AC-006）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-rail-search]').focus()
  await page.keyboard.press('Control+Shift+.')
  await page.locator('[data-command-search]').waitFor({ timeout: 10_000 })
  await page.fill('[data-command-search-input]', '不存在的关键字zzz')
  await page.locator('[data-command-search-empty]').waitFor({ timeout: 5_000 })
  await page.keyboard.press('Escape')
  await page.locator('[data-command-search]').waitFor({ state: 'detached', timeout: 5_000 })
  await page.close()
})

test('J4 搜索命中会话并切到会话面选中（US-005 / AC-006）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  const title = `搜索会话 ${String(Date.now())}`
  await page.fill('[data-new-entry-goal]', title)
  await page.locator('[data-new-entry-send]').click()
  await page.locator('[data-room-row]').first().waitFor({ timeout: 20_000 })
  // 回任务面，Ctrl+Shift+. 搜该会话 → 结果标明「会话」→ Enter 切到会话面
  await page.click('[data-rail-item="task"]')
  await page.locator('[data-rail-search]').focus()
  await page.keyboard.press('Control+Shift+.')
  await page.locator('[data-command-search]').waitFor({ timeout: 10_000 })
  await page.fill('[data-command-search-input]', title.slice(0, 6))
  const hit = page.locator('[data-command-search-hit]').first()
  await hit.waitFor({ timeout: 5_000 })
  // F038-CODE-035：断言类型标签元素本身（命中标题里本来就含「会话」，整行文本匹配恒真）
  assert.equal(await hit.locator('[data-command-search-kind]').innerText(), '会话', '结果标明类型')
  assert.equal(await hit.locator('[data-command-search-kind]').getAttribute('data-command-search-kind'), 'room')
  await page.keyboard.press('Enter')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.close()
})

// ---------------------------------------------------------------- Round 3 补齐（CODE-005 / 021 / 030 / 035）

async function searchFor(page: Page, query: string): Promise<void> {
  await page.locator('[data-rail-search], [data-threads-search]').focus()
  await page.keyboard.press('Control+Shift+.')
  await page.locator('[data-command-search]').waitFor({ timeout: 10_000 })
  await page.fill('[data-command-search-input]', query)
}
const hitKeys = (page: Page): Promise<string[]> => page.locator('[data-command-search-hit]').evaluateAll(els => els.map(e => e.getAttribute('data-command-search-hit') ?? ''))

test('J4 Esc 关闭后焦点回到打开前的位置（左栏「搜索」按钮）（US-005 场景 2）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-rail-search]').click()
  await page.locator('[data-command-search]').waitFor({ timeout: 10_000 })
  await page.keyboard.press('Escape')
  await page.locator('[data-command-search]').waitFor({ state: 'detached', timeout: 5_000 })
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-rail-search')), true, '焦点回到「搜索」按钮')
  await page.close()
})

test('J4 目标只在第二行、从未打开过的任务也能搜到，结果带命中片段；改名后按新名命中、旧名不再命中；改目标后命中新目标（IR-003 / FR-006）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  const word = `qzx${stamp}`
  const created = await createTaskDirect(page, `第一行无关 ${stamp}\n第二行说明里有独特词 ${word} 以及后文`)
  // 从未打开过：只经 Remote 建出，直接搜
  await searchFor(page, word)
  const hit = page.locator(`[data-command-search-hit="task:${created.task.task_id}"]`)
  await hit.waitFor({ timeout: 10_000 })
  assert.equal(await hit.locator('[data-command-search-kind]').innerText(), '任务')
  assert.equal(await hit.locator('[data-command-search-snippet] mark').innerText(), word, '片段高亮命中词')
  assert.match(await hit.locator('[data-command-search-snippet]').innerText(), /独特词/u, '片段带命中处的上下文')
  await page.keyboard.press('Escape')

  // 改名：新标题命中，旧标题（目标首行）不再作为标题命中
  const renamed = `改名后的标题${stamp}`
  await callRemote(page, 'orkestTasks/setTitle', { input: { taskId: created.task.task_id, title: renamed } })
  await searchFor(page, `改名后的标题${stamp}`)
  await page.locator(`[data-command-search-hit="task:${created.task.task_id}"]`).waitFor({ timeout: 10_000 })
  await page.keyboard.press('Escape')

  // 改目标：新目标里的词命中，旧目标里的词不再命中
  const newWord = `neo${stamp}`
  await callRemote(page, 'orkestTasks/setGoal', { input: { taskId: created.task.task_id, goal: `全新的目标 ${newWord}`, expectedRevision: 1 } })
  await searchFor(page, newWord)
  await page.locator(`[data-command-search-hit="task:${created.task.task_id}"]`).waitFor({ timeout: 10_000 })
  await page.fill('[data-command-search-input]', word)
  await page.locator('[data-command-search-empty]').waitFor({ timeout: 5_000 })
  await page.close()
})

test('J4 ↑↓ 选择：Enter 打开的是高亮的那一行，不是第一行（FR-006）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  const first = await createTaskDirect(page, `选中甲${stamp} 共同词${stamp}`)
  const second = await createTaskDirect(page, `选中乙${stamp} 共同词${stamp}`)
  await searchFor(page, `共同词${stamp}`)
  // 任务与它们的主会话（会话标题取目标首行）都会命中，共 4 行且陆续到达：等齐再读，否则读完之后列表还在变，高亮的就不是读到的那一行。
  await page.locator('[data-command-search-hit]').nth(3).waitFor({ timeout: 10_000 })
  const keys = await hitKeys(page)
  // 两个任务谁排前取决于活动时刻的毫秒，不固定——取排在后面的那个任务命中作为目标，保证它不是第一行。
  const taskIds = [first.task.task_id, second.task.task_id]
  const at = Math.max(...taskIds.map(id => keys.indexOf(`task:${id}`)))
  assert.ok(at > 0, `目标不是第一行（${keys.join(' ')}）：只有这样才能证明 Enter 开的是高亮行而不是第一行`)
  const want = keys[at] ?? ''
  for (let i = 0; i < at; i++) await page.keyboard.press('ArrowDown')
  assert.equal(await page.locator('[data-command-search-hit][aria-selected="true"]').getAttribute('data-command-search-hit'), want, '↓ 后高亮的是目标行')
  await page.keyboard.press('Enter')
  await page.locator(`[data-task-row="${want.replace('task:', '')}"][aria-current="true"]`).waitFor({ timeout: 10_000 })
  await page.close()
})

test('J4 成员会话不进搜索结果：派工后按指令文本搜，只有任务命中，没有 dsh 原生会话行（NFR-003 / #39）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  await newTask(page, `成员搜索${stamp}`)
  await send(page, `成员会话里的独特话 mq${stamp}`, ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  await searchFor(page, stamp)
  await page.locator('[data-command-search-hit]').first().waitFor({ timeout: 10_000 })
  const keys = await hitKeys(page)
  assert.ok(keys.some(k => k.startsWith('task:')), '任务命中')
  assert.equal(keys.filter(k => k.startsWith('native:')).length, 0, '成员会话（dsh 原生会话）不在结果里')
  await page.close()
})

test('J4 搜索打开任务里的会话：落会话面「任务」档并选中它，不改独立档的选中项（F038-CODE-030）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  const solo = await startSoloRoom(page, `独立档选中${stamp}`)
  const task = await createTaskDirect(page, `搜索任务会话${stamp}`)
  const second = await startTaskRoom(page, task.task.task_id, `任务里的会话${stamp}`)
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-tab="solo"]')
  await page.locator(`[data-room-row="${solo}"]`).click()   // 独立档选中 solo
  await page.click('[data-rail-item="task"]')
  await searchFor(page, `任务里的会话${stamp}`)
  const hit = page.locator(`[data-command-search-hit="room:${second}"]`)
  await hit.waitFor({ timeout: 10_000 })
  assert.match(await hit.innerText(), /任务 · /u, '副标题写明所属任务')
  await page.keyboard.press('Enter')
  await page.locator('[data-threads-surface][data-threads-category="task"]').waitFor({ timeout: 10_000 })
  await page.locator(`[data-room-row="${second}"][aria-current="true"]`).waitFor({ timeout: 10_000 })
  // 独立档的选中项没被覆盖
  await page.click('[data-threads-tab="solo"]')
  await page.locator(`[data-room-row="${solo}"][aria-current="true"]`).waitFor({ timeout: 10_000 })
  await page.close()
})

test('J4 会话改名后：新名命中、旧名不再命中（会话只按标题检索）（FR-006）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  const roomId = await startSoloRoom(page, `旧会话名${stamp}`)
  await searchFor(page, `旧会话名${stamp}`)
  await page.locator(`[data-command-search-hit="room:${roomId}"]`).waitFor({ timeout: 10_000 })
  await page.keyboard.press('Escape')
  await callRemote(page, 'orkestRooms/renameRoom', { input: { roomId, title: `新会话名${stamp}` } })
  await searchFor(page, `新会话名${stamp}`)
  await page.locator(`[data-command-search-hit="room:${roomId}"]`).waitFor({ timeout: 10_000 })
  await page.fill('[data-command-search-input]', `旧会话名${stamp}`)
  await page.locator('[data-command-search-empty]').waitFor({ timeout: 5_000 })
  assert.equal(await page.locator(`[data-command-search-hit="room:${roomId}"]`).count(), 0, '旧名不再命中')
  await page.close()
})

test('J4 原生会话进搜索（正对照），成员会话不进：同一次搜索里原生会话在、成员会话不在（#39 / NFR-003）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const stamp = String(Date.now())
  const word = `zq${stamp}`
  // 成员会话：派工指令里带 word（成员会话的标题 / 内容里也有它）
  await newTask(page, `成员对照 ${word}`)
  await send(page, `成员会话里带着 ${word}`, ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const { ids } = await callRemote<{ ids: string[] }>(page, 'orkestProjection/memberSessionIds', { _input: {} })
  assert.ok(ids.length > 0, 'Core 清单里有成员会话')
  // 原生会话：标题里带 word（正对照——证明「搜到原生会话」这条路是通的，下面「没有」才不是空过）
  await page.click('[data-rail-item="session"]')
  const nativeId = await createNativeSession(page, `原生会话 ${word}`)
  await page.click('[data-rail-item="task"]')
  await searchFor(page, word)
  await page.locator(`[data-command-search-hit="native:${nativeId}"]`).waitFor({ timeout: 15_000 })
  const keys = await hitKeys(page)
  for (const memberId of ids) assert.equal(keys.includes(`native:${memberId}`), false, `成员会话 ${memberId} 不在结果里`)
  assert.ok(keys.some(k => k.startsWith('task:')), '任务命中也在')
  await page.close()
})
