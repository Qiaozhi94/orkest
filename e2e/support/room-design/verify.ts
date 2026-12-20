import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Browser, Page } from 'playwright'
import { diffPngBuffers, sha256Hex } from '../f056-visual-verifier.ts'
import { callRemote } from '../remote.ts'
import { openMemberProcess } from '../orkest.ts'
import { waitTerminal } from '../evidence.ts'

type Scene = { id: string; mode: string; theme: 'light' | 'dark'; viewport: { width: number; height: number } }
type Task = { taskId: string; roomId: string }

export async function waitRoom(page: Page) {
  await page.locator('[data-room-timeline] [data-dispatch-row]').nth(2).waitFor()
  await page.locator('[data-approval-bar] .approval-chip').nth(1).waitFor()
  await page.locator('[data-room-timeline] [data-answer="complete"]').nth(1).waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('.nameplate img')].every(img => (img as HTMLImageElement).naturalWidth > 0))
  await page.locator('[data-room-view="RoomCompose"]').waitFor()
  assert.equal(await page.locator('[data-focus-request-notice]').count(), 0)
  assert(await page.locator('.nameplate').evaluateAll(els => els.every(el => getComputedStyle(el).backgroundImage === 'none')))
  assert.deepEqual(await page.locator('[data-member-name]').allTextContents(), ['gpt-6.2-sol high', 'Opus 4.6 high · 检视', 'glm-5.2'])
}

async function capture(page: Page, scene: Scene) {
  const { mode, viewport, id } = scene
  if (mode === 'inspect' || mode === 'focus') {
    await page.click(`[data-layout-mode="${mode}"]`)
    await page.locator(`[data-layout-current="${mode}"]`).waitFor()
  }
  await page.fill('[data-orkest-composer-input]', '核对交付内容\n保留这份草稿')
  await page.setViewportSize(viewport)
  await page.locator('[data-room-timeline]').evaluate(async el => {
    await document.fonts.ready
    const scroller = el.parentElement!
    scroller.scrollTop = 0
  })
  if (mode === 'drawer') {
    await page.click('[data-list-drawer-open]')
    await page.waitForSelector('[data-task-drawer="true"]')
  }
  if (id.includes('notify-send')) {
    await page.click('[data-ntf-bell]')
    await page.waitForSelector('[data-ntf-inbox]')
  }
  await page.mouse.move(0, 0)
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')), scene.theme === 'dark')
  await page.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished))
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  const shoot = () => page.screenshot({ animations: 'disabled', caret: 'hide' })
  let prev = await shoot()
  for (let i = 0; i < 8; i++) {
    const next = await shoot()
    if (next.equals(prev)) return next
    prev = next
  }
  throw new Error(id + ' 画面未稳定')
}

async function exercise(page: Page, task: Task) {
  const input = page.locator('[data-orkest-composer-input]')
  const recipient = page.getByRole('button', { name: '选择成员', exact: true })
  const before = await recipient.innerText()
  const filter = page.locator('[data-room-member-filter] button[aria-expanded]').last()
  await filter.click()
  await page.locator('[data-member-filter-option]').filter({ hasText: 'Opus 4.6' }).first().click()
  assert.deepEqual(await page.locator('[data-member-name]').allTextContents(), ['Opus 4.6 high · 检视'])
  assert.equal(await page.locator('.bubble[data-message]').count(), 1)
  const jump = page.locator('.delivery-line .jump')
  await jump.click()
  await page.locator('[data-link-highlight]:focus').waitFor()
  assert.equal(await page.locator(':focus').getAttribute('data-reply-execution'), await jump.getAttribute('data-view-reply'))
  assert.equal(await recipient.innerText(), before)
  assert.equal(await input.inputValue(), '核对交付内容\n保留这份草稿')
  await page.locator('[data-approval-bar-open]').click()
  await page.locator('[data-approval-unified-item]').nth(1).waitFor()
  await page.keyboard.press('Escape')
  await filter.click()
  await page.click('[data-member-filter-option="all"]')
  const rows = page.locator('[data-dispatch-row]')
  assert.equal(await rows.locator('.reply-head details').count(), 0)
  assert.equal(await rows.locator('.reply-timing > time + .message-process').count(), 3)
  const panel = await openMemberProcess(rows.first())
  await page.waitForSelector('[data-layout-current="inspect"]')
  assert.match(await panel.locator('.steps li').first().innerText(), /读取/u)
  await page.click('[data-layout-mode="standard"]')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForSelector('[data-list-drawer-open]')
  const drawer = await openMemberProcess(rows.nth(1))
  await page.waitForSelector('[data-side-drawer="true"] [data-context-given]')
  await drawer.locator('[data-process-locate]').click()
  await page.locator('[data-side-drawer]').waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1440, height: 900 })
  const text = '核对支付回调的超时处理'
  await input.fill(text)
  const sent = page.waitForRequest('**/api/orkestDispatch/send')
  await page.locator('[data-send-key="send"]:enabled').click()
  const inputWire = (await sent).postDataJSON().payload.args.input
  assert.equal(inputWire.mentions.length, 1)
  await page.locator('[data-dispatch-row]').nth(3).waitFor()
  const view = await callRemote<{ messages: { body: string; message_id: string }[]; dispatches: { dispatch_id: string; source_message_id?: string }[] }>(
    page, 'orkestProjection/roomView', { input: { roomId: task.roomId } })
  const message = view.messages.find(m => m.body === text)
  assert(message)
  const deliveries = view.dispatches.filter(d => d.source_message_id === message.message_id)
  assert.equal(deliveries.length, 1)
  assert.equal((await waitTerminal(page, task.roomId, deliveries[0]!.dispatch_id)).state, 'settled')
  await page.getByText('已收到这条演示指令。没有调用真实模型或修改项目。', { exact: true }).first().waitFor()
  await page.reload()
  await page.getByText(text, { exact: true }).first().waitFor()
  assert.equal(await page.locator('[data-dispatch-row]').count(), 4)
}

// 只在验收时打开独立原稿，避免设计与正式入口同时多出行内展开项。
async function processShape(page: Page) {
  return page.locator('.reply .reply-head').evaluateAll(headers => headers.map(header => ({
    children: [...header.children].map(el => [el.localName, el.className.trim()]),
    timing: [...header.querySelectorAll('.reply-timing > *')].map(el => [el.localName, el.className, el.matches('time') ? '' : el.textContent]),
    disclosures: header.querySelectorAll('details, summary, [aria-expanded]').length,
  })))
}

async function receiptShape(page: Page) {
  assert.equal(await page.locator('.conversation .quote').count(), 0)
  const lines = page.locator('.conversation .bubble + .delivery-line')
  assert.equal(await lines.count(), 3)
  return lines.evaluateAll(elements => elements.map(line =>
    [...line.children].map(el => [el.localName, el.className, el.matches('.jump') ? el.textContent : ''])))
}

async function htmlProcessShape(browser: Browser, archive: string) {
  const source = 'ui/v2.0/index.html'
  const frozen = execFileSync('git', ['show', archive + ':' + source], { maxBuffer: 16 * 1024 * 1024 })
  assert.equal(sha256Hex(await readFile(source)), sha256Hex(frozen), '会话原稿与交付清单冻结稿不符')
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  try {
    await page.route(/^https?:/u, route => route.abort())
    await page.goto(pathToFileURL(source).href + '?view=task&tab=room')
    await page.locator('.reply .message-process').nth(2).waitFor({ timeout: 6000 })
    const shape = await processShape(page)
    // 原稿还包含一条历史回复。所有回复都应遵循相同的时间与过程结构。
    for (const header of shape) assert.deepEqual(header, shape[0])
    return { header: shape[0], receipts: await receiptShape(page) }
  } finally { await page.close() }
}

// 原稿核对回执与回复头结构。整窗像素对照是两个入口之间的等价检查，AC-019 仍由 workbench-layout 单独执行。
export async function verifyRoom(browser: Browser, url: string, designUrl: string, task: Task, out: string) {
  const manifest = JSON.parse(await readFile('e2e/support/f056-visual-manifest.json', 'utf8'))
  const scenes = (manifest.scenarios as (Scene & { surface: string })[]).filter(s => s.surface === 'task-room')
  assert.equal(scenes.length, 7)
  await mkdir(out, { recursive: true })
  assert.equal(browser.version(), manifest.environment.browser)
  const expected = await htmlProcessShape(browser, manifest.designSourceCommit)
  const results = []
  const clock = new Date()
  for (const scene of scenes) {
    const errors: string[] = []
    const open = async (design: boolean) => {
      const page = await browser.newPage({ colorScheme: scene.theme, locale: manifest.environment.locale, timezoneId: manifest.environment.timezone, deviceScaleFactor: manifest.environment.dpr, viewport: { width: 1440, height: 900 } })
      page.setDefaultTimeout(16_000)
      page.on('pageerror', e => errors.push(e.message))
      await page.clock.setFixedTime(clock)
      await page.goto(design ? designUrl : url)
      if (!design) {
        await page.click('[data-rail-item="task"]')
        await page.click(`[data-task-row="${task.taskId}"]`)
        await page.click('[data-tab="room"]')
      }
      await waitRoom(page)
      const headers = await processShape(page)
      assert.equal(headers.length, 3)
      assert.deepEqual(await receiptShape(page), expected.receipts)
      for (const header of headers) assert.deepEqual(header, expected.header, scene.id + ' 回复头结构不符合 HTML')
      return page
    }
    const pair = await Promise.all([open(false), open(true)])
    try {
      const [normal, design] = await Promise.all([capture(pair[0], scene), capture(pair[1], scene)])
      await writeFile(join(out, scene.id + '.host.png'), normal)
      await writeFile(join(out, scene.id + '.design.png'), design)
      const diff = diffPngBuffers(normal, design)
      results.push({ id: scene.id, host: sha256Hex(normal), design: sha256Hex(design), diffPixels: diff.diffPixels, dimensionMismatch: diff.dimensionMismatch })
      console.log(scene.id, '两个入口差异像素', diff.diffPixels)
      assert.deepEqual(errors, [])
    } finally { await Promise.all(pair.map(page => page.close())) }
  }
  await writeFile(join(out, 'report.json'), JSON.stringify(results, null, 2) + '\n')
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(15_000)
  try {
    await page.goto(designUrl)
    await waitRoom(page)
    await page.fill('[data-orkest-composer-input]', '核对交付内容\n保留这份草稿')
    await exercise(page, task)
    console.log('阅读筛选、收件人、审批列表、过程栏、单人派工、刷新回读通过')
  } finally { await page.close() }
  assert(results.every(r => !r.dimensionMismatch && r.diffPixels === 0), '两种入口渲染不一致，检查 ' + out)
}
