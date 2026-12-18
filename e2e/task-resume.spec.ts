/**
 * F056 Phase 1 · T015 (`AC-018`) —— 端到端连续旅程失败基线：
 * 不启用工作台服务，在隔离真实 dsh 实例（Core + Artifact + Evidence）中：
 * 任务列表选项目 A → 定位含 1/2 主张与未关闭主要发现的任务 → 核对证据与待办 →
 * 携带 F016 已支持的发现摘要（`finding_brief`）续派给替身执行器 → 核对唯一派工回执、来源标识与替身收到的固定材料 →
 * 返回任务列表恢复项目 A 范围与列表定位锚点（桌面 1440×900 与窄窗 390×844）。
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { waitTerminal } from './support/evidence.ts'
import { SKIP, useEnv } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'
import { createDualProjectFixture, F056_SELECTORS, seedEvidenceAndVersionsFixture } from './support/workbench-f056.ts'

const env = useEnv({ artifact: true, evidence: true })
const cleanups: (() => void)[] = []
after(() => { for (const fn of cleanups) fn() })

test('T015 (AC-018): 任务列表选项目 → 核对证据 → 携带 F016 发现摘要续派 → 核对回执与来源 → 返回原列表（桌面与窄窗）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const fx = await createDualProjectFixture(page, 't015')
  cleanups.push(() => { fx.cleanup() })
  await seedEvidenceAndVersionsFixture(page, fx.taskA.taskId, fx.taskA.roomId)

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)

    // 1. 从任务列表切到项目 A 范围并进入目标任务
    if (viewport.width < 768) {
      const opener = page.locator('[data-orkest-rail-opener]')
      await opener.waitFor({ state: 'visible', timeout: 10_000 })
      await opener.click()
    }
    await page.click(F056_SELECTORS.railItem('task'))
    if (viewport.width < 768) {
      const listDrawerBtn = page.locator('[data-list-drawer-open]')
      await listDrawerBtn.waitFor({ state: 'visible', timeout: 10_000 })
      if (await page.locator(F056_SELECTORS.projectScope).count() === 0) await listDrawerBtn.click()
    }
    await page.click(F056_SELECTORS.projectScope)
    await page.click(F056_SELECTORS.projectScopeOption(fx.projectA.project_id))
    await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()

    // 2. 在概览核对 1/2 独立验证与未关闭发现，进入验证页携带 F016 发现摘要回会话
    await page.click(F056_SELECTORS.taskTab('overview'))
    await page.locator(F056_SELECTORS.overviewFindingCard).waitFor({ timeout: 10_000 })
    await page.click(F056_SELECTORS.taskTab('acceptance'))
    await page.locator('[data-finding-send-brief]').first().click()

    // 3. 等待发现摘要与默认收件人就位，在固定底部输入框填写修复指令并发送，核对仅新增一条派工回执且带 finding_brief 来源
    await page.locator('[data-composer-bound-brief]').waitFor({ timeout: 10_000 })
    await page.locator('[data-mention-chip]').first().waitFor({ timeout: 10_000 })
    const beforeView = await callRemote<{ dispatches: readonly { dispatch_id: string; state: string; finding_brief?: unknown }[] }>(page, 'orkestProjection/roomView', { input: { roomId: fx.taskA.roomId } })
    const beforeNonProposed = beforeView.dispatches.filter(d => d.state !== 'proposed').length

    await page.fill('[data-orkest-composer-input]', `T015 携带发现摘要续派修复 (${String(viewport.width)})`)
    await page.click('[data-send]')

    await page.waitForFunction(
      expected => document.querySelectorAll('[data-dispatch-row]').length > expected,
      beforeNonProposed,
      { timeout: 15_000 },
    )
    const afterView = await callRemote<{ dispatches: readonly { dispatch_id: string; state: string; finding_brief?: unknown }[] }>(page, 'orkestProjection/roomView', { input: { roomId: fx.taskA.roomId } })
    const nonProposed = afterView.dispatches.filter(d => d.state !== 'proposed')
    assert.equal(nonProposed.length, beforeNonProposed + 1, '续派必须只产生一条唯一派工回执')
    const newest = nonProposed[nonProposed.length - 1]!
    assert.ok(newest.finding_brief !== undefined, '续派回执必须记录 F016 固定发现摘要来源')
    await waitTerminal(page, fx.taskA.roomId, newest.dispatch_id)

    // 4. 列表选择没有跨页来源。桌面列表仍在，窄窗从标题栏展开同一个列表。
    assert.equal(await page.locator(F056_SELECTORS.detailBack).count(), 0)
    if (viewport.width < 768) await page.click('[data-list-drawer-open]')
    assert.equal(await page.locator(F056_SELECTORS.projectScope).getAttribute('data-project-scope-value'), fx.projectA.project_id, '返回任务列表必须恢复项目 A 范围')
    await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).waitFor({ timeout: 10_000 })
  }

  await page.close()
})
