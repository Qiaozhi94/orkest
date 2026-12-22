/**
 * F056-CODE-016 —— 视觉场景统一采集器（仅供只读验收，设计基准另行导入）。
 */
import assert from 'node:assert/strict'
import { openProjects, pickProject } from './project-f042.ts'
import type { DualProjectFixture } from './workbench-f056.ts'
import type { Page } from 'playwright'

import { openDshSettings } from './orkest.ts'
import { F056_SELECTORS } from './workbench-f056.ts'
import { waitRoom } from './room-design/verify.ts'
import type { HitCheckSample, ScenarioCapture, VisualScenarioSpec } from './f056-visual-verifier.ts'

export async function sampleCenterHit(page: Page, selector: string, label: string): Promise<HitCheckSample> {
  const hit = await page.locator(selector).first().evaluate(el => {
    const r = el.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    const target = document.elementFromPoint(cx, cy)
    return {
      width: r.width,
      height: r.height,
      inside: target !== null && (target === el || el.contains(target)),
      hitTag: target?.tagName ?? null,
    }
  })
  return { label, ...hit }
}

export type VisualFixture = Pick<DualProjectFixture, 'projectA' | 'soloRoomA'> & {
  taskA: { taskId: string; roomId: string }
  taskB: { taskId: string }
}

export type VisualSceneCapture = ScenarioCapture & { readonly windowPng: Buffer }

export async function captureF056VisualScenario(
  page: Page,
  spec: VisualScenarioSpec,
  fx: VisualFixture,
  entry: 'workbench' | 'design' = 'workbench',
): Promise<VisualSceneCapture> {
  const { surface, viewport, theme, mode } = spec
  const design = entry === 'design'
  const rail = (name: string) => page.click(F056_SELECTORS.railItem(name))
  const titlebar = page.locator('[data-task-titlebar]')
  const wait = async (selector: string) => page.locator(selector).first().waitFor({ timeout: 10000 })
  const openInbox = async () => {
    await page.click(F056_SELECTORS.notifyBell)
    await wait(F056_SELECTORS.notifyInboxPopover)
    await wait('[data-ntf-channel="granted"]')
    await wait('[data-ntf-unread-count="3"]')
    await wait('[data-ntf-row][data-ntf-read="false"] [data-notify-request]')
    assert.equal(await page.locator('[data-ntf-mark]').count(), 3)
    assert.equal(await page.locator('[data-ntf-inbox] .notice-feed').evaluate(el => el.scrollTop), 0)
  }
  const task = async (id: string, tab: 'room' | 'overview' | 'resources' | 'acceptance') => {
    if (!design) {
      if (!await page.locator(`[data-task-row="${id}"]`).isVisible()) await rail('task')
      await page.click(`[data-task-row="${id}"]`)
    }
    await page.click(F056_SELECTORS.taskTab(tab))
  }
  if (await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')) !== (theme === 'dark')) {
    const dialog = await openDshSettings(page)
    await dialog.locator(F056_SELECTORS.themeSelect).selectOption(theme)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await page.waitForFunction(dark => document.body.hasAttribute('data-ds-dark-theme') === dark, theme === 'dark', { timeout: 6000 })
  if (surface === 'settings') {
    if (design) await titlebar.getByRole('button', { name: '个人设置' }).click()
    const dialog = design ? page.getByRole('dialog') : await openDshSettings(page)
    await dialog.getByText('任务与协作', { exact: true }).first().click()
    await wait('[data-settings-collab="ready"]')
    // 分类点击后下一帧才转移焦点。若提前缩窗，宿主会把焦点仍在导航当成返回分类。
    await wait('[data-settings-frame="detail"] h2:focus')
  } else if (surface.startsWith('project-')) {
    if (design) {
      await page.locator(`[data-task-project-link="${fx.projectA.project_id}"]`).click()
      const selectedProject = page.locator(`[data-project-pick="${fx.projectA.project_id}"][aria-current="true"]`)
      await selectedProject.waitFor()
      await selectedProject.focus()
    } else {
      await openProjects(page)
      await pickProject(page, fx.projectA.project_id, fx.projectA.title)
    }
    if (surface === 'project-overview') {
      const row = F056_SELECTORS.projectOverviewAcceptRow(fx.taskA.taskId)
      await page.locator('[data-project-request]').nth(1).waitFor()
      assert.deepEqual((await page.locator('[data-project-request] strong').allTextContents()).sort(),
        ['运行支付模块集成测试', '读取支付网关日志'].sort())
      assert.equal(await page.locator('[data-project-group="活跃任务"]').getByText('统一运费计算精度').count(), 0)
      await wait(`[data-project-overview] ${row}[data-accept-stage="fix"]`)
      const deliveries = page.locator('[data-project-output]:enabled')
      await deliveries.nth(1).waitFor()
      assert.deepEqual((await deliveries.allTextContents()).sort(), ['payments.tsv2', 'test-report.mdv2'])
      assert.match(await page.locator(row).innerText(), /已独立验证 1\/2 · 未关闭发现 1/u)
      assert.equal(await page.locator(F056_SELECTORS.projectOverviewAcceptRow(fx.taskB.taskId)).count(), 0)
    } else {
      await page.click(`[data-project-tab="${surface.slice(8)}"]`)
      if (surface === 'project-files') {
        await page.locator('[data-tree] [data-tree-path="payments.ts"]').click()
        await wait('[data-file-preview="ready"] [data-file-preview-body]')
        assert.equal(await page.locator('[data-file-preview-path]').innerText(), 'payments.ts')
        assert.match(await page.locator('[data-file-preview-body]').innerText(), /findByOrder/u)
        await wait('[data-tree-path="test-report.md"] [data-tree-mark="U"]')
      } else {
        await wait('[data-project-settings] [data-project-copy-path]')
        await wait('[data-project-version-control]')
        assert.equal(await page.locator('[data-project-management]').count(), 0)
      }
    }
  } else if (surface.startsWith('threads')) {
    const row = `[data-thread-row="${fx.soloRoomA}"]`
    if (!design || surface === 'threads') await rail('session')
    await wait(row)
    if (surface === 'threads') {
      await wait('[data-new-entry="solo"] [data-new-entry-options="ready"]')
      await page.locator('[data-new-entry-goal]').focus()
    } else {
      if (!design) await page.click(row)
      await page.click(`[data-room-tabs] [data-tab="${surface.slice(8)}"]`)
      await wait(surface === 'threads-room' ? '[data-orkest-composer-input]' : '[data-room-overview] [data-overview-member]')
    }
  } else if (surface === 'runtime') {
    if (design) await titlebar.locator('.local-state').click()
    else await rail('runtime')
    await wait('[data-f055-runtime] [data-runtime-overview]')
    await wait('[data-rt-pending-banner]')
    await wait('[data-runtime-account-overview="codex"] .quota-value')
    await page.locator('[data-runtime-recheck="all"]:enabled').waitFor()
    assert.equal(await page.locator('[data-machine-hostname]').innerText(), 'orkest-demo')
    assert.match(await page.locator('[data-runtime-meta]').innerText(), /在线 4 · 离线 3 · 待核验 1/u)
    assert.equal(await page.locator('[data-rt-online-group] [data-runtime-family-card]').count(), 4)
    assert.equal(await page.locator('[data-rt-offline-group]').getAttribute('data-expanded'), 'false')
    assert.equal(await page.locator('[data-rt-tab="cursor-cli"]').count(), 0)
    assert.equal(await page.locator('[data-runtime-overview] [data-runtime-combo-row]').count(), 0)
    assert.match(await page.locator('[data-runtime-account-overview="codex"] .quota-value').first().innerText(), /5H 已用 28%/u)
    assert.match(await page.locator('[data-runtime-account-overview="codex-gpt-5x"]').innerText(), /未登录/u)
    const agy = page.locator('[data-runtime-family-card="agy"]')
    assert.equal(await agy.locator('[data-runtime-account-overview]').count(), 2)
    assert.match(await agy.locator('[data-runtime-account-overview="agy-work"]').innerText(), /状态未知/u)
    await agy.getByRole('button', { name: '重查', exact: true }).waitFor()
    const pending = page.locator('[data-rt-pending-banner]')
    const pendingGroup = page.locator('[data-rt-pending-group]')
    assert.equal(await pendingGroup.isVisible(), false)
    await pending.getByRole('button', { name: '查看待核验' }).click()
    await pendingGroup.locator('[data-runtime-family-card="cursor-cli"]').waitFor()
    await pending.getByRole('button', { name: '收起', exact: true }).click()
    await pendingGroup.waitFor({ state: 'hidden' })
  } else if (surface === 'search') {
    if (design) await titlebar.getByRole('button', { name: '搜索' }).click()
    else await page.click('[data-rail-search]')
    await page.fill('[data-command-search-input]', '优化会话')
    await wait(`[data-command-search-hit="task:${fx.taskB.taskId}"]`)
    assert.equal(await page.locator('[data-command-search-hit]').count(), 1, '原稿按任务标题命中一项')
  } else if (surface === 'inbox') {
    await openInbox()
    assert.deepEqual(await page.locator('[data-ntf-inbox] .notice-feed h3').allTextContents(), ['今天'], '通知与浏览器应使用同一采集日')
  } else if (surface === 'task-new') {
    if (design) await page.click('[data-task-new]')
    await wait('[data-new-entry="task"] [data-new-entry-options="ready"]')
    await page.locator('[data-new-entry-goal]').focus()
  } else if (surface === 'task-room') {
    if (!design && !await page.locator('[data-orkest-composer-input]').isVisible()) await task(fx.taskA.taskId, 'room')
    // 与 React 设计入口核对相同的发送、回复、审批和图标就绪状态。
    await waitRoom(page)
    await wait('[data-approval-batch="2"] [data-approval-bar-open]')
    const summaries = page.locator('[data-approval-disclosure]:not([open]) > summary')
    await summaries.nth(1).waitFor()
    assert.deepEqual(await summaries.allTextContents(), ['运行支付模块集成测试', '读取支付网关日志'])
    if (mode !== 'drawer' && await page.locator(F056_SELECTORS.layoutCurrent).getAttribute('data-layout-current') !== mode) {
      if (mode !== 'standard' && mode !== 'focus' && mode !== 'inspect') throw new Error(spec.id)
      await page.click(F056_SELECTORS.layoutMode(mode))
    }
    if (!await page.locator('[data-orkest-composer-input]').inputValue()) await page.fill('[data-orkest-composer-input]', '核对交付内容\n保留这份草稿')
    if (spec.id.includes('notify-send')) {
      await openInbox()
    }
  } else if (surface === 'task-overview') {
    await task(fx.taskA.taskId, 'overview')
    await page.locator('[data-overview-goal]').filter({ hasText: '同一订单重复提交时只扣款一次，并保留完整的支付流水。' }).waitFor()
    await wait('[data-overview-member]')
    await wait('[data-overview-decisions]')
    const requests = page.locator('[data-overview-request]')
    await requests.nth(1).waitFor()
    assert.deepEqual(await requests.locator('button').allTextContents(), ['审批', '审批'])
    await wait('[data-overview-output]')
    assert.equal(await page.locator('[data-overview-output]').count(), 2)
    await page.locator('[data-task-overview]').getByText(/1\s*\/\s*2/u).first().waitFor()
  } else if (surface === 'task-resources') {
    await task(fx.taskA.taskId, 'resources')
    await page.locator('[data-artifact-file="payments.ts"]').click()
    await wait('[data-artifact-file="test-report.md"]')
    await wait('[data-artifact-current="2"] [data-content-view="text"]')
    await wait('[data-revision-pair="r1->r2"] .asset-diff .added')
    assert.match(await page.locator('.asset-diff').innerText(), /findByOrder/u)
    await wait('[data-revision-toggle]')
    // 变更快照与版本预览独立加载；只有快照就绪后才会挂载这个折叠区。
    const changes = page.locator('[data-workspace-changes]')
    await changes.waitFor({ state: 'attached', timeout: 10_000 })
    assert.equal(await changes.isVisible(), false)
  } else if (surface === 'task-acceptance') {
    await task(fx.taskA.taskId, 'acceptance')
    await wait('[data-finding-send-brief]')
    await wait('[data-claim-status="verified"] [data-claim-symbol]')
    assert.equal(await page.locator('[data-claim]').count(), 2)
  } else throw new Error(`未登记页面 ${surface}`)

  await page.setViewportSize(viewport)
  if (surface === 'settings') await wait('[data-settings-collab="ready"] [data-settings-input="key-prefix"]')
  if (surface === 'task-room') {
    await page.locator('[data-room-timeline]').evaluate(async el => {
      await document.fonts.ready
      const scroll = el.parentElement!
      // 对照原稿的首屏，保留完整时间线与其后的功能滚动测试。
      scroll.scrollTop = 0
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      if (scroll.scrollTop !== 0) throw new Error('会话未定位到首屏')
    })
  }
  if (mode === 'drawer') {
    await page.locator('[data-list-drawer-open]').first().click()
    await wait('[data-task-drawer="true"]')
  }
  await page.mouse.move(0, 0)
  const region = page.locator(spec.captureRegion).first()
  await region.waitFor({ timeout: 10000 })
  await region.evaluate(async el => {
    await document.fonts.ready
    // 移出项目列表后，行操作按钮的悬停过渡可能仍在进行，外框尺寸无法反映它。
    // 快捷起手逐个入场，外框静止时按钮仍可能处于合成层。等有限动画实际结束，避免截图临时快进后又还原。
    const pending = document.getAnimations().filter(a => a instanceof CSSTransition
      || (a instanceof CSSAnimation && a.animationName === 'orkest-quick-start-in'))
    await Promise.allSettled(pending.map(a => a.finished))
    const frame = () => new Promise<string>(resolve => requestAnimationFrame(() => resolve(JSON.stringify(el.getBoundingClientRect()))))
    for (let i = 0; i < 10; i++) if (await frame() === await frame()) return
    throw new Error('工作面布局未稳定')
  })
  if (surface.startsWith('project-')) {
    // 页头会重复显示当前项目的 Git 状态。取景前只核对列表里的三个项目。
    const projects = page.locator('[data-project-list] [data-project-pick]')
    await Promise.all([fx.projectA.title, 'Orkest', 'Lumen 文档'].map(title =>
      projects.filter({ has: page.getByText(title, { exact: true }) })
        .locator('[data-project-git="ok"]').waitFor({ timeout: 10_000 })))
  }
  if (surface === 'threads-overview' || surface === 'threads-room') {
    // 点击会话行后，浏览器可能滚动左栏。概览和正文基准都取左栏首屏。
    const list = page.locator('[data-rail-pane="thread"] [data-rail-body]')
    const scrollTop = await list.evaluate(async el => {
      el.scrollTop = 0
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return el.scrollTop
    })
    assert.equal(scrollTop, 0, spec.id + ' 会话列表未定位到首屏')
  }
  // 字体栅格化、图标和布局一起稳定后再取样。不稳定时直接失败，不以基准挑选帧。
  // 搜索使用原生 dialog，::backdrop 属于顶层。原稿包含整个视口和遮罩，仍用弹窗自身检查稳定性与字体。
  const fullWindow = spec.captureRegion === 'body' || surface === 'search'
  const screenshotOptions = { animations: 'disabled', caret: 'hide' } as const
  const screenshot = async () => {
    const windowPng = await page.screenshot(screenshotOptions)
    const png = fullWindow ? windowPng : await region.screenshot(screenshotOptions)
    return { png, windowPng }
  }
  let shot = await screenshot()
  for (let i = 0; ; i++) {
    const next = await screenshot()
    if (shot.windowPng.equals(next.windowPng) && shot.png.equals(next.png)) break
    if (i === 4) throw new Error('视觉场景连续帧仍有变化 ' + spec.id)
    shot = next
  }
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')), theme === 'dark', spec.id + ' 取景期间宿主主题变化')
  const fontFamily = await region.evaluate(el => getComputedStyle(el).fontFamily)
  const nativeSelectLeaks = spec.surface === 'task-room'
    ? await page.locator('[data-orkest-workbench] select[data-project-scope], [data-orkest-workbench] select[data-orkest-native-leak]').count()
    : 0
  const hitChecks: HitCheckSample[] = []
  if (surface === 'task-room' && mode !== 'drawer') {
    hitChecks.push(await sampleCenterHit(page, '[data-send]', '发送按钮'))
  }
  return { id: spec.id, ...shot, fontFamily, nativeSelectLeaks, hitChecks }
}
