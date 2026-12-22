/** F055-CODE-018：账号行和独立入口应共用私有账号的设备登录会话。 */
import assert from 'node:assert/strict'
import { rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { fakeCodexAccounts } from './support/fake-codex-accounts.ts'
import { SKIP, useEnv } from './support/orkest.ts'
import { openRuntime } from './support/runtime.ts'

const fake = SKIP === undefined ? fakeCodexAccounts() : undefined
const env = useEnv({ executors: 'real', bundles: ['@qiaozhi/orkest-executor-codex'], ...(fake === undefined ? {} : { processEnv: fake.env }) })
after(() => { fake?.close() })

test('F055-CODE-018：账号行显示设备码，关闭后可以重新发起并完成登录', { skip: SKIP, timeout: 90_000 }, async t => {
  assert.ok(fake?.env.CODEX_BIN)
  const page = await env.current.open()
  t.after(() => page.close())
  await openRuntime(page)
  await page.locator('[data-rt-tab="codex"]').click()
  const id = 'codex-gpt-5x'
  const home = join(env.current.dsh.profileDir, 'orkest', 'codex-accounts', 'gpt-5x')
  const approval = join(home, 'approved-for-test')
  const rejection = join(home, 'rejected-for-test')
  // 同一浏览器分片内的后续用例可能复用这个 profile。
  t.after(() => {
    rmSync(approval, { force: true })
    rmSync(rejection, { force: true })
  })
  const row = page.locator(`[data-rt-account-row="${id}"]`)
  const button = row.getByRole('button', { name: '登录', exact: true })
  const dialog = page.locator(`[data-login-dialog="${id}"]`)
  const close = dialog.locator('[data-login-cancel]')
  await button.click()
  await dialog.locator('[data-login-code]').waitFor({ timeout: 12_000 })
  await close.click()
  await dialog.waitFor({ state: 'detached' })
  const deadline = Date.now() + 5_000
  while (!fake.events().some(e => e.method === 'account/login/cancel') && Date.now() < deadline) await page.waitForTimeout(50)
  assert.equal(fake.events().filter(e => e.method === 'account/login/cancel').length, 1)
  await button.click()
  await dialog.locator('[data-login-code]').waitFor({ timeout: 12_000 })
  assert.match(await dialog.locator('[data-login-open-url]').getAttribute('href') ?? '', /^https:\/\//u)
  writeFileSync(rejection, 'denied')
  await dialog.locator('[data-login-result="failed"]').waitFor({ timeout: 15_000 })
  await close.click()
  unlinkSync(rejection)
  await button.click()
  await dialog.locator('[data-login-code]').waitFor({ timeout: 12_000 })
  assert.deepEqual(fake.events().filter(e => e.method === 'account/login/start').map(e => e.home), [home, home, home])
  writeFileSync(approval, 'approved')
  await dialog.locator('[data-login-result="ok"]').waitFor({ timeout: 15_000 })
  await close.click()
  await button.waitFor({ state: 'hidden' })
})
