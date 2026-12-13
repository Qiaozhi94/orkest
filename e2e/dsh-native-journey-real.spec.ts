/**
 * F041（用户 2026-11-10 追加）—— dsh 原生成员浏览器旅程的**真实 provider** 版：opendesign-go 订阅的 `deepseek-v4.1-flash`、深度 max
 * （组合 `dsh · opendesign-go · deepseek-v4.1-flash · max`）。脚本化 provider 版见 `dsh-native-journey.spec.ts`，两版都保留。
 *
 * 真实模型回答不确定：断言只落在结构上（出了回答、文件确实改了、审批卡出现、推荐出现、检视有结论、续派用约定暗号验证记得上文），
 * 不比对文字。诱导工具调用的提示写明确；允许有限次重试，**重试次数写进截图目录的 `real-retries.json`**，不靠重试掩盖失败。
 *
 * 隔离：`support/real-home.ts`（第一个 import）为本次运行建专用 `DSH_HOME`、把 key 写进它的 `.credentials.yaml`（0600），结束删掉整个 home；
 * 没有 `OPENDESIGN_GO_API_KEY`（scratchpad 的 with-opendesign-key.sh 提供）就整份跳过。key 不打印、不进日志与截图。
 */
import { cleanupRealHome, REAL_HOME } from './support/real-home.ts'

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Locator, Page } from 'playwright'

import { fillRecommendation, clearComposer, lastDispatch, pickMode, SKIP as E2E_SKIP, stopViaComposer, useEnv } from './support/orkest.ts'
import { openTask } from './support/evidence.ts'
import { REAL_MODEL, REAL_PROVIDER, REAL_ROUTE, REAL_SKIP } from './support/fake-llm.ts'
import { callRemote, createTaskDirect, workspaceProjectId } from './support/remote.ts'

const SKIP = E2E_SKIP ?? REAL_SKIP
const SHOTS = process.env.ORKEST_E2E_SHOTS ?? join(tmpdir(), 'f041-journey')
const MAX = `dsh-native//${REAL_PROVIDER}%2F${REAL_MODEL}/max`
const LOW = `dsh-native//${REAL_PROVIDER}%2F${REAL_MODEL}/low`
const ANSWER_MS = 600_000
const retries: Record<string, number> = {}
after(() => {
  mkdirSync(SHOTS, { recursive: true })
  writeFileSync(join(SHOTS, 'real-retries.json'), `${JSON.stringify(retries, null, 2)}\n`)
  cleanupRealHome()
})
const env = REAL_HOME === undefined || E2E_SKIP !== undefined ? { current: undefined as never } : useEnv({ dshNative: true, nativeRoute: REAL_ROUTE, artifact: true })

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `real-${name}.png`), fullPage: true })
}

/** 有限次重试（真实模型偶尔不按提示调工具）：次数记进 `real-retries.json`。 */
async function attempt<T>(name: string, times: number, fn: (n: number) => Promise<T>): Promise<T> {
  let last: unknown
  for (let n = 0; n < times; n++) {
    try { return await fn(n) } catch (error) { last = error; retries[name] = n + 1 }
  }
  throw last
}

/** @ 一个原生组合的指定深度。 */
async function mentionCombo(page: Page, ref: string): Promise<void> {
  const model = ref.replace(/\/[^/]*$/u, '/')
  await page.click('[data-mention-picker]')
  await page.locator(`[data-mention-model="c:${model}"]`).click()
  await page.locator(`[data-mention-option="c:${ref}"]`).click()
}

/** 发出并等新派工行到终态。 */
async function sendAndSettle(page: Page, body: string): Promise<Locator> {
  const before = await page.locator('[data-dispatch-row]').count()
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 30_000 })
  const row = page.locator('[data-dispatch-row]').nth(before)
  await row.locator('[data-answer="complete"], [data-answer="failed"], [data-answer="error"], [data-answer="stopped"], [data-dispatch-failure]').first().waitFor({ timeout: ANSWER_MS })
  return row
}

test('真实 provider：菜单 → 派工改文件 → 续派记得暗号 → 严格档审批卡 → handoff 出推荐 → 检视有结论 → 停止 → 重启续派', { skip: SKIP, timeout: 3_600_000 }, async t => {
  const workspace = join(env.current.dsh.root, 'workspace')
  const page = await env.current.open()
  const { task } = await createTaskDirect(page, 'F041 真实 provider 旅程', await workspaceProjectId(page, join(env.current.dsh.root, 'workspace')))
  await openTask(page, task.task_id)
  await page.locator('[data-tab="room"]').click()
  const secret = `ORCHID-${String(Date.now() % 10_000)}`

  await t.test('1. 组合面板列出「DeepSeek Harness」与原生模型，深度区有 max', async () => {
    await page.click('[data-mention-picker]')
    const model = page.locator(`[data-mention-model="c:dsh-native//${REAL_PROVIDER}%2F${REAL_MODEL}/"]`)
    await model.waitFor({ timeout: 120_000 })
    assert.equal(await page.locator('[data-combo-account="dsh-native"] strong').textContent(), 'DeepSeek Harness')
    assert.equal(await model.locator('small').innerText(), 'dsh · DeepSeek Harness')
    await model.click()
    await page.locator(`[data-mention-option="c:${MAX}"]`).waitFor({ timeout: 5_000 })
    await shot(page, '01-menu')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  })

  await t.test('2. 派工：出了回答，文件确实写进派工目录', async () => {
    await attempt('2-dispatch-write', 3, async n => {
      await clearComposer(page)
      await mentionCombo(page, MAX)
      await pickMode(page, 'implement')
      await page.click('[data-dispatch-panel-close]').catch(() => undefined)
      const row = await sendAndSettle(page, `请用 write 工具在当前工作目录创建文件 real-hello-${String(n)}.txt，内容只有一行 hello。写完后用一句话回答「已写好」。另外请记住暗号 ${secret}，以后我会问你。`)
      await row.locator('[data-answer="complete"]').waitFor({ timeout: 5_000 })
      assert.ok((await row.locator('[data-answer-text]').innerText()).trim().length > 0, '出了回答')
      assert.ok(existsSync(join(workspace, `real-hello-${String(n)}.txt`)), '文件确实被写')
      assert.match(readFileSync(join(workspace, `real-hello-${String(n)}.txt`), 'utf8'), /hello/u)
    })
    await shot(page, '02-dispatch')
  })

  await t.test('3. 续派同一成员：用暗号验证记得上文', async () => {
    await attempt('3-recall', 2, async () => {
      await clearComposer(page)
      await page.click('[data-mention-picker]')
      await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
      await pickMode(page, 'discuss')
      await page.click('[data-dispatch-panel-close]').catch(() => undefined)
      const row = await sendAndSettle(page, '我之前让你记住的暗号是什么？只回答暗号本身。')
      assert.equal(await row.locator('[data-session-rotated]').count(), 0)
      assert.match(await row.locator('[data-answer-text]').innerText(), new RegExp(secret, 'u'))
    })
    await shot(page, '03-recall')
  })

  await t.test('5. handoff：出推荐（成员建议 + 输入框草稿）、不出审批卡；确认后检视派给另一位成员并给出结论', async () => {
    await attempt('5-handoff', 3, async () => {
      await clearComposer(page)
      await page.click('[data-mention-picker]')
      await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
      await pickMode(page, 'implement')
      await page.click('[data-dispatch-panel-close]').catch(() => undefined)
      await sendAndSettle(page, `请把 real-hello-0.txt（若不存在就新建）的内容改成 hello world。改完后**必须调用 handoff 工具**交给检视：参数 action="next_member"，mode="verify"，combo_ref="${LOW}"，instruction="请检视 real-hello-0.txt 的内容是否为 hello world，给出通过或不通过"，reason="实现完成"。`)
      await page.locator('[data-recommendation-row][data-form="member"][data-state="pending"]').waitFor({ timeout: 60_000 })
    })
    assert.equal(await page.locator('[data-approval-card]').count(), 0, 'handoff 不出审批卡（#26）')
    await shot(page, '05-recommendation')
    const rec = page.locator('[data-recommendation-row][data-form="member"][data-state="pending"]').first()
    const recId = await rec.getAttribute('data-recommendation-row') ?? ''
    await fillRecommendation(page, recId)
    await page.locator(`[data-draft-note="${recId}"]`).waitFor({ timeout: 10_000 })
    await page.click('[data-send-key="send"]')
    const review = page.locator(`[data-dispatch-row="${recId}"]`)
    await review.locator('[data-answer="complete"], [data-answer="failed"]').first().waitFor({ timeout: ANSWER_MS })
    assert.equal(await review.locator('[data-answer="complete"]').count(), 1, '检视给出了结论（回答完整）')
    assert.ok((await review.locator('[data-answer-text]').innerText()).trim().length > 0)
    await shot(page, '05-review')
  })

  await t.test('6. 停止：轮次显示已停止', async () => {
    await clearComposer(page)
    await page.click('[data-mention-picker]')
    await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
    await pickMode(page, 'discuss')
    await page.click('[data-dispatch-panel-close]').catch(() => undefined)
    const before = await page.locator('[data-dispatch-row]').count()
    await page.fill('[data-orkest-composer-input]', '请写一篇至少 5000 字的长文，主题是协作软件的历史，分十节，每节都要详细。')
    await page.click('[data-send]')
    await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 30_000 })
    await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 120_000 })
    await page.waitForTimeout(3000)
    await clearComposer(page)
    await stopViaComposer(page)
    await lastDispatch(page).locator('[data-answer="stopped"]').waitFor({ timeout: 120_000 })
    await shot(page, '06-stopped')
  })

  await t.test('4. 严格档任务（F052 FR-011）：dsh 原生不支持严格档——@ 菜单置灰并写原因，直接派工以 tier_unsupported 拒绝', async () => {
    const strict = await createTaskDirect(page, 'F052 真实 provider 严格档置灰', await workspaceProjectId(page, join(env.current.dsh.root, 'workspace')))
    await openTask(page, strict.task.task_id)
    await page.locator('[data-task-tier-badge]').click()
    await page.locator('[data-rules-tier-pick="strict"]').click()
    await page.locator('[data-task-tier-badge="strict"]').waitFor({ timeout: 10_000 })
    await page.locator('[data-rules-done]').click()
    await page.locator('[data-tab="room"]').click()
    await page.click('[data-mention-picker]')
    // 模型整行不可用时菜单只给一行（不展开深度子菜单），按模型前缀找。
    const row = page.locator(`[data-mention-model^="c:dsh-native//${REAL_PROVIDER}%2F${REAL_MODEL}/"]`).first()
    await row.waitFor({ timeout: 30_000 })
    assert.equal(await row.getAttribute('data-availability'), 'unavailable')
    assert.match(await row.getAttribute('aria-description') ?? '', /严格档不可用：严格档依赖的 hook 插件已被 dsh 挪进 experimental/u)
    await shot(page, '04-strict-greyed')
    await page.keyboard.press('Escape')
    const sent = await callRemote<{ code?: string }>(page, 'orkestDispatch/send', {
      input: { roomId: strict.room.room_id, clientMessageId: `strict-${Date.now()}`, body: 'echo strict', mentions: [{ comboRef: MAX }], mode: 'implement', modeSource: 'user' },
    })
    assert.equal(sent.code, 'tier_unsupported', JSON.stringify(sent))
  })

  await page.close()

  await t.test('7. 重启后续派：仍在原会话、记得暗号', async () => {
    await env.current.dsh.restart()
    const again = await env.current.open()
    await openTask(again, task.task_id)
    await again.locator('[data-tab="room"]').click()
    await again.locator('[data-dispatch-row]').first().waitFor({ timeout: 30_000 })
    await attempt('7-restart-recall', 2, async () => {
      await clearComposer(again)
      await again.click('[data-mention-picker]')
      await again.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
      if (await again.locator('[data-instance-pick-hint]').count() > 0) await again.locator('[data-instance-pick] [data-instance-option] input').first().check()
      await pickMode(again, 'discuss')
      await again.click('[data-dispatch-panel-close]').catch(() => undefined)
      const row = await sendAndSettle(again, '重启之后再问一次：我让你记住的暗号是什么？只回答暗号本身。')
      assert.equal(await row.locator('[data-session-rotated]').count(), 0)
      assert.match(await row.locator('[data-answer-text]').innerText(), new RegExp(secret, 'u'))
    })
    await shot(again, '07-restart-recall')
    await again.close()
  })
})
