/**
 * F013 `[TEST]` T103（`US-004`、`AC-010`、`AC-013`；design §2 / §6「插件详情配置页」「去启用 / 去配置」、§7「Core 行被单独停用」）——
 * 插件面板里的 Orkest 插件。
 *
 * - 可选插件以 bundle 层装入（`startDsh({ bundles })`），插件面板按包列出；行详情里有 Orkest 登记的配置页：Core 服务行 = 「任务与协作」、
 *   执行器共享层行 = 该组字段，Core 三行顶部写「不要单独停用」；F041 起执行器共享层的两行在 Core 的包里（design §2.4）；
 * - 设置「执行器」页与运行时页的「去启用 / 去配置」直达插件面板里对应的包；
 * - 通知插件整包停用再启用：设置页随之消失又出现，通知记录仍在；
 * - 单独停用 Core 的界面行：竖栏即刻消失；显式调用恢复脚本（e2e 不走 orkest.sh）后重启，竖栏与设置入口回来，同项配置保留。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:notify && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 ORKEST_E2E_PROFILE=f013-plugins node --test e2e/settings-plugins.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Page } from 'playwright'

import { openDshSettings, SKIP, useEnv } from './support/orkest.ts'
import { fullCombo, ofDispatch, sendDirect, waitRecords } from './support/notify.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const NOTIFY = '@qiaozhi/orkest-notify'
const CORE = '@qiaozhi/orkest-core'

// Core 服务行配置放用户层（与日用入口一致：覆盖层只放存储根与锁），设置与行详情页才写得进。
const env = useEnv({ coreConfigInUserLayer: true, bundles: [NOTIFY] })

/** 经设置「执行器」页的按钮进插件面板（执行器共享层所在的包页：F041 起是 Core），再按面包屑回到插件列表。Orkest 竖栏不放 dsh 插件面板的图标。 */
async function openPluginList(page: Page): Promise<void> {
  const dialog = await openDshSettings(page)
  await dialog.getByText('执行器', { exact: true }).first().click()
  await page.locator('[data-settings-open-plugins]').click()
  await page.locator(`[data-plugin-detail="${CORE}"]`).waitFor({ timeout: 10_000 })
  await crumb(page)
  await page.locator('[data-plugin-package]').first().waitFor({ timeout: 10_000 })
}

/** 详情页顶部的面包屑（回上一级）。 */
async function crumb(page: Page): Promise<void> {
  await page.locator('button[aria-label^="Back to"], button[aria-label^="返回"]').first().click()
}

/** 在包页上打开某一行的详情配置页（行的「配置 <名字>」控件）。 */
async function openRow(page: Page, rowId: string): Promise<void> {
  const row = page.locator(`[data-plugin-row$="${rowId}"]`).first()
  await row.waitFor({ timeout: 10_000 })
  await row.locator('button[aria-label^="Configure"], button[aria-label^="配置"]').first().click()
}

/** 设了 `ORKEST_E2E_SHOTS`（目录）时留截图。 */
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['ORKEST_E2E_SHOTS']
  if (dir !== undefined && dir !== '') await page.screenshot({ path: `${dir}/${name}.png` })
}

const describeNs = async (page: Page): Promise<string[]> => (await callRemote<{ namespaces: { ns: string }[] }>(page, 'settings/describe', {})).namespaces.map(n => n.ns)

test('T103 插件面板按包列出 Orkest；Core 服务行详情 = 「任务与协作」并带「不要单独停用」，界面行详情只有提示', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openPluginList(page)
  await page.locator(`[data-plugin-package="${CORE}"]`).first().click()
  await page.locator(`[data-plugin-detail="${CORE}"]`).waitFor({ timeout: 10_000 })
  await openRow(page, 'orkest-core-service')
  const detail = page.locator('[data-row-config="orkest-core-service"][data-row-config-served="true"]')
  await detail.waitFor({ timeout: 10_000 })
  assert.match(await detail.locator('[data-row-config-core-hint]').innerText(), /不要单独停用这一行/u)
  await detail.locator('[data-settings-collab="ready"]').waitFor({ timeout: 10_000 })
  await shot(page, 'plugin-row-core-service')
  await crumb(page)
  await page.locator(`[data-plugin-detail="${CORE}"]`).waitFor({ timeout: 10_000 })
  await openRow(page, 'orkest-core-ui')
  const ui = page.locator('[data-row-config="orkest-core-ui"]')
  await ui.waitFor({ timeout: 10_000 })
  assert.ok(await ui.locator('[data-row-config-core-hint]').isVisible())
  assert.match(await ui.innerText(), /这一行没有可在这里改的配置/u)
  await page.close()
})

test('T103「去配置」直达：设置「执行器」页的按钮关掉设置、打开执行器共享层所在的包（F041 起是 Core）；行详情给该组字段；运行时页的替身执行器打开插件列表', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dialog = await openDshSettings(page)
  await dialog.getByText('执行器', { exact: true }).first().click()
  await page.locator('[data-settings-open-plugins]').click()
  await dialog.waitFor({ state: 'detached', timeout: 5_000 })
  await page.locator(`[data-plugin-detail="${CORE}"]`).waitFor({ timeout: 10_000 })
  await openRow(page, 'orkest-executor-shared')
  const detail = page.locator('[data-row-config="orkest-executor-shared"][data-row-config-served="true"]')
  await detail.waitFor({ timeout: 10_000 })
  await detail.locator('[data-settings-group="orkest-executor-shared"] [data-settings-input="orkest-executor-shared.idleRecycleMinutes"]').waitFor({ timeout: 10_000 })
  assert.equal(await detail.locator('[data-row-config-core-hint]').count(), 0, '执行器行不带 Core 提示')
  // 运行时页：替身执行器不在任何包里——「去配置」打开插件列表（F041 / F055 T010）
  await page.click('[data-rail-item="runtime"]')
  await page.locator('[data-rt-tab="e2e-full"]').click()
  const diagToggle = page.locator('[data-runtime-diagnostics] button[aria-expanded="false"]').first()
  if (await diagToggle.count() > 0) await diagToggle.click()
  await page.locator('[data-config-jump="e2e-full"]').click()
  await page.locator(`[data-plugin-package="${CORE}"]`).first().waitFor({ timeout: 10_000 })
  await page.close()
})

test('T103 通知插件整包停用再启用：设置「通知」页与命名空间随之消失又回来，通知记录仍在', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const combo = await fullCombo(page)
  const { room } = await createTaskDirect(page, 'T103 停用前的通知')
  const failed = await sendDirect(page, room.room_id, '[fail] 失败一次', { comboRef: combo })
  const [before] = await waitRecords(env.current.dsh.root, ofDispatch(failed.dispatchId))
  assert.ok(before !== undefined)
  await callRemote(page, 'pluginManager/setBundleEnabled', { name: NOTIFY, enabled: false })
  await page.waitForFunction(() => document.querySelector('[data-ntf-bell]') === null, undefined, { timeout: 15_000 })
  for (let i = 0; i < 50 && (await describeNs(page)).includes('orkest-notify'); i++) await page.waitForTimeout(200)
  assert.equal((await describeNs(page)).includes('orkest-notify'), false, '停用后命名空间不在服务（设置「通知」页不出现）')
  await callRemote(page, 'pluginManager/setBundleEnabled', { name: NOTIFY, enabled: true })
  await page.locator('[data-ntf-bell]').waitFor({ timeout: 30_000 })
  for (let i = 0; i < 50 && !(await describeNs(page)).includes('orkest-notify'); i++) await page.waitForTimeout(200)
  assert.ok((await describeNs(page)).includes('orkest-notify'), '再启用后回来')
  const [after] = await waitRecords(env.current.dsh.root, ofDispatch(failed.dispatchId))
  assert.equal(after?.id, before.id, '停用再启用后通知记录仍在')
  await page.close()
})

test('T103 / AC-013 单独停用 Core 的界面行：竖栏即刻消失；恢复脚本只撤销停用标记、保留同项配置，重启后竖栏与设置入口回来', { skip: SKIP }, async () => {
  const page = await env.current.open()
  // 同项配置：Core 服务行在用户层的默认档（与界面行一起单停，验恢复只删 disabled、不动 config）
  const ns = (await callRemote<{ namespaces: { ns: string; revision: number }[] }>(page, 'settings/describe', {})).namespaces.find(n => n.ns === 'orkest-core-service')
  await callRemote(page, 'settings/mutate', { ns: 'orkest-core-service', ops: [{ op: 'set', path: ['approval', 'defaultTier'], value: 'strict' }], expectedRevision: ns?.revision })
  await callRemote(page, 'pluginManager/setPluginEnabled', { id: 'include:orkest-core-ui', enabled: false })
  await page.waitForFunction(() => document.querySelector('[data-rail-settings]') === null, undefined, { timeout: 15_000 })
  const userLayer = (): string => readFileSync(join(env.current.dsh.profileDir, 'cordis.patch.yml'), 'utf8')
  assert.match(userLayer(), /- id: orkest-core-ui\n {2}disabled: true/u)
  await page.close()
  await env.current.dsh.restart(async () => {
    execFileSync(process.execPath, [join(REPO, 'tools/dogfood/profile-maintenance.mjs'), 'repair-core', env.current.dsh.profileDir], { stdio: 'pipe' })
  })
  assert.doesNotMatch(userLayer(), /- id: orkest-core-ui\n {2}disabled: true/u, '停用标记已撤销')
  assert.match(userLayer(), /defaultTier: strict/u, '同项配置保留')
  const back = await env.current.open()
  assert.equal(await back.locator('[data-rail-settings]').count(), 1, '竖栏与设置入口回来')
  assert.equal((await callRemote<{ defaultApprovalTier: string }>(back, 'orkestProjection/coreFacts', { _input: {} })).defaultApprovalTier, 'strict')
  await back.close()
})
