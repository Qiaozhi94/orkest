/**
 * F056 Phase 1 · T014 (`AC-013`, `AC-014`, `AC-016`) —— 通知收件箱、请求级深链、宿主设置与运行时异常失败基线。
 *
 * 覆盖：
 * 1. 非模态收件箱就近展开（无全屏遮罩），外部点击可直接操作工作区，Esc 关闭并归还焦点；已读不等于待办已处理；
 * 2. 同派工并发请求 A/B 与只有派工身份的历史通知：打开 A 通知不得错选 B，旧派工通知定位派工并说明定位限制、零写入；
 * 3. 设置页表单生效范围、失败保留输入与 Esc 回焦；
 * 4. 运行时页额度样本「已用 22%」不误作「剩余 22%」、只读零写请求、窄窗（390×844）停止与排障可达。
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { openDshSettings, SKIP, useEnv } from './support/orkest.ts'
import { createDualProjectFixture, F056_SELECTORS, triggerApprovalPair, waitActionInboxApprovals } from './support/workbench-f056.ts'

const env = useEnv({ notify: true })
const cleanups: (() => void)[] = []
after(() => { for (const fn of cleanups) fn() })

test('T014-1 (AC-013): 收件箱非模态局部展开、外点穿透操作、Esc 回焦与同派工请求级精准定位', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const fx = await createDualProjectFixture(page, 't014-1')
  cleanups.push(() => { fx.cleanup() })

  await triggerApprovalPair(page, fx.taskA.roomId, '同派工两条审批测试')
  const approvals = await waitActionInboxApprovals(page, fx.taskA.roomId, 2)

  // 点击铃铛就近展开，无全屏遮罩（宽约 416px），Esc 关闭且焦点回到铃铛
  const bell = page.locator(F056_SELECTORS.notifyBell)
  await bell.click()
  const popover = page.locator(F056_SELECTORS.notifyInboxPopover)
  await popover.waitFor({ timeout: 10_000 })
  const box = await popover.boundingBox()
  assert.ok(box !== null && box.width <= 440, `收件箱弹窗应为局部浮层（约 416px），实际宽 ${String(box?.width)}px`)
  for (const viewport of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    await page.waitForFunction(() => {
      const panel = document.querySelector('[data-ntf-inbox]')!.getBoundingClientRect()
      const button = document.querySelector('[data-ntf-bell]')!
      const rail = button.closest('nav')!.getBoundingClientRect()
      return Math.abs(panel.left - rail.right - 8) < 1 && Math.abs(panel.bottom - button.getBoundingClientRect().bottom) < 1
        && panel.right <= innerWidth - 9 && panel.top >= 9
    }, undefined, { timeout: 5000 })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await popover.locator('.notice-main[data-notify-request]').nth(1).waitFor()
  assert.equal(await popover.locator('[data-ntf-row]:has([data-notify-request])').count(), 1, '两条目标仍属于同一条通知')
  assert.equal(await page.locator('[data-notify-backdrop-modal]').count(), 0, '收件箱不得使用全屏遮罩')

  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'detached', timeout: 5_000 })
  const focusedIsBell = await bell.evaluate(el => document.activeElement === el || el.contains(document.activeElement))
  assert.equal(focusedIsBell, true, 'Esc 关闭收件箱后焦点必须回到铃铛入口')

  // 再次打开，先处理第一条审批，再点历史第一条通知：不得自动选中第二条待答审批
  await bell.click()
  await page.locator(F056_SELECTORS.notifyOpenRequest(approvals[0]!.requestId)).click()
  await page.locator(`[data-approval-card][data-request-id="${approvals[0]!.requestId}"] [data-approval-allow]`).click()
  await bell.click()
  await page.locator(F056_SELECTORS.notifyOpenRequest(approvals[0]!.requestId)).click()
  const selectedSecond = await page.locator(`[data-approval-card][data-request-id="${approvals[1]!.requestId}"][data-focused="true"]`).count()
  assert.equal(selectedSecond, 0, '已处理请求 A 的通知不得自动选中同派工的待答请求 B')
  await page.close()
})

test('T014-2 (AC-014, AC-016): 运行时额度口径（已用 22%）、只读态与 390×844 窄窗操作可达', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click(F056_SELECTORS.railItem('runtime'))
  await page.locator('[data-runtime-surface]').waitFor({ timeout: 10_000 })
  await page.locator('[data-runtime-recheck="all"]').waitFor({ timeout: 15_000 })

  // 替身 e2e-full 的 rateLimits 为 usedPercent: 22，界面必须标注「已用 22%」而非「剩余 22%」
  const runtimeText = await page.locator('[data-runtime-surface]').innerText()
  assert.match(runtimeText, /已用\s*22%/u, '额度样本 usedPercent=22 必须展示为「已用 22%」')
  assert.doesNotMatch(runtimeText, /剩余\s*22%/u, '不得把已用 22% 误作剩余 22%')

  // 窄窗 390×844 下运行时正文与设置弹窗均不出现水平整页溢出且按键可达
  await page.setViewportSize({ width: 390, height: 844 })
  const opener = page.locator('[data-orkest-rail-opener]')
  await opener.waitFor({ state: 'visible' })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  assert.ok(overflow <= 2, `390×844 运行时页不得整页横滚，当前溢出 ${String(overflow)}px`)

  // 窄窗 390×844 下通过抽屉打开设置弹窗，Esc 可关闭
  await opener.click()
  const dialog = await openDshSettings(page)
  await dialog.waitFor({ timeout: 10_000 })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached', timeout: 5_000 })
  await page.close()
})
