/**
 * F011 T001 探针 / T025 —— 会话面 dsh 分类（真实 dsh 0.2.1、隔离 DSH_HOME、替身执行器）：
 * 竖栏「会话」进 Orkest 会话面；会话面不提供原生会话新建（BUG-20261025001），已有的原生会话在右侧嵌入带输入框的对话视图、能发消息、
 * 左栏保留；成员会话不进列表；刷新后分类与选中项恢复。用例里的原生会话经网关直调上游 `session/create` 建出。
 * 探针阶段把截图写到 spikes/threads-native-probe/。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Page } from 'playwright'

import { openSoloDraft, createNativeSession, lastDispatch, newTask, openNativeSession, send, SKIP, useEnv, openThreadMenu } from './support/orkest.ts'
import { callRemote, startSoloRoom } from './support/remote.ts'

const env = useEnv()
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'spikes', 'threads-native-probe', 'shots')

async function shot(page: Page, name: string): Promise<void> {
  if (process.env.F011_PROBE_SHOTS !== '1') return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

async function openDshCategory(page: Page): Promise<void> {
  if (process.env.F011_PROBE_SHOTS === '1') page.on('console', m => { if (m.type() === 'error') console.log('[page error]', m.text().slice(0, 400)) })
  await page.click('[data-rail-item="session"]')
  await shot(page, '00-after-session-click')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  await page.locator('[data-native-filter="ready"]').waitFor({ timeout: 15_000 })
}

test('BUG-20261025001：会话面没有原生会话新建入口——「＋ 新会话」旁没有 ▾，只开 Orkest 新会话页', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openDshCategory(page)
  assert.equal(await page.locator('[data-threads-new]').count(), 0, '已在空白草稿时隐藏重复入口')
  assert.equal(await page.locator('[data-threads-new-native]').count(), 0, '没有「更多新建」箭头')
  assert.equal(await page.getByRole('button', { name: '更多新建' }).count(), 0)
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card][data-new-entry-context="room"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.getByText('dsh 原生会话').count(), 0, '页面上没有「dsh 原生会话」新建项')
  await page.close()
})

test('T001 / FR-012：已有的原生会话在会话面打开，不切走会话面；右侧带输入框、能发消息，左栏保留', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openDshCategory(page)
  assert.equal(await page.locator('[data-rail-item="session"]').getAttribute('aria-current'), 'page')
  await shot(page, '01-dsh-category')
  const id = await createNativeSession(page, `探针首句 ${String(Date.now())}`)
  await openNativeSession(page, id)
  await shot(page, '01b-after-open')
  const pane = page.locator(`[data-native-pane="${id}"]`)
  assert.equal(await page.locator('[data-orkest-workbench]').isVisible(), true, '新建后仍在 Orkest 面板')
  assert.equal(await page.locator('[data-threads-pane]').isVisible(), true, '左栏保留')
  const composer = pane.locator('textarea, [contenteditable="true"]').first()
  await composer.waitFor({ timeout: 20_000 })
  await shot(page, '02-native-new')
  const text = `探针消息 ${String(Date.now())}`
  await composer.click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
  await pane.getByText(text).first().waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-threads-pane]').isVisible(), true, '发消息后左栏仍在')
  await shot(page, '03-native-sent')
  await page.close()
})

test('T002 / AC-002：成员会话不进 dsh 分类（按 Core 成员会话清单）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `成员过滤 ${String(Date.now())}`)
  await send(page, '回复一句就结束', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const { ids } = await callRemote<{ ids: string[] }>(page, 'orkestProjection/memberSessionIds', { _input: {} })
  assert.ok(ids.length > 0, 'Core 清单里有成员会话')
  await openDshCategory(page)
  const listed = await page.locator('[data-native-row]').evaluateAll(els => els.map(e => e.getAttribute('data-native-row')))
  for (const id of ids) assert.equal(listed.includes(id), false, `成员会话 ${id} 不在 dsh 分类`)
  await shot(page, '04-member-filtered')
  await page.close()
})

test('FR-001：刷新后启动仍落在任务面；从独立会话分组恢复上次选中项', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openDshCategory(page)
  const selected = await createNativeSession(page, `刷新恢复 ${String(Date.now())}`)
  await openNativeSession(page, selected)
  await page.reload()
  await page.locator('[data-orkest-workbench]').waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-rail-item="task"]').getAttribute('aria-current'), 'page', '启动落在任务面')
  await page.click('[data-rail-item="session"]')
  await page.locator(`[data-threads-surface][data-threads-category="solo"]`).waitFor({ timeout: 10_000 })
  await page.locator('[data-new-entry="solo"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-native-pane]').count(), 0, 'F056-CODE-019 一级导航打开新建页')
  await page.locator('[data-threads-tab="solo"]').click()
  await page.locator(`[data-native-pane="${selected}"]`).waitFor({ timeout: 20_000 })
  await page.close()
})

test('FR-012 / AC-012：dsh 会话重命名、归档后从默认列表消失，归档视图可见并恢复', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openDshCategory(page)
  // 带首句建出（空白会话只在选中时列出），再在会话面打开、改名
  const id = await createNativeSession(page, '归档测试')
  await openNativeSession(page, id)
  const name = `改名 ${String(Date.now())}`
  await page.click('[data-native-rename]')
  await page.fill('[data-native-rename-input]', name)
  await page.keyboard.press('Enter')
  await page.locator(`[data-native-row="${id}"]`, { hasText: name }).waitFor({ timeout: 15_000 })
  await openThreadMenu(page, id)
  await page.click(`[data-native-archive="${id}"]`)
  // dsh 会话还在作答（运行中）时上游拒绝直接归档：界面问「停止并归档」
  const stop = page.locator('[data-native-archive-stop]')
  if (await stop.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await stop.click()
  await page.locator(`[data-native-row="${id}"]`).waitFor({ state: 'detached', timeout: 15_000 })
  await page.locator('[data-threads-archived]').click()
  await page.locator('[data-threads-archive-header]').waitFor({ timeout: 10_000 })
  await page.locator(`[data-native-row="${id}"]`).waitFor({ timeout: 15_000 })
  // 归档视图里原生行与别的归档行同一个恢复按钮，文案按 spec FR-005 是「取消归档」（F038-CODE-022）；不再有行内「归档」。
  assert.equal(await page.locator(`[data-room-restore="${id}"]`).innerText(), '取消归档')
  assert.equal(await page.locator(`[data-native-archive="${id}"]`).count(), 0)
  await page.click(`[data-room-restore="${id}"]`)
  await page.locator('[data-threads-archive-back]').click()
  await page.locator(`[data-native-row="${id}"]`).waitFor({ timeout: 15_000 })
  await page.close()
})

test('F038-CODE-010 / AC-003：成员会话清单读不到 → 一个原生会话都不列、不打开，并写明为什么；Orkest 独立会话照常（#3 / #39）', { skip: SKIP }, async () => {
  const setup = await env.current.open()
  await openDshCategory(setup)
  const nativeId = await createNativeSession(setup, '清单读不到旅程')
  await setup.close()

  // 清单正常：该原生会话列得出来。
  const ok = await env.current.open()
  await ok.click('[data-rail-item="session"]')
  await ok.locator(`[data-native-row="${nativeId}"]`).waitFor({ timeout: 20_000 })
  assert.equal(await ok.locator('[data-threads-state^="filter-"]').count(), 0, '清单读到了：没有说明行')

  // 清单读取失败：不列、不打开，并给出说明（带 role=status）；Orkest 独立会话照常列出。
  const soloRoom = await startSoloRoom(ok, `清单失败时的独立会话 ${String(Date.now())}`)
  await ok.close()
  const broken = await env.current.open({ beforeGoto: async p => { await p.route('**/api/orkestProjection/memberSessionIds', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })) } })
  await broken.click('[data-rail-item="session"]')
  const note = broken.locator('[data-threads-state="filter-unknown"]')
  await note.waitFor({ timeout: 20_000 })
  assert.equal(await note.getAttribute('role'), 'status')
  assert.match(await note.innerText(), /读不到成员会话清单/u)
  assert.equal(await broken.locator('[data-native-row]').count(), 0, '一个原生会话都不列')
  assert.equal(await broken.locator('[data-native-pane]').count(), 0, '也不打开')
  await broken.locator(`[data-room-row="${soloRoom}"]`).waitFor({ timeout: 10_000 })
  await broken.close()
})

test('F038-CODE-003：选中原生会话后点「＋ 新会话」→ 主区换成新建页，不被已选中的原生会话占住', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openDshCategory(page)
  await openNativeSession(page, await createNativeSession(page, `新会话让位 ${String(Date.now())}`))
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card][data-new-entry-context="room"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-native-pane]').count(), 0, '原生会话视图让位给新建页')
  await page.close()
})
