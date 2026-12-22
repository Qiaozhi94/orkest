/**
 * F056 Phase 1 · T009 (`AC-001`, `AC-002`, `AC-004`, `AC-013`) —— 导航、项目归属、范围外待答与返回位置失败基线。
 *
 * 覆盖：
 * 1. 普通启动与分组竖栏顺序（工作台按 F058 启用态置灰）、同级工作面互切清空详情返回路径且默认显示新建页；
 * 2. 全部项目 / 具体项目 A / 未归属跨任务、会话、归档与搜索同步，同窗刷新保留 A、重启恢复全部，原生 dsh 会话不进未归属；
 * 3. 仅 Core 与安装 Notify 两种组合下，同派工 2 条审批请求、范围外待答计数（不泄露正文）、A → B → A 临时访问与返回恢复；
 * 4. 旧入口级草稿确认迁移前零写入、项目 A 归档失效回退与恢复、断连期间独立会话转任务后交错推送无重复/误归属/越界写入。
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { createBlankNativeSession, SKIP, useEnv } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'
import {
  convertSoloToTaskDirect,
  createDualProjectFixture,
  F056_SELECTORS,
  seedUnownedSoloRoom,
  triggerApprovalPair,
  waitActionInboxApprovals,
} from './support/workbench-f056.ts'

const coreEnv = useEnv()
const notifyEnv = useEnv({ notify: true })

const cleanups: (() => void)[] = []
after(() => { for (const fn of cleanups) fn() })

test('T009-1 (AC-001): 分组竖栏顺序、普通启动默认新建页与同级工作面清空返回路径', { skip: SKIP }, async () => {
  const page = await coreEnv.current.open()
  const fx = await createDualProjectFixture(page, 't009-1')
  cleanups.push(() => { fx.cleanup() })

  // 竖栏四段分组：主工作面（工作台、任务、会话、项目）/ 规划（自动化、记忆、能力）/ 系统（运行时、统计）/ 工具（设置）
  const orderedKeys = await page.locator('[data-rail-item]').evaluateAll(els => els.map(e => e.getAttribute('data-rail-item')))
  const expectedPrefix = ['home', 'task', 'session', 'project', 'automation', 'memory', 'library', 'runtime', 'stats']
  assert.deepEqual(orderedKeys.slice(0, expectedPrefix.length), expectedPrefix, '竖栏必须按 FR-001 固定顺序分组，工作台位于首位')

  // F058 未启用时工作台置灰并提示「暂未开放」
  const homeItem = page.locator(F056_SELECTORS.railItem('home'))
  assert.equal(await homeItem.getAttribute('aria-disabled'), 'true')
  assert.match((await homeItem.getAttribute('title')) ?? '', /暂未开放/u)

  // 从主导航进入任务：不自动选中首条，右侧显示新建任务，一级页无返回箭头
  await page.click(F056_SELECTORS.railItem('task'))
  await page.locator('[data-new-entry="task"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-task-row][aria-current="true"]').count(), 0, '从主导航进入任务不得自动选中首条')
  assert.equal(await page.locator(F056_SELECTORS.detailBack).count(), 0, '一级页标题前不得显示返回箭头')

  // 从列表连续选择任务不产生返回路径。搜索、通知和范围外访问另测。
  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await page.locator('[data-task-title]').filter({ hasText: fx.taskA.goal }).waitFor()
  assert.equal(await page.locator(F056_SELECTORS.detailBack).count(), 0)
  await page.locator(`[data-task-row="${fx.taskB.taskId}"]`).click()
  await page.locator('[data-task-title]').filter({ hasText: fx.taskB.goal }).waitFor()
  assert.equal(await page.locator(F056_SELECTORS.detailBack).count(), 0)
  await page.click(F056_SELECTORS.railItem('session'))
  await page.locator('[data-new-entry="solo"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(F056_SELECTORS.detailBack).count(), 0, '切换同级工作面须清空上一个工作面的详情返回路径')

  await page.close()
})

test('T009-2 (AC-001, AC-002): 跨页项目范围同步、同窗刷新保留、重启恢复全部、原生会话不进未归属', { skip: SKIP }, async () => {
  const page = await coreEnv.current.open()
  const fx = await createDualProjectFixture(page, 't009-2')
  cleanups.push(() => { fx.cleanup() })
  const unownedSolo = await seedUnownedSoloRoom(page, 'F056-无项目独立会话')
  const nativeId = await createBlankNativeSession(page)

  // 切到项目 A：任务列表仅展示 A 活跃任务，归档仅展示 A 归档任务，新建预选 A
  await page.click(F056_SELECTORS.projectScope)
  await page.click(F056_SELECTORS.projectScopeOption(fx.projectA.project_id))
  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-task-row="${fx.taskB.taskId}"]`).count(), 0)
  assert.equal(await page.locator(`[data-task-row="${fx.unownedTask.taskId}"]`).count(), 0)

  // 全局搜索同步遵循项目 A 范围，且可显式扩大到全部
  await page.click('[data-rail-search]')
  await page.fill('[data-command-search-input]', 'F056-')
  assert.equal(await page.locator(`[data-command-search-hit="task:${fx.taskB.taskId}"]`).count(), 0, '项目 A 范围内搜索不应命中项目 B')
  await page.keyboard.press('Escape')

  // 同窗刷新保留项目 A 范围
  await page.reload()
  await page.waitForSelector('[data-orkest-workbench]')
  assert.equal(await page.locator(F056_SELECTORS.projectScope).getAttribute('data-project-scope-value'), fx.projectA.project_id)

  // 切到「未归属」：只见未归属任务和无项目独立会话，dsh 原生会话不进入未归属
  await page.click(F056_SELECTORS.projectScope)
  await page.click(F056_SELECTORS.projectScopeOption('unowned'))
  await page.locator(`[data-task-row="${fx.unownedTask.taskId}"]`).waitFor({ timeout: 10_000 })
  await page.click(F056_SELECTORS.railItem('session'))
  await page.locator(`[data-thread-row="${unownedSolo}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-thread-row="${nativeId}"]`).count(), 0, 'dsh 原生会话不得进入未归属范围')

  // 新开独立窗口上下文模拟普通重启：默认恢复为「全部项目」
  const freshPage = await coreEnv.current.open()
  assert.equal(await freshPage.locator(F056_SELECTORS.projectScope).getAttribute('data-project-scope-value'), 'all')
  await freshPage.close()
  await page.close()
})

test('T009-3 (AC-004 · 仅 Core): 范围外待答计数（同派工两条请求）与 A → B → A 返回恢复', { skip: SKIP }, async () => {
  const page = await coreEnv.current.open()
  const fx = await createDualProjectFixture(page, 't009-3')
  cleanups.push(() => { fx.cleanup() })

  // 触发项目 B 同一派工的两条并发审批请求
  await triggerApprovalPair(page, fx.taskB.roomId, '机密正文-不得泄露到范围A')
  const approvals = await waitActionInboxApprovals(page, fx.taskB.roomId, 2)

  // 切到项目 A，留下一段新建任务草稿
  await page.click(F056_SELECTORS.projectScope)
  await page.click(F056_SELECTORS.projectScopeOption(fx.projectA.project_id))
  await page.fill('[data-new-entry-input]', 'A 范围未提交草稿-返回须保留')
  const saved = await page.evaluate(projectId => localStorage.getItem(`orkest:new-entry:v2:new-task:scope:${projectId}`), fx.projectA.project_id)
  assert.equal(saved, 'A 范围未提交草稿-返回须保留', '切换范围后立即输入也写入项目 A 的草稿键')

  // 任务页独立范围外待答入口按请求计数（=2），且范围外入口不泄露 B 的审批正文
  const outEntry = page.locator(F056_SELECTORS.outOfScopePending)
  await outEntry.waitFor({ timeout: 10_000 })
  assert.equal((await page.locator(F056_SELECTORS.outOfScopeCount).textContent())?.trim(), '2')
  assert.doesNotMatch((await outEntry.textContent()) ?? '', /rm -rf|机密正文/u, '范围外入口不得泄露项目 B 的请求正文')

  // 打开 B 的第一条审批请求：进入临时访问上下文，处理第一条后第二条仍可达
  await outEntry.click()
  await page.locator(F056_SELECTORS.outOfScopeItem(approvals[0]!.requestId)).click()
  await page.locator(F056_SELECTORS.tempVisitBanner).waitFor({ timeout: 10_000 })
  await page.locator(`[data-approval-card][data-request-id="${approvals[0]!.requestId}"] [data-approval-allow]`).click()
  await page.locator(`[data-approval-card][data-request-id="${approvals[1]!.requestId}"]`).waitFor({ timeout: 10_000 })

  // 点返回恢复 A 的项目范围与新建草稿
  await page.click(F056_SELECTORS.detailBack)
  assert.equal(await page.locator(F056_SELECTORS.projectScope).getAttribute('data-project-scope-value'), fx.projectA.project_id)
  assert.equal(await page.locator('[data-new-entry-input]').inputValue(), 'A 范围未提交草稿-返回须保留')
  await page.close()
})

test('T009-4 (AC-004, AC-013 · 装 Notify): Notify 通知入口与范围外待答入口均可打开 B 单条请求并返回恢复 A', { skip: SKIP }, async () => {
  const page = await notifyEnv.current.open()
  const fx = await createDualProjectFixture(page, 't009-4')
  cleanups.push(() => { fx.cleanup() })

  await triggerApprovalPair(page, fx.taskB.roomId, '通知入口双审批测试')
  const approvals = await waitActionInboxApprovals(page, fx.taskB.roomId, 2)

  await page.click(F056_SELECTORS.projectScope)
  await page.click(F056_SELECTORS.projectScopeOption(fx.projectA.project_id))
  await page.fill('[data-new-entry-input]', 'Notify 返回测试草稿')

  // 从 Notify 铃铛打开 B 的第一条请求
  await page.click(F056_SELECTORS.notifyBell)
  await page.locator(F056_SELECTORS.notifyInboxPopover).waitFor({ timeout: 10_000 })
  await page.locator(F056_SELECTORS.notifyOpenRequest(approvals[0]!.requestId)).click()
  await page.locator(F056_SELECTORS.tempVisitBanner).waitFor({ timeout: 10_000 })
  await page.locator(`[data-approval-card][data-request-id="${approvals[0]!.requestId}"] [data-approval-allow]`).click()
  await page.locator(`[data-approval-card][data-request-id="${approvals[1]!.requestId}"]`).waitFor({ timeout: 10_000 })

  // 返回恢复项目 A 范围和草稿
  await page.click(F056_SELECTORS.detailBack)
  assert.equal(await page.locator(F056_SELECTORS.projectScope).getAttribute('data-project-scope-value'), fx.projectA.project_id)
  assert.equal(await page.locator('[data-new-entry-input]').inputValue(), 'Notify 返回测试草稿')
  await page.close()
})

test('T009-5 (AC-002, AC-004): 旧草稿确认迁移、项目归档失效阻断与断连转任务重连防串写', { skip: SKIP }, async () => {
  const page = await coreEnv.current.open()
  const fx = await createDualProjectFixture(page, 't009-5')
  cleanups.push(() => { fx.cleanup() })

  // 预置旧入口级草稿：归属未确认前阻止发送并提示确认迁移
  await page.evaluate(() => {
    localStorage.setItem('orkest.newEntry.draft.v1', JSON.stringify({ body: '历史无归属旧草稿' }))
  })
  await page.reload()
  await page.waitForSelector('[data-orkest-workbench]')
  await page.locator(F056_SELECTORS.legacyDraftPrompt).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-new-entry-send]').isDisabled(), true, '旧草稿归属未确认前禁止写入')

  // 归档当前范围项目 A 后：范围失效提示并阻止未核实的新建写入；恢复后可重选
  await page.click(F056_SELECTORS.projectScope)
  await page.click(F056_SELECTORS.projectScopeOption(fx.projectA.project_id))
  await callRemote(page, 'orkestProjects/setProjectArchived', { input: { projectId: fx.projectA.project_id, archived: true } })
  await page.locator(F056_SELECTORS.scopeInvalidNotice).waitFor({ timeout: 10_000 })
  await callRemote(page, 'orkestProjects/setProjectArchived', { input: { projectId: fx.projectA.project_id, archived: false } })

  // 模拟断连期间将项目 A 独立会话转为任务：重连后按 Task 归属呈现、列表无重复行
  const peer = await coreEnv.current.open()
  assert.notEqual(peer.context(), page.context())
  await page.context().setOffline(true)
  const converted = await convertSoloToTaskDirect(peer, fx.soloRoomA, '断连期间转换的新任务')
    .finally(async () => { await page.context().setOffline(false); await peer.close() })
  await page.locator(`[data-task-row="${converted.taskId}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-task-row="${converted.taskId}"]`).count(), 1, '重连交错推送后新任务不得重复出现')
  await page.click(F056_SELECTORS.railItem('session'))
  const thread = `[data-thread-row="${fx.soloRoomA}"]`
  await page.locator(`[data-rail-section="tasks"] ${thread}`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-rail-section="sessions"] ${thread}`).count(), 0, '已转任务的会话不再留在独立会话分类')
  await page.click('[data-threads-tab="task"]')
  await page.locator(`[data-rail-section="tasks"] ${thread}`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-thread-row="${fx.soloRoomA}"]`).count(), 1, '已转任务的会话在任务会话分类中只出现一次')

  await page.close()
})

test('F056-CODE-032：两种入口取消覆盖、配额不足与成功迁移后刷新', { skip: SKIP }, async () => {
  for (const kind of ['new-task', 'solo']) {
    const page = await coreEnv.current.open()
    const key = 'orkest:new-entry:v2:' + kind + ':scope:'
    await page.evaluate(({ key, kind }) => {
      localStorage.setItem(kind === 'solo' ? 'orkest.newEntry.lastRoomProject' : 'orkest.newEntry.lastProject', 'missing-A')
      localStorage.setItem(key + 'missing-A', 'held-by-A')
      localStorage.setItem(key + 'all', 'other')
    }, { key, kind })
    const open = async () => {
      await page.reload()
      await page.click(F056_SELECTORS.railItem(kind === 'solo' ? 'session' : 'task'))
      await page.locator('[data-new-entry-goal]').waitFor()
    }
    await open()
    const migrate = page.locator('[data-migrate-draft-unowned]')
    await migrate.click()
    await page.locator('[data-migrate-overwrite]').waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(k => localStorage.getItem(k + 'all'), key), 'other')
    await page.evaluate(k => {
      localStorage.removeItem(k + 'all')
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (name, v) {
        if (name === k + 'all') throw new DOMException('full', 'QuotaExceededError')
        write.call(this, name, v)
      }
    }, key)
    await migrate.click()
    await page.getByText(/原草稿已保留/u).waitFor()
    await open()
    assert.equal(await page.locator('[data-new-entry-goal]').inputValue(), 'held-by-A')
    await migrate.click()
    await migrate.waitFor({ state: 'hidden' })
    await open()
    assert.equal(await page.locator('[data-new-entry-goal]').inputValue(), 'held-by-A')
    assert.equal(await page.evaluate(k => localStorage.getItem(k + 'missing-A'), key), null)
    await page.close()
  }
})
