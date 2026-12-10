/**
 * F013 `[TEST]` T101（`AC-001`、`UX-002`；design §6「写入」；文档检视 F013-DOC-007）—— 覆盖层改动过的行在设置里写不进时的提示。
 *
 * 缺省的 e2e 入口用 `--patch` 覆盖层给 `orkest-core-service` 行写配置（`workspace`），与日用入口把个人覆盖写进 `dogfood.patch.yml`
 * 是同一情形：dsh 判「被 home patch 或命令行覆盖层改动过」，拒绝写入。页面要写明「被启动命令的覆盖层固定」与怎么解除，
 * 并把字段复位到生效值（不留一个看似已改的值）。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 ORKEST_E2E_PROFILE=f013-overlay node --test e2e/settings-overlay.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openDshSettings, SKIP, useEnv } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'

const env = useEnv()

test('T101 覆盖层固定：改默认审批档被拒，字段旁写明「被启动命令的覆盖层固定」与解除办法，控件回到生效值，配置没变', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dialog = await openDshSettings(page)
  await dialog.getByText('任务与协作', { exact: true }).first().click()
  await page.locator('[data-settings-collab="ready"]').waitFor({ timeout: 10_000 })
  const tier = page.locator('[data-settings-input="default-tier"]')
  await tier.selectOption('auto')
  const status = page.locator('[data-settings-field="default-tier"] [data-settings-status="overlay"]')
  await status.waitFor({ timeout: 10_000 })
  assert.match(await status.innerText(), /被启动命令的覆盖层固定。去掉启动命令里对这一行的覆盖后可在这里改/u)
  await page.waitForFunction(() => (document.querySelector('[data-settings-input="default-tier"]') as HTMLSelectElement | null)?.value === 'standard', undefined, { timeout: 5_000 })
  const facts = await callRemote<{ defaultApprovalTier: string }>(page, 'orkestProjection/coreFacts', { _input: {} })
  assert.equal(facts.defaultApprovalTier, 'standard', '配置没变')
  await page.close()
})
