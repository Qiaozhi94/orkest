/**
 * F016 T104 [TEST] / T033 旅程 J4 policy、贡献点与卸载（`US-004`, `US-006`, `AC-008`, `AC-009`, `AC-014`, `AC-015`）：
 * 真实 dsh（隔离 `DSH_HOME`、随机端口）+ 真实 Core + `@qiaozhi/orkest-evidence` 行 + 替身执行器（替身执行器都不在命令证据白名单内）。
 * 1. 「执行」：派工弹窗里对替身组合置灰（「该执行器的命令结果暂不能取证」）；绕过界面直接派 → 交付点以 `policy_denied` 结算（子码进 failure_detail）；
 * 2. 概览「验收 N/M 已独立验证」、任务头「验收」动作；
 * 3. 去掉 `orkest-evidence` 行重启 → 验收 tab absent、简况「能力当前不可用」、任务头动作消失、「执行」置灰「需要 Evidence 插件」、数据不删；
 * 4. 加回该行重启 → 历史主张可读、对账不重复（主张数不变）。
 * 建议 / 确认两处的 policy 拒绝由单测与旅程覆盖（`dispatch-policy.test.ts`、`tests/journeys/f016`），这里只走真实宿主的交付点。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:evidence && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 node --test e2e/evidence-uninstall.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { mention, SKIP, useEnv } from './support/orkest.ts'
import { createClaim, FULL, openTask, sendVia, waitTerminal } from './support/evidence.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const env = useEnv({ evidence: true })

async function executeOption(page: import('playwright').Page): Promise<{ disabled: boolean; title: string }> {
  await page.fill('[data-orkest-composer-input]', '')
  await mention(page, 'c:e2e-full')
  if (await page.locator('.orkest-mode-menu').count() === 0) await page.click('[data-mode-button]')
  const option = page.locator('.orkest-mode-menu [data-mode-choice="execute"]')
  await option.waitFor({ timeout: 10_000 })
  const res = { disabled: await option.getAttribute('data-mode-disabled') !== null, title: await option.getAttribute('title') ?? '' }
  await page.keyboard.press('Escape')
  return res
}

test('J4：policy、贡献点；卸载 orkest-evidence 重启 → 缺失态与数据保留；重装后历史可读、不重复', { skip: SKIP }, async t => {
  let page = await env.current.open()
  const { task, room } = await createTaskDirect(page, 'F016 J4 卸载')
  await openTask(page, task.task_id)
  const A = await createClaim(page, task.task_id, '登录失败三次锁定账号')
  await createClaim(page, task.task_id, '锁定时通知用户')

  await t.test('「执行」对白名单外执行器置灰；直接派 → 交付点 policy_denied（AC-008）', async () => {
    await page.click('[data-tab="room"]')
    const opt = await executeOption(page)
    assert.deepEqual([opt.disabled, opt.title], [true, '该执行器的命令结果暂不能取证'])
    const id = await sendVia(page, room.room_id, { body: '跑命令', comboRef: FULL, mode: 'execute' }).catch((e: unknown) => String(e))
    if (id.startsWith('dsp_')) {
      const d = await waitTerminal(page, room.room_id, id)
      assert.deepEqual([d.state, d.failure_code], ['failed', 'policy_denied'], JSON.stringify(d))
      assert.ok((d.failure_detail ?? '').length > 0, '子码进 failure_detail')
    } else {
      assert.match(id, /policy_denied|behavior_unavailable/u, '直接派工在受理点即被拒也算拒绝（以返回值结算）')
    }
  })

  await t.test('概览「验收 0/2 已独立验证」、任务头「验收」动作（AC-014）', async () => {
    await page.locator('[data-tab="overview"]').click()
    await page.locator('[data-overview-summary]').filter({ hasText: '验收 0/2 已独立验证' }).waitFor({ timeout: 15_000 })
    assert.equal(await page.locator('[data-task-action="evidence.open"]').count(), 1)
  })
  await page.close()

  await env.current.dsh.setEvidence(false)
  await env.current.dsh.restart()
  page = await env.current.open()
  await openTask(page, task.task_id)

  await t.test('卸载重启：验收 tab absent、简况「能力当前不可用」、任务头动作消失、「执行」置灰「需要 Evidence 插件」（AC-015）', async () => {
    await page.locator('[data-tab="acceptance"]').click()
    await page.locator('[data-plugin-view="acceptance"][data-plugin-state="absent"]').waitFor({ timeout: 15_000 })
    await page.locator('[data-tab="overview"]').click()
    const summary = page.locator('[data-overview-summary]')
    await summary.waitFor({ timeout: 10_000 })
    await page.getByText('能力当前不可用').first().waitFor({ timeout: 10_000 })
    assert.equal(await page.locator('[data-task-action="evidence.open"]').count(), 0)
    await page.click('[data-tab="room"]')
    const opt = await executeOption(page)
    assert.deepEqual([opt.disabled, opt.title], [true, '需要 Evidence 插件'])
  })
  await page.close()

  await env.current.dsh.setEvidence(true)
  await env.current.dsh.restart()
  page = await env.current.open()
  await openTask(page, task.task_id)

  await t.test('重装重启：历史主张可读、对账不重复（AC-015）', async () => {
    let view: { claims?: readonly { id: string }[] } = {}
    for (let i = 0; i < 50 && view.claims === undefined; i++) {
      view = await callRemote<typeof view>(page, 'orkestEvidence/view', { input: { taskId: task.task_id } })
      if (view.claims === undefined) await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.equal(view.claims?.length, 2, JSON.stringify(view))
    await page.locator('[data-task-action="evidence.open"]').click()
    await page.locator(`[data-plugin-view="acceptance"] [data-claim="${A}"]`).waitFor({ timeout: 15_000 })
  })
  await page.close()
})
