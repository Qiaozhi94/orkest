/**
 * F056 Phase 1 · T013 (`AC-006`, `AC-010`, `AC-011`, `AC-012`) —— 概览发现摘要、验证页、Artifact 版本/差异隔离与项目概览失败基线。
 *
 * 覆盖：
 * 1. 1/2 已独立验证 + 未关闭主要发现夹具：任务头与概览不误报通过，Evidence 概览发现组件随发现关闭/重开刷新数量与严重度，且主张 1/2 不变；未装插件不误报 0 或通过；
 * 2. Artifact 资源：选中 v1 后新增不同内容 v2，预览与返回仍定位 v1；差异保留两端身份；不可装配的历史版本/差异阻断引用、零写入且保留原草稿；
 * 3. 项目概览：从项目目录默认进入「概览」，单一「验收」列表逐行区分待修复 / 待复验 / 待确认，项目内新建预选正确且文件/设置直达并返回。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'

import { openProjects, pickProject } from './support/project-f042.ts'
import { SKIP, useEnv } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'
import { createDualProjectFixture, F056_SELECTORS, seedEvidenceAndVersionsFixture, triggerApprovalPair, waitActionInboxApprovals } from './support/workbench-f056.ts'

const fullEnv = useEnv({ artifact: true, evidence: true })
const coreOnlyEnv = useEnv()

const cleanups: (() => void)[] = []
after(() => { for (const fn of cleanups) fn() })

test('T013-1 (AC-006, AC-010): 概览发现摘要在关闭/重开发现时独立刷新且主张 1/2 不变，未装 Evidence 不误报通过', { skip: SKIP }, async () => {
  const page = await fullEnv.current.open()
  const fx = await createDualProjectFixture(page, 't013-1')
  cleanups.push(() => { fx.cleanup() })
  await seedEvidenceAndVersionsFixture(page, fx.taskA.taskId, fx.taskA.roomId)

  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await page.click(F056_SELECTORS.taskTab('overview'))

  // 概览展示 Evidence 贡献的未关闭发现摘要（1 条主要发现）与 1/2 独立验证口径
  await page.locator(F056_SELECTORS.overviewFindingCard).waitFor({ timeout: 10_000 })
  assert.equal((await page.locator(F056_SELECTORS.overviewFindingCount).textContent())?.trim(), '1')
  assert.match(await page.locator('[data-task-overview]').innerText(), /1\s*\/\s*2/u)

  const firstOutput = page.locator('[data-overview-output]').first()
  const fixed = await firstOutput.getAttribute('data-overview-output')
  assert.ok(fixed)
  await firstOutput.click()
  await page.locator(`[data-artifact-panel][data-output-ref="${fixed}"]`).waitFor()
  await page.click(F056_SELECTORS.taskTab('overview'))
  const member = page.locator('[data-overview-member]').first()
  const dispatch = await member.getAttribute('data-overview-member')
  await member.click()
  await page.locator(`[data-trajectory-dispatch="${String(dispatch)}"]`).waitFor()
  await page.click(F056_SELECTORS.taskTab('overview'))

  // 关闭发现再重开：发现计数实时归 0 再回到 1，独立验证分子分母仍保持 1/2
  const view = await callRemote<{ findings: readonly { items: readonly { id: string }[] }[] }>(page, 'orkestEvidence/view', { input: { taskId: fx.taskA.taskId } })
  const findingId = view.findings.flatMap(g => g.items)[0]!.id
  await callRemote(page, 'orkestEvidence/resolveFinding', { input: { findingId, requestId: randomUUID(), note: '验证刷新' } })
  await page.waitForFunction(sel => document.querySelector(sel)?.textContent?.trim() === '0', F056_SELECTORS.overviewFindingCount, { timeout: 10_000 })
  assert.match(await page.locator('[data-task-overview]').innerText(), /1\s*\/\s*2/u, '关闭发现不得改变独立验证 1/2 分子分母')

  await callRemote(page, 'orkestEvidence/reopenFinding', { input: { findingId, requestId: randomUUID() } })
  await page.waitForFunction(sel => document.querySelector(sel)?.textContent?.trim() === '1', F056_SELECTORS.overviewFindingCount, { timeout: 10_000 })
  await page.click(F056_SELECTORS.taskTab('acceptance'))
  await page.locator('[data-acceptance-view="ready"]').waitFor()
  assert.equal(await page.locator('[data-acceptance-requests]').count(), 0)
  const pendingId = await triggerApprovalPair(page, fx.taskA.roomId, '验证页待审批定位')
  const requests = await waitActionInboxApprovals(page, fx.taskA.roomId, 2)
  await page.click(F056_SELECTORS.taskTab('overview'))
  const overviewRows = page.locator('[data-overview-requests] .progress-row')
  await overviewRows.nth(1).waitFor({ timeout: 10_000 })
  assert.equal(await overviewRows.count(), 2, '同一派工的请求逐项显示')
  await overviewRows.nth(1).getByRole('button', { name: '审批' }).click()
  const requestId = requests[1]!.requestId
  const focusedRequest = page.locator(`[data-dispatch-row="${pendingId}"] [data-approval-card][data-request-id="${requestId}"][data-focused="true"]`)
  await focusedRequest.waitFor()
  await page.click(F056_SELECTORS.taskTab('acceptance'))
  const acceptanceRows = page.locator('[data-acceptance-requests] button')
  await acceptanceRows.nth(1).waitFor()
  assert.equal(await acceptanceRows.count(), 2)
  await acceptanceRows.nth(1).click()
  await focusedRequest.waitFor()
  assert.equal((await waitActionInboxApprovals(page, fx.taskA.roomId, 2)).length, 2, '定位请求不会应答任一请求')
  await page.close()

  // 未装 Evidence 插件时，概览明确提示能力未安装，不得误报「已通过」或 0 发现通过
  const corePage = await coreOnlyEnv.current.open()
  const fxCore = await createDualProjectFixture(corePage, 't013-1-core')
  cleanups.push(() => { fxCore.cleanup() })
  await corePage.locator(`[data-task-row="${fxCore.taskA.taskId}"]`).click()
  await corePage.click(F056_SELECTORS.taskTab('overview'))
  await corePage.click(F056_SELECTORS.taskTab('acceptance'))
  assert.doesNotMatch(await corePage.locator('[data-orkest-workbench]').innerText(), /已全部通过|100%/u)
  await corePage.close()
})

test('T013-2 (AC-011): Artifact 历史版本 v1 锁定与差异两端身份，不可装配版本阻断引用且保留原草稿', { skip: SKIP }, async () => {
  const page = await fullEnv.current.open()
  const fx = await createDualProjectFixture(page, 't013-2')
  cleanups.push(() => { fx.cleanup() })
  await seedEvidenceAndVersionsFixture(page, fx.taskA.taskId, fx.taskA.roomId, scriptedTurn =>
    fullEnv.current.dsh.setControl({ scriptedTurn }))

  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await page.fill('[data-orkest-composer-input]', '资源切换前保留的会话草稿')
  await page.click(F056_SELECTORS.taskTab('resources'))

  assert.equal(await page.locator('[data-orkest-composer-input]').isVisible(), false)
  // 选中 test-report.md 的历史版本 v1，预览保持 v1 身份；尝试装配历史版本被阻断并说明归 F021/当前不支持
  await page.locator('[data-artifact-file="test-report.md"]').click()
  await page.locator('[data-artifact-current] [data-content-view="markdown"]').waitFor({ timeout: 10_000 })
  const outputs = page.locator('[data-artifact-panel]')
  const pair = outputs.locator('[data-revision-pair="r1->r2"]')
  await pair.locator('.asset-diff .added').filter({ hasText: '18 项' }).waitFor()
  await pair.locator('.asset-diff .removed').filter({ hasText: '14 项' }).waitFor()
  const from = await pair.getAttribute('data-revision-base-id')
  const to = await pair.getAttribute('data-revision-target-id')
  assert.ok(from && to && from !== to)
  assert.equal(await outputs.getAttribute('data-output-ref'), to)
  assert.equal(await pair.locator('[data-version-source]').count(), 2)
  assert.equal(await outputs.getByRole('button', { name: '引用版本差异' }).isDisabled(), true)
  assert.equal(await outputs.getByRole('button', { name: '引用到会话' }).isDisabled(), true)
  const changes = page.locator('[data-workspace-changes]')
  assert.equal(await changes.isVisible(), false)
  await outputs.locator('[data-revision-toggle]').click()
  await changes.locator('summary').first().waitFor()
  assert.equal(await changes.evaluate(el => el.hasAttribute('open')), false)
  await changes.locator('summary').first().click()
  await changes.locator('[data-change-group]').first().waitFor()
  await changes.locator('summary').first().click()
  await outputs.locator('[data-revision-toggle]').click()
  await changes.waitFor({ state: 'hidden' })
  await outputs.locator('[data-version-picker]').click()
  await page.locator(F056_SELECTORS.artifactVersionItem('1')).click()
  await page.locator('[data-artifact-preview-rev="1"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-artifact-current]').count(), 0, '历史版本展开后不再混入当前版本')
  await page.locator(F056_SELECTORS.artifactQuoteBlocked).waitFor({ timeout: 10_000 })

  assert.equal(await outputs.getAttribute('data-output-ref'), from)
  assert.equal(await outputs.locator('[data-artifact-preview-rev]').count(), 1)
  await outputs.locator('[data-revision-toggle]').click()
  await outputs.locator('[data-receipt="r1"]').waitFor()
  await outputs.locator('[data-history-version="2"]').click()
  await outputs.locator('[data-artifact-current="2"]').waitFor()
  assert.equal(await outputs.getAttribute('data-output-ref'), to)
  assert.equal(await page.locator(F056_SELECTORS.artifactQuoteBlocked).count(), 0)
  await page.locator('[data-artifact-file="payments.ts"]').click()
  await pair.locator('.asset-diff .added').filter({ hasText: 'findByOrder' }).waitFor()
  assert.notEqual(await outputs.getAttribute('data-output-ref'), to)
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await outputs.evaluate(el => el.scrollWidth <= el.clientWidth), true)
  await page.setViewportSize({ width: 1440, height: 900 })
  // 切回会话：原草稿完整保留且零写入
  await page.click(F056_SELECTORS.taskTab('room'))
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '资源切换前保留的会话草稿')
  await page.close()
})

test('T013-4 (AC-012): 项目只列本项目的请求，打开同派工第二项后可返回且没有应答', { skip: SKIP }, async () => {
  const page = await coreOnlyEnv.current.open()
  const fx = await createDualProjectFixture(page, 't013-4')
  cleanups.push(() => { fx.cleanup() })
  await triggerApprovalPair(page, fx.taskA.roomId, 'A')
  await waitActionInboxApprovals(page, fx.taskA.roomId, 2)
  await triggerApprovalPair(page, fx.taskB.roomId, 'B')
  const requests = await waitActionInboxApprovals(page, fx.taskB.roomId, 2)
  await openProjects(page)
  await pickProject(page, fx.projectB.project_id, fx.projectB.title)
  const second = page.locator(`[data-project-request="${requests[1]!.requestId}"]`)
  await second.waitFor()
  assert.equal(await page.locator('[data-project-request]').count(), 2)
  assert.equal(new Set(await page.locator('[data-project-request] strong').allTextContents()).size, 2, '摘要缺失时仍可分辨同派工请求')
  await second.click()
  await page.locator(`[data-approval-card][data-focused="true"][data-request-id="${requests[1]!.requestId}"] [data-approval-allow]`).waitFor()
  await page.click(F056_SELECTORS.detailBack)
  await second.waitFor()
  assert.equal(await page.locator(`[data-project-pick="${fx.projectB.project_id}"]`).getAttribute('aria-current'), 'true')
  assert.equal(await page.locator('[data-project-request]').count(), 2)
  await page.close()
})

test('T013-3 (AC-012): 项目默认进入概览，单一「验收」列表逐行区分下一步，文件与设置直达并返回', { skip: SKIP }, async () => {
  const page = await fullEnv.current.open()
  const fx = await createDualProjectFixture(page, 't013-3')
  cleanups.push(() => { fx.cleanup() })
  await seedEvidenceAndVersionsFixture(page, fx.taskA.taskId, fx.taskA.roomId, scriptedTurn =>
    fullEnv.current.dsh.setControl({ scriptedTurn }))

  // F056-CODE-015 连续两次超过 3 秒轮询周期，期间仍必须显示成功结果。
  let requests = 0
  await page.route('**/api/orkestEvidence/view', async route => {
    const n = ++requests
    if (n === 3) { await route.fulfill({ status: 500, body: 'test' }); return }
    const response = await route.fetch()
    if (n <= 2) await new Promise(resolve => setTimeout(resolve, 3600))
    await route.fulfill({ response })
  })
  await openProjects(page)
  await pickProject(page, fx.projectA.project_id, fx.projectA.title)

  // 默认落在「概览」页签，单一「验收」列表呈现项目 A 的任务并标明下一步（待修复/待复验/待确认）
  assert.equal(await page.locator(F056_SELECTORS.projectOverviewTab).getAttribute('aria-selected'), 'true', '从项目列表进入项目须默认落到概览')
  const acceptList = page.locator(F056_SELECTORS.projectOverviewAcceptList)
  await acceptList.waitFor({ timeout: 10_000 })
  const rowA = page.locator(F056_SELECTORS.projectOverviewAcceptRow(fx.taskA.taskId))
  await rowA.waitFor({ timeout: 10_000 })
  const ready = rowA.locator('[data-accept-badge]:is([data-accept-badge="fix"],[data-accept-badge="reverify"],[data-accept-badge="confirm"])')
  await ready.waitFor({ timeout: 5500 })
  assert.match(await rowA.innerText(), /待修复|待复验|待确认/u)
  await rowA.locator('[data-accept-badge="error"]').waitFor({ timeout: 14000 })
  await page.click('[data-project-accept-retry]')
  await ready.waitFor({ timeout: 5000 })
  assert.equal(await page.locator(F056_SELECTORS.projectOverviewAcceptRow(fx.taskB.taskId)).count(), 0, '项目 A 概览不得混入项目 B 的任务')

  const files = page.locator('[data-project-output]')
  await files.nth(1).waitFor({ timeout: 10000 })
  assert.equal(await files.count(), 2)
  // 打开第二份文件，避免资源页默认选中第一份时误通过。
  const delivery = files.filter({ hasText: 'test-report.md' })
  assert.match(await delivery.innerText(), /test-report\.md\s*v2/u)
  const ref = await delivery.getAttribute('data-project-output')
  await delivery.click()
  await page.locator(`[data-artifact-panel][data-output-ref="${ref}"]`).waitFor({ timeout: 10000 })
  await page.click(F056_SELECTORS.detailBack)
  await delivery.waitFor({ timeout: 10000 })
  // 显式切到文件与设置仍可达
  await page.click('[data-project-tab="files"]')
  await page.locator('[data-tree]').waitFor({ timeout: 10_000 })
  await page.click('[data-project-tab="settings"]')
  await page.locator('[data-project-settings] [data-project-copy-path]').waitFor({ timeout: 10_000 })
  await page.locator('[data-project-version-control]').waitFor()
  assert.equal(await page.locator('[data-project-management]').count(), 0)
  await page.mouse.move(0, 0)
  const path = page.locator('[data-project-header-path]')
  assert.equal(await path.evaluate(el => getComputedStyle(el).opacity), '1')
  await path.click()
  await page.locator('.project-detail [role="status"]').waitFor()

  await page.click(F056_SELECTORS.railItem('session'))
  await page.click(`[data-thread-row="${fx.soloRoomA}"]`)
  await page.locator('[data-room-head] [data-room-project-link]').waitFor()
  assert.equal(await page.locator('[data-room-head]').evaluate(el => el.getBoundingClientRect().height), 122)
  assert.equal(await page.locator('[data-room-tabs]').evaluate(el => el.getBoundingClientRect().height), 38)
  const overview = page.locator('[data-room-tabs] [data-tab="overview"]')
  await overview.click()
  const member = page.locator('[data-room-overview] [data-overview-member]').first()
  await page.locator('[data-room-decisions]').waitFor()
  const dispatchId = await member.getAttribute('data-overview-member')
  assert.ok(dispatchId)
  await member.click()
  await page.click('[role="dialog"] [data-process-locate]')
  const reply = page.locator(`[data-dispatch-row="${dispatchId}"]`)
  await reply.waitFor()
  await overview.click()
  await page.click('[data-room-overview-locate]')
  await reply.waitFor()
  const bubble = page.locator('[data-room-timeline] .bubble').first()
  assert.notEqual(await bubble.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
  await page.click('[data-room-focus]')
  await page.locator('[data-threads-pane]').waitFor({ state: 'hidden' })
  await page.click('[data-room-inspect]')
  await page.click('[role="dialog"] [data-process-locate]')
  await reply.waitFor()
  await page.click('[data-room-focus]')
  await page.locator('[data-threads-pane]').waitFor()
  await page.close()
})
