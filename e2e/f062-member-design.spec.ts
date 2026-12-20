/** F062 UX-002：真实 Host 投影（无 WebSocket 样本注入）——同组合多轮检视复用同一「· 检视」成员、无 #2 刷屏，主理人只列常规成员。 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { FULL, LIMITED, sendVia, waitTerminal } from './support/evidence.ts'
import { openNewTask } from './support/notify.ts'
import { SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('F062 UX-002 · 同组合检视可单独选择，主理人只列常规成员', { skip: SKIP }, async t => {
  const page = await env.current.open()
  t.after(async () => { await page.close() })
  const capture = async (name: string) => {
    const dir = process.env.ORKEST_E2E_SHOTS
    if (dir) await page.screenshot({ path: join(dir, 'f062-' + name + '.png'), animations: 'disabled' })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  const { roomId } = await openNewTask(page, '核对重复扣款')
  const turn = async (body: string, comboRef: string, subject?: string) => {
    const input = subject ? { mode: 'verify', subjectDispatchId: subject } : { mode: 'implement' }
    const id = await sendVia(page, roomId, { body, comboRef, ...input })
    assert.equal((await waitTerminal(page, roomId, id)).state, 'settled')
    await page.locator(`[data-dispatch-row="${id}"] [data-answer="complete"]`).waitFor()
    return id
  }
  const original = await turn('按订单号去重', FULL)
  await turn('核对旧版实现', FULL, original)
  await turn('核对订单号是否唯一', FULL, original)
  await page.click('[data-context-settings]')
  await page.locator('[data-dispatch-panel]').waitFor()
  assert.equal(await page.locator('[data-room-lead]').count(), 0)
  await page.click('[data-dispatch-panel-close]')
  await turn('检查重试记录', LIMITED)
  const input = page.locator('[data-orkest-composer-input]')
  await input.fill('保留追问草稿')
  const mode = await page.locator('[data-mode-button]').getAttribute('data-mode-button')
  const picker = page.locator('[data-mention-picker]')
  await picker.click()
  const rows = page.locator('[data-mention-option^="p:"]')
  await rows.first().waitFor()
  const reviewer = rows.filter({ hasText: '· 检视' })
  assert.equal(await reviewer.count(), 1, JSON.stringify(await rows.allInnerTexts()))
  assert.equal(await rows.filter({ hasText: '#2' }).count(), 0, '真实 Host 下开发轨多轮检视不再派生 #2')
  const reviewKey = await reviewer.getAttribute('data-mention-option')
  assert.ok(reviewKey)
  assert.match(await reviewer.getAttribute('aria-label') ?? '', /检视成员/u)
  await capture('members')
  await reviewer.click()
  const chip = page.locator('[data-mention-chip]')
  assert.equal(await chip.getAttribute('data-mention-chip'), reviewKey)
  assert.match(await chip.innerText(), /· 检视/u)
  assert.equal(await page.locator('[data-mode-button]').getAttribute('data-mode-button'), mode)
  await chip.locator('button').click()
  const members = page.getByRole('button', { name: '选择成员', exact: true })
  assert.doesNotMatch(await members.innerText(), /检视|#2/u)
  await members.click()
  await page.getByRole('menuitem').filter({ hasText: '· 检视' }).click()
  assert.equal(await chip.getAttribute('data-mention-chip'), reviewKey)
  await page.click('[data-context-settings]')
  const lead = page.locator('[data-room-lead]')
  await lead.press('Enter')
  const options = page.locator('[data-lead-option]')
  await options.first().waitFor()
  assert.equal(await options.count(), 2)
  assert.doesNotMatch((await options.allInnerTexts()).join(' '), /检视|#2/u)
  await capture('lead')
  await page.keyboard.press('Escape')
  await options.first().waitFor({ state: 'hidden' })
  assert.ok(await lead.evaluate(el => el === document.activeElement))
  assert.equal(await chip.getAttribute('data-mention-chip'), reviewKey)
  assert.equal(await input.inputValue(), '保留追问草稿')
  await page.click('[data-dispatch-panel-close]')
  for (const width of [1366, 680, 390, 3840]) {
    await page.setViewportSize({ width, height: width === 3840 ? 2160 : 844 })
    await page.emulateMedia({ colorScheme: width <= 680 ? 'dark' : 'light' })
    await picker.click()
    await reviewer.waitFor()
    assert.ok(await reviewer.evaluate(el => {
      const r = el.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
    }), '检视成员应在视口内 ' + width)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (width === 390) await capture('narrow')
    await page.keyboard.press('Escape')
    await reviewer.waitFor({ state: 'hidden' })
  }
})
