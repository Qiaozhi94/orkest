/** F054 T010 / AC-001, AC-002, AC-004：隔离浏览器中的 Codex 账号旅程。 */
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { RuntimeView } from '@qiaozhi/orkest-core-domain'
import type { Page } from 'playwright'

import { SKIP, send, useEnv } from './support/orkest.ts'
import { openTask } from './support/evidence.ts'
import { fakeCodexAccounts } from './support/fake-codex-accounts.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'
import { backToTasks, openRuntime, openTab, tabKeysOf } from './support/runtime.ts'

const fake = SKIP === undefined ? fakeCodexAccounts() : undefined
const env = useEnv({ executors: 'real', bundles: ['@qiaozhi/orkest-executor-codex'], ...(fake === undefined ? {} : { processEnv: fake.env }) })
after(() => { fake?.close() })

const PRIVATE_ID = 'codex-gpt-5x'
const PRIVATE_ROW = `[data-codex-account="${PRIVATE_ID}"]`
const DEFAULT_ROW = '[data-codex-account="codex"]'
const runtimeView = (page: Page) => callRemote<RuntimeView>(page, 'orkestProjection/runtimeView', { _input: {} })
const combos = (page: Page) => callRemote<readonly { executorId: string; comboRef: string }[]>(page, 'orkestProjection/combos', { input: { reuseLast: true } })

async function waitRuntimeIdle(page: Page): Promise<RuntimeView> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const view = await runtimeView(page)
    if (!view.probing) return view
    await page.waitForTimeout(100)
  }
  assert.fail('登录前运行时启动探测未结束')
}

async function waitCombos(page: Page, installed: boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const ids = (await combos(page)).map(c => c.executorId)
    if (ids.includes('codex') && ids.includes(PRIVATE_ID) === installed) return
    await page.waitForTimeout(100)
  }
  assert.fail(`${PRIVATE_ID} 的派工组合未更新，期望可用：${String(installed)}`)
}

async function openCodex(page: Page): Promise<void> {
  await openRuntime(page)
  await openTab(page, 'codex')
  await page.locator('[data-codex-accounts]').waitFor()
}

async function selectPrivate(page: Page): Promise<void> {
  await page.locator(PRIVATE_ROW).getByRole('button', { name: 'gpt-5x', exact: true }).click()
  await page.locator(`[data-adapter-page="${PRIVATE_ID}"]`).waitFor()
}

async function recheckPrivate(page: Page): Promise<void> {
  const button = `[data-runtime-recheck="${PRIVATE_ID}"]`
  await page.locator(button).click()
  await page.waitForFunction(selector => document.querySelector(selector)?.hasAttribute('disabled') === false, button)
}

test('F054：设备码登录仅刷新所选账号，移除后历史可读，同 ID 加回可恢复', { skip: SKIP, timeout: 120_000 }, async t => {
  assert.ok(fake?.env.CODEX_BIN, '浏览器验收必须通过替身 Codex CLI')
  const page = await env.current.open()
  t.after(() => page.close())
  assert.notEqual(env.current.dsh.profileDir, fake.defaultHome)
  const marker = join(env.current.dsh.profileDir, 'orkest', 'codex-accounts', 'gpt-5x', 'approved-for-test')
  t.after(() => rmSync(marker, { force: true }))

  await openCodex(page)
  assert.deepEqual((await tabKeysOf(page)).filter(key => key.startsWith('codex')), ['codex'])
  await page.locator(DEFAULT_ROW).getByText('已登录', { exact: true }).waitFor()
  await page.locator(PRIVATE_ROW).getByText('未登录', { exact: true }).waitFor()
  await waitCombos(page, false)
  await selectPrivate(page)
  const defaultBefore = (await waitRuntimeIdle(page)).executors.find(a => a.executorId === 'codex')?.observedAt
  assert.ok(defaultBefore !== undefined)

  await page.locator(`[data-login-start="${PRIVATE_ID}"]`).click()
  const dialog = page.locator(`[data-login-dialog="${PRIVATE_ID}"]`)
  const code = dialog.locator('[data-login-code]')
  await code.waitFor({ timeout: 15_000 })
  assert.match((await code.innerText()).trim(), /^[a-z0-9-]+$/iu)
  assert.match(await dialog.locator('[data-login-open-url]').getAttribute('href') ?? '', /^https:\/\//u)
  writeFileSync(marker, 'browser fixture approval')
  await dialog.locator('[data-login-result="ok"]').waitFor({ timeout: 15_000 })
  await dialog.locator(`[data-login-cancel="${PRIVATE_ID}"]`).click()
  await page.locator(PRIVATE_ROW).getByText('已登录', { exact: true }).waitFor()
  await waitCombos(page, true)
  const after = await runtimeView(page)
  assert.equal(after.executors.find(a => a.executorId === 'codex')?.observedAt, defaultBefore, '登录只触发额外账号重新检查')
  assert.equal(await page.locator(`${PRIVATE_ROW} button[aria-pressed="true"]`).innerText(), 'gpt-5x')

  // 派一轮并保存答复，让账号移除后的「历史可读」有可核对的内容。
  await backToTasks(page)
  const { task } = await createTaskDirect(page, 'F054 私有账号历史')
  await openTask(page, task.task_id)
  await page.locator('[data-tab="room"]').click()
  await send(page, '给这次派工留一份可重读的回答', [`c:${PRIVATE_ID}/`])
  const firstAnswer = page.locator('[data-dispatch-row]').last().locator('[data-answer="complete"]')
  await firstAnswer.waitFor({ timeout: 25_000 })
  const answerText = (await firstAnswer.innerText()).trim()
  assert.ok(answerText.length > 0)

  await openCodex(page)
  const row = page.locator(PRIVATE_ROW)
  await row.getByRole('button', { name: '移除', exact: true }).click()
  await row.getByRole('button', { name: '确认移除', exact: true }).click()
  await row.waitFor({ state: 'detached' })
  await waitCombos(page, false)
  await backToTasks(page)
  await openTask(page, task.task_id)
  await page.locator('[data-tab="room"]').click()
  await firstAnswer.waitFor()
  assert.equal((await firstAnswer.innerText()).trim(), answerText)

  await openCodex(page)
  await page.getByRole('textbox', { name: 'Codex 账号 ID' }).fill('gpt-5x')
  await page.getByRole('button', { name: '添加账号' }).click()
  await row.getByText('已登录', { exact: true }).waitFor()
  await waitCombos(page, true)

  await selectPrivate(page)
  rmSync(marker)
  await recheckPrivate(page)
  await row.getByText('未登录', { exact: true }).waitFor()
  await waitCombos(page, false)
  writeFileSync(marker, 'browser fixture approval again')
  await recheckPrivate(page)
  await row.getByText('已登录', { exact: true }).waitFor()
  await waitCombos(page, true)
})
