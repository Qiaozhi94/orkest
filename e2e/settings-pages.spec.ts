/**
 * F013 `[TEST]` T101 / T104（`US-001`、`US-005`、`AC-001`、`AC-002`、`AC-004`；design §2 / §6）—— dsh 设置弹窗里的 Orkest 页。
 *
 * 本段（T019 起）：「任务与协作」页排在 dsh 自带页之后出现；改默认审批档、编号前缀立即生效（不重启）；非法前缀写明规则、不写入。
 * 「执行器」页（T020）：共享层与本机运行时一组出现；改空闲回收立即生效（运行时视图随之更新）；数字字段非数字不写。
 * 真实执行器各组（Codex / Claude Code / OpenCode / zcode）与路径「哪一项生效」由 T105 真实 CLI 冒烟覆盖（e2e 不探测本机 CLI）。
 * 「代码仓」页（T021 / T104）：空态「去项目」；按项目分组只读列出、失效路径如实标；点行关闭设置并落到该项目的设置 tab。
 * 「通知」页（T022）：由通知插件自己注册、排在 Orkest 其它页之后；改类型开关与详细度即写入。
 * 常规页「Orkest」行（T023 / T104）：版本（提交）、Core 状态、数据目录（取实际生效的存储根，不从 profile 目录推）。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 ORKEST_E2E_PROFILE=f013-settings node --test e2e/settings-pages.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import type { Page } from 'playwright'

import { openDshSettings, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

// Core 服务行的配置放 profile 用户层：经 --patch 覆盖层写的行在 dsh 设置里写不进（被覆盖层固定，见下面的 overlay 用例）。
// 执行器共享层（连同本机运行时）以 bundle 层装入：经 --patch 插入的行同样写不进设置（T001 ①）。F041 起它们是 Core bundle 的行，不再单列。替身执行器照常经 --patch。
const env = useEnv({ coreConfigInUserLayer: true, bundles: ['@qiaozhi/orkest-notify'] })

/** 打开 dsh 设置弹窗并切到某个页（按导航里的文字）。 */
async function openSettings(page: Page, section: string): Promise<void> {
  const dialog = await openDshSettings(page)
  await dialog.getByText(section, { exact: true }).first().click()
}

/** 设了 `ORKEST_E2E_SHOTS`（目录）时留截图，供人工看观感；缺省不写。 */
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['ORKEST_E2E_SHOTS']
  if (dir !== undefined && dir !== '') await page.screenshot({ path: `${dir}/${name}.png` })
}

async function navTexts(page: Page): Promise<string[]> {
  return (await page.locator('[role="dialog"] nav, [role="dialog"] [role="tablist"]').first().innerText()).split('\n').map(s => s.trim()).filter(s => s !== '')
}

test('T101「任务与协作」页：排在 dsh 自带页之后；显示生效值；改默认档与前缀立即生效，非法前缀写明规则不写入', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openSettings(page, '任务与协作')
  const nav = await navTexts(page)
  const at = nav.indexOf('任务与协作')
  assert.ok(at > nav.indexOf('General') && at > 0, `排在 dsh 自带页之后：${nav.join(' | ')}`)
  await page.locator('[data-settings-collab="ready"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-settings-input="key-prefix"]').inputValue(), 'ATL')
  assert.equal(await page.locator('[data-settings-input="default-tier"]').inputValue(), 'auto')
  assert.equal(await page.locator('[data-settings-input="default-carrier"]').inputValue(), '')
  assert.ok(await page.locator('[data-settings-preset-note]').isVisible())

  // 默认审批档：选「严格」→ 已保存；coreFacts 与不带档新建的任务都是严格
  await page.locator('[data-settings-input="default-tier"]').selectOption('strict')
  await page.locator('[data-settings-field="default-tier"] [data-settings-status="saved"]').waitFor({ timeout: 10_000 })
  const facts = await callRemote<{ defaultApprovalTier: string; keyPrefix: string }>(page, 'orkestProjection/coreFacts', { _input: {} })
  assert.equal(facts.defaultApprovalTier, 'strict')
  const strictTask = await createTaskDirect(page, 'T101 默认档')
  assert.equal((strictTask.task as { approval_tier?: string }).approval_tier, 'strict', '不带档新建按默认档写')

  // 非法前缀：写明规则，不写入
  const prefix = page.locator('[data-settings-input="key-prefix"]')
  await prefix.fill('1x')
  await prefix.blur()
  await page.locator('[data-settings-field="key-prefix"] [data-settings-status="invalid"]').waitFor({ timeout: 5_000 })
  assert.match(await page.locator('[data-settings-field="key-prefix"] [data-settings-status]').innerText(), /字母开头/u)
  assert.equal((await callRemote<{ keyPrefix: string }>(page, 'orkestProjection/coreFacts', { _input: {} })).keyPrefix, 'ATL')

  // 合法前缀：已保存；之后新建的任务用新前缀，之前的不变
  await prefix.fill('WEB')
  await prefix.blur()
  await page.locator('[data-settings-field="key-prefix"] [data-settings-status="saved"]').waitFor({ timeout: 10_000 })
  const webTask = await createTaskDirect(page, 'T101 新前缀')
  assert.match((webTask.task as { key?: string }).key ?? '', /^WEB-1$/u)
  assert.match((strictTask.task as { key?: string }).key ?? '', /^ATL-\d+$/u, '改前缀前建的任务保持原编号')
  assert.deepEqual(await page.locator('[data-settings-collab] .pref-group h3').allTextContents(), ['新建任务', '协调者', '自动执行', '权限'])
  for (const label of ['修改限制', '修改']) {
    const control = page.getByRole('button', { name: label, exact: true })
    assert.equal(await control.isDisabled(), true)
    assert.match(await control.getAttribute('title') ?? '', /尚未接入/u)
  }
  await shot(page, 'settings-collab')
  assert.equal(await page.locator('[data-settings-input="show-key"]').count(), 0)
  await page.locator('[data-shortcut-modal="settings"] nav').getByText('General', { exact: true }).click()
  const display = page.locator('[data-settings-input="show-key"]')
  const row = page.locator(`[data-task-row="${webTask.task.task_id}"]`)
  await row.waitFor({ state: 'attached' })
  assert.equal(await display.isChecked(), false, '任务编号默认隐藏')
  assert.equal(await row.locator('[data-task-key]').count(), 0)
  await display.click()
  await page.locator('[data-settings-field="show-key"] [data-settings-status="saved"]').waitFor({ timeout: 10_000 })
  assert.equal(await display.isChecked(), true)
  await row.locator('[data-task-key]').waitFor()
  assert.equal(await row.locator('[data-task-key]').textContent(), 'WEB-1')
  await display.click()
  await row.locator('[data-task-key]').waitFor({ state: 'detached' })
  assert.equal(await display.isChecked(), false)
  await shot(page, 'settings-general')
  await page.close()
})

test('F056 中文分类、常规页高级设置和宿主动作保持可达', { skip: SKIP }, async () => {
  const page = await env.current.open({ locale: 'zh-CN' })
  const dialog = await openDshSettings(page)
  const nav = dialog.locator('nav')
  const general = nav.getByRole('button', { name: '常规', exact: true })
  await general.click()
  const advanced = dialog.locator('[data-settings-advanced]')
  const summary = advanced.locator('summary')
  for (const name of ['模型', 'Agent 预设']) {
    assert.equal(await nav.getByRole('button', { name, exact: true }).count(), 0)
    await summary.click()
    await advanced.getByRole('button', { name, exact: true }).click()
    await dialog.locator('[data-settings-frame]').getByRole('heading', { name, exact: true }).waitFor({ timeout: 5000 })
    await general.click()
  }
  await summary.click()
  // 在真正的宿主按钮处截住事件，避免调用桌面应用。
  const file = dialog.locator('[data-document-action] + div > button')
  await file.evaluate(el => el.addEventListener('click', event => {
    event.stopImmediatePropagation()
    el.setAttribute('data-invoked', 'true')
  }, { once: true }))
  await advanced.getByRole('button', { name: '打开配置文件' }).click()
  assert.equal(await file.getAttribute('data-invoked'), 'true')
  await nav.getByRole('button', { name: '插件', exact: true }).click()
  assert.equal(await nav.getByRole('button', { name: '工作台', exact: true }).isDisabled(), true)
  await page.close()
})

test('T101「执行器」页：共享层与本机运行时出现在「任务与协作」之后；改空闲回收立即生效，非数字不写', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openSettings(page, '执行器')
  const nav = await navTexts(page)
  assert.ok(nav.indexOf('执行器') > nav.indexOf('任务与协作'), nav.join(' | '))
  await page.locator('[data-settings-group="orkest-executor-shared"] h4').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-settings-group="orkest-runner-local"] h4').count(), 1, '本机运行时一组')
  const idle = page.locator('[data-settings-input="orkest-executor-shared.idleRecycleMinutes"]')
  await idle.fill('abc')
  await idle.blur()
  await page.locator('[data-settings-field="orkest-executor-shared.idleRecycleMinutes"] [data-settings-status="invalid"]').waitFor({ timeout: 5_000 })
  await idle.fill('7')
  await idle.blur()
  await page.locator('[data-settings-field="orkest-executor-shared.idleRecycleMinutes"] [data-settings-status="saved"]').waitFor({ timeout: 10_000 })
  const view = await callRemote<{ executors: { idleRecycleMinutes?: number }[] }>(page, 'orkestProjection/runtimeView', { _input: {} })
  assert.ok(view.executors.length > 0 && view.executors.every(e => e.idleRecycleMinutes === 7), `运行时视图随设置更新：${JSON.stringify(view.executors.map(e => e.idleRecycleMinutes))}`)
  await idle.fill('-1')
  await idle.blur()
  await page.locator('[data-settings-field="orkest-executor-shared.idleRecycleMinutes"] [data-settings-status="invalid"]').waitFor({ timeout: 10_000 })
  assert.equal(await idle.inputValue(), '7', 'schema 拒绝后重读并显示生效值')
  await shot(page, 'settings-executors')
  await page.close()
})

test('T104「代码仓」页：空态有「去项目」；建项目后按项目列出、失效路径如实标；点行关掉设置、落到该项目的设置 tab', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openSettings(page, '代码仓')
  const empty = page.locator('[data-settings-repos="empty"]')
  const ready = page.locator('[data-settings-repos="ready"]')
  await empty.or(ready).waitFor({ timeout: 10_000 })
  if (await empty.count() === 1) assert.ok(await page.locator('[data-settings-repos-go]').isVisible(), '空态带「去项目」')
  const main = join(env.current.dsh.root, 'workspace')
  const lib = join(env.current.dsh.root, 'lib-gone')
  await mkdir(lib, { recursive: true })
  const project = await callRemote<{ project_id: string }>(page, 'orkestProjects/createProject', { input: { title: 'T104 甲', path: main, idempotencyKey: `t104-${String(Date.now())}` } })
  await callRemote(page, 'orkestProjects/addRepo', { input: { projectId: project.project_id, path: lib } })
  await rm(lib, { recursive: true, force: true })
  const dialog = page.locator('[role="dialog"]').filter({ has: page.locator('[data-settings-frame]') })
  await dialog.locator(':scope > nav + div > button').click()
  await dialog.waitFor({ state: 'detached', timeout: 5_000 })
  await openSettings(page, '代码仓')
  const group = page.locator(`[data-settings-repo-project="${project.project_id}"]`)
  await group.waitFor({ timeout: 10_000 })
  assert.equal(await group.locator('[data-settings-repo]').count(), 2)
  assert.equal(await group.locator('[data-settings-repo-missing="true"]').count(), 1, '失效路径如实标')
  assert.match(await group.locator('[data-settings-repo-missing="true"]').innerText(), /路径不存在/u)
  await shot(page, 'settings-repos')
  await group.locator('[data-settings-repo-missing="false"]').click()
  await page.locator('[role="dialog"]').waitFor({ state: 'detached', timeout: 5_000 })
  await page.locator('[data-project-tab="settings"][aria-selected="true"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-project-pick="${project.project_id}"][aria-current="true"]`).count(), 1, '选中的是这个项目')
  await page.close()
})

test('T101「通知」页：通知插件自己注册、排在「代码仓」之后；关掉一类与改详细度即写入（生效值随之改变）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openSettings(page, '通知')
  const nav = await navTexts(page)
  assert.ok(nav.indexOf('通知') > nav.indexOf('代码仓'), nav.join(' | '))
  await page.locator('[data-settings-notify="ready"]').waitFor({ timeout: 10_000 })
  const problem = page.locator('[data-settings-input="notify.kinds.problem"]')
  assert.equal(await problem.isChecked(), true)
  await problem.uncheck()
  await page.locator('[data-settings-field="notify.kinds.problem"] [data-settings-status="saved"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-settings-input="notify.desktopDetail"]').selectOption('title')
  await page.locator('[data-settings-field="notify.desktopDetail"] [data-settings-status="saved"]').waitFor({ timeout: 10_000 })
  const view = await callRemote<{ namespaces: { ns: string; value?: { kinds?: Record<string, boolean>; desktopDetail?: string } }[] }>(page, 'settings/describe', {})
  const notify = view.namespaces.find(n => n.ns === 'orkest-notify')
  assert.deepEqual([notify?.value?.kinds?.['problem'], notify?.value?.desktopDetail], [false, 'title'])
  assert.equal(await problem.isChecked(), false, '页面显示生效值')
  await shot(page, 'settings-notify')
  await page.close()
})

test('T104 常规页「Orkest」行：版本（构建提交）、Core 就绪、数据目录是本实例实际的存储根', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openSettings(page, 'General')
  const row = page.locator('[data-settings-about]')
  await row.waitFor({ timeout: 10_000 })
  await page.locator('[data-settings-about][data-settings-about-core="ready"]').waitFor({ timeout: 15_000 })
  // 有 git 的检出是 8 位短提交；脱离 git 的副本（ci:local 的干净目录）构建时写 unknown。
  // readiness 和 coreFacts 是独立请求，前者就绪时版本与数据目录可能还没返回。
  const version = row.locator('[data-settings-about-version]')
  await version.filter({ hasText: /^Orkest /u }).waitFor({ timeout: 10_000 })
  assert.match(await version.innerText(), /^Orkest \S+（(?:[0-9a-f]{8}|unknown)）$/u)
  assert.equal(await row.locator('[data-settings-about-data]').innerText(), join(env.current.dsh.root, 'storages'))
  assert.equal(await row.locator('[data-settings-about-status]').innerText(), '就绪')
  await shot(page, 'settings-about')
  await page.close()
})

test('F056 设置与原始 v2.0 同尺寸，700px 分级导航，Esc 逐层返回', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.setViewportSize({ width: 1440, height: 900 })
  const dialog = await openDshSettings(page)
  const nav = dialog.locator('nav')
  const section = nav.getByText('任务与协作', { exact: true })
  await section.click()
  await dialog.locator('[data-settings-collab="ready"]').waitFor({ timeout: 10000 })
  const frame = dialog.locator('[data-settings-frame]')
  await frame.waitFor({ timeout: 5000 })
  // v2.0 原稿实测，861px 时下拉框受 42% 列宽限制，再窄一像素转为独占一行。
  for (const [width, expected, rail, selectWidth] of [
    [1440, 1024, 200, 222], [1024, 968, 200, 222], [861, 805, 200, 213.765625], [860, 826, 172, 590],
    [768, 734, 172, 498], [701, 667, 172, 431], [700, 700, 0, 638], [390, 390, 0, 328],
  ] as const) {
    await page.setViewportSize({ width, height: 900 })
    const box = await dialog.boundingBox()
    assert.ok(box)
    assert.equal(box.width, expected, String(width))
    if (width === 1440 || width === 390) {
      const title = await frame.locator('h2').boundingBox()
      assert.ok(title)
      assert.deepEqual([title.x - box.x, title.y - box.y, title.width, title.height],
        width === 1440 ? [229, 21, 722, 24] : [48, 14, 286, 24])
      const close = dialog.locator(':scope > nav + div > button')
      const glyph = frame.locator('[data-settings-close-glyph] svg')
      const buttonBox = await close.boundingBox()
      const graphic = await glyph.boundingBox()
      assert.ok(buttonBox && graphic)
      assert.deepEqual([graphic.width, graphic.height], [15, 15])
      assert.equal(graphic.x + graphic.width / 2, buttonBox.x + buttonBox.width / 2)
      assert.equal(graphic.y + graphic.height / 2, buttonBox.y + buttonBox.height / 2)
      assert.equal(await close.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button') === el
      }), true, '关闭图标不能遮挡宿主按钮')
      assert.match(await close.ariaSnapshot(), /button "[^"]+"/u)
      if (width === 390) assert.equal((await frame.locator('[data-settings-back] svg').boundingBox())?.width, 15)
      if (width === 1440) {
        const item = await section.locator('xpath=ancestor-or-self::button').boundingBox()
        assert.ok(item)
        assert.deepEqual([item.x - box.x, item.y - box.y, item.width, item.height], [13, 153, 175, 42])
      }
    }
    assert.equal(box?.height, rail ? 720 : 900, String(width))
    assert.equal((await nav.boundingBox())?.width ?? 0, rail, String(width))
    assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false)
    assert.equal((await page.locator('[data-settings-input="key-prefix"]').boundingBox())?.width, 116)
    for (const id of ['default-tier', 'default-carrier']) {
      const select = page.locator(`[data-settings-input="${id}"]`)
      assert.equal((await select.boundingBox())?.width, selectWidth, `${id} @ ${width}`)
    }
    if (width === 1440 || width === 390) await shot(page, 'settings-v2-' + width)
  }
  await page.keyboard.press('Escape')
  await section.waitFor({ timeout: 3000 })
  assert.equal(await frame.locator('[data-settings-close-glyph]').isVisible(), false)
  assert.equal(await nav.locator('button[aria-current]').evaluate(el => el === document.activeElement), true)
  await section.click()
  await dialog.locator('[data-settings-back]').click()
  await section.waitFor({ timeout: 3000 })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 3000 })
  await page.setViewportSize({ width: 1440, height: 900 })
  const reopened = await openDshSettings(page)
  await reopened.locator(':scope > nav + div > button').click()
  await reopened.waitFor({ state: 'hidden', timeout: 3000 })
  await page.close()
})
