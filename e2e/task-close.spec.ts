/**
 * F011 T027 / T028（`FR-007`–`FR-011`、`UX-004`–`UX-006`、`AC-007`、`AC-009`、`AC-011`；基线 `f011-goal-edit-revision`、
 * `f011-lifecycle-*`、`f011-archive-filter`）——
 * - 改目标：概览就地编辑（空目标提示、第 N 版）与任务头入口；「这次给了它什么」按版本显示当次目标正文；
 * - 任务头生命周期菜单：关闭（先停再关：列出在跑成员、停止后关闭）/ 重新打开；不支持停止置灰；停不下来就地写明、任务保持进行中；
 * - 行菜单「归档…」与任务列表「已归档」开关、恢复；输入框只读态（任务已关闭 / 已归档）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openMemberProcess, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

const openTaskMenu = async (page: import('playwright').Page, item: string) => {
  await page.locator('[data-task-menu-toggle]').click()
  await page.locator(`[data-task-menu-item="${item}"]`).click()
}

test('改目标：空目标就地提示不保存；保存后第 2 版；任务头入口直达；下一次派工「这次给了它什么」显示第 2 版正文', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '改目标：第一版')
  await openTaskMenu(page, 'goal')
  await page.locator('[data-goal-input]').waitFor({ timeout: 5_000 })
  await page.fill('[data-goal-input]', '   ')
  await page.click('[data-goal-save]')
  assert.match(await page.locator('[data-goal-error]').innerText(), /目标不能为空/)
  await page.fill('[data-goal-input]', '改目标：第二版——安装段加上 Windows')
  await page.click('[data-goal-save]')
  await page.locator('[data-overview-goal]:has-text("第二版")').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-goal-revision]').innerText(), /第 2 版/)
  await page.click('[data-tab="room"]')
  // F011-CODE-006：时间线有「目标已修改（第 2 版）」系统行
  assert.match(await page.locator('[data-lifecycle-event="goal_changed"]').innerText({ timeout: 10_000 }), /目标已修改（第 2 版）/)
  await send(page, '按新目标写', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-dispatch-state="settled"]').first().waitFor({ timeout: 20_000 })
  await openMemberProcess(page.locator('[data-dispatch-row]').first())
  const given = page.locator('[data-given-goal-text]').first()
  await given.waitFor({ timeout: 10_000 })
  assert.match(await given.innerText(), /第 2 版/)
  assert.match(await given.innerText(), /第二版/)
  await page.close()
})

test('F011-CODE-007：两页同开一个任务——B 改目标后 A 的概览随推送更新；A 用旧基线保存撞冲突，就地写明最新目标、草稿保留，再存成第 3 版', { skip: SKIP }, async () => {
  const a = await env.current.open()
  await newTask(a, '双页：第一版')
  const taskId = await a.locator('[data-task-row][aria-current="true"]').getAttribute('data-task-row', { timeout: 10_000 })
  await openTaskMenu(a, 'goal')
  await a.locator('[data-goal-input]').waitFor({ timeout: 5_000 })
  await a.fill('[data-goal-input]', '双页：A 的草稿')
  const b = await env.current.open()
  await b.locator(`[data-task-row="${taskId ?? ''}"]`).click()
  await openTaskMenu(b, 'goal')
  await b.locator('[data-goal-input]').waitFor({ timeout: 5_000 })
  await b.fill('[data-goal-input]', '双页：B 改的第二版')
  await b.click('[data-goal-save]')
  await b.locator('[data-overview-goal]:has-text("B 改的第二版")').waitFor({ timeout: 10_000 })
  await a.click('[data-goal-save]')
  assert.match(await a.locator('[data-goal-error]').innerText({ timeout: 10_000 }), /别处已改为第 2 版：「双页：B 改的第二版」/)
  assert.equal(await a.inputValue('[data-goal-input]'), '双页：A 的草稿', '草稿保留')
  await a.click('[data-goal-save]')
  await a.locator('[data-overview-goal]:has-text("A 的草稿")').waitFor({ timeout: 10_000 })
  assert.match(await a.locator('[data-goal-revision]').innerText(), /第 3 版/)
  await b.locator('[data-overview-goal]:has-text("A 的草稿")').waitFor({ timeout: 10_000 }) // B 不刷新也跟上
  assert.match(await b.locator('[data-goal-revision]').innerText(), /第 3 版/)
  await a.close(); await b.close()
})

test('关闭任务（成员在跑）：确认框列出在跑成员与将作废项，停止并关闭 → 已关闭、输入框只读；重新打开后可继续', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '关闭：有成员在跑')
  await send(page, '[hold] 做着', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  await openTaskMenu(page, 'close')
  await page.locator('[data-wind-down][data-wind-down-action="close"] [data-wind-down-member]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-wind-down-member]').getAttribute('data-wind-down-member-state'), 'running')
  assert.equal(await page.locator('[data-wind-down-void]').getAttribute('data-wind-down-void'), '0/0')
  assert.match(await page.locator('[data-wind-down-confirm]').innerText(), /停止并关闭/)
  await page.locator('[data-wind-down-confirm]').click()
  await page.locator('[data-composer-lock="task_closed"]').waitFor({ timeout: 20_000 })
  assert.match(await page.locator('[data-composer-lock]').innerText(), /任务已关闭：重新打开后可继续/)
  assert.match(await page.locator('[data-task-meta]').innerText(), /已关闭/)
  await page.locator('[data-dispatch-row][data-observed="stopped"]').waitFor({ timeout: 10_000 })
  // F011-CODE-006：关闭的系统行写明停下的成员
  assert.match(await page.locator('[data-lifecycle-event="task_closed"]').innerText({ timeout: 10_000 }), /任务已关闭 · 停下 1 个成员/)
  await openTaskMenu(page, 'reopen')
  await page.locator('[data-composer-lock]').waitFor({ state: 'detached', timeout: 20_000 })
  await page.locator('[data-lifecycle-event="task_reopened"]').waitFor({ timeout: 10_000 })
  assert.doesNotMatch(await page.locator('[data-task-meta]').innerText(), /已关闭|已归档/u)
  await page.close()
})

test('不支持停止：成员行写明原因、确认键置灰；停不下来：就地写明成员与原因，任务保持进行中', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '关闭：停不下来')
  await send(page, '[hold] 只能跑完', ['c:e2e-limited'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  await openTaskMenu(page, 'close')
  await page.locator('[data-wind-down-member]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-wind-down-member]').getAttribute('data-wind-down-member-state'), 'unstoppable')
  assert.match(await page.locator('[data-wind-down-member]').innerText(), /不支持停止：等它跑完再关/)
  assert.equal(await page.locator('[data-wind-down-confirm]').isDisabled(), true)
  await page.locator('[data-wind-down-cancel]').click()

  await newTask(page, '关闭：停止被拒')
  await send(page, '[hold-stuck] 停不下来', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  await openTaskMenu(page, 'close')
  await page.locator('[data-wind-down-member]').waitFor({ timeout: 10_000 })
  await page.locator('[data-wind-down-confirm]').click()
  await page.locator('[data-wind-down-failed]').waitFor({ timeout: 40_000 })
  assert.match(await page.locator('[data-wind-down-failed]').innerText(), /停不下来/)
  assert.match(await page.locator('[data-wind-down-failed]').innerText(), /任务保持进行中/)
  await page.locator('[data-wind-down-confirm]').click()
  assert.doesNotMatch(await page.locator('[data-task-meta]').innerText(), /已关闭|已归档/u)
  assert.equal(await page.locator('[data-composer-lock]').count(), 0)
  await page.close()
})

test('行菜单「归档…」：归档后从分组消失，「已归档」开关打开可见并带标记；恢复回到进行中', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '归档：从列表移出')
  const id = await page.locator('[data-task-row][aria-current="true"]').getAttribute('data-task-row')
  await page.locator(`[data-row-menu="${id}"] button[aria-label="任务操作"]`).click()
  await page.locator('[data-row-menu-item="archive"]').click()
  await page.locator('[data-wind-down][data-wind-down-action="archive"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-wind-down-confirm]').click()
  await page.locator(`[data-task-row="${id}"]`).waitFor({ state: 'detached', timeout: 20_000 })
  await page.locator('[data-rail-archive]').click()
  await page.locator(`[data-task-row="${id}"] [data-task-archived]`).waitFor({ timeout: 10_000 })
  await page.locator(`[data-task-row="${id}"]`).click()
  assert.match(await page.locator('[data-composer-lock="task_archived"]').innerText(), /任务已归档：恢复后可继续/)
  await page.locator(`[data-row-menu="${id}"] button[aria-label="任务操作"]`).click()
  await page.locator('[data-row-menu-item="archive"]').click() // 已归档的行这一项是「恢复」
  await page.locator(`[data-task-row="${id}"] [data-task-archived]`).waitFor({ state: 'detached', timeout: 20_000 })
  await page.locator('[data-rail-archive-back]').click()
  await page.locator(`[data-task-row="${id}"]`).waitFor({ timeout: 10_000 })
  // 锁来自 Room 视图（watchRoom 的 taskLifecycle / 进行中的生命周期操作），行来自任务列表（watchTaskList）：两条流先后到达，
  // 等锁消失而不是在行出现的同一刻去数（BUG-20261124001）。
  await page.locator('[data-composer-lock]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await page.locator('[data-composer-lock]').count(), 0)
  await page.close()
})
