/**
 * 2026-10-12：新建会话的居中形态（照 dsh 原生 hero）——空 Room 与「＋」草稿里标题与输入框卡片整组居中、卡片不宽于 720px；
 * 发出第一条消息后落回底部。任务面与会话面一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { resumeTaskRoomDraft, openSoloDraft, lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

/** 输入框卡片相对它所在面板（main 区）的位置：中心偏离与宽度。 */
async function cardGeometry(page: Page, host: string, cardSel = '[data-composer-card]'): Promise<{ dx: number; dy: number; width: number; bottomGap: number }> {
  return page.evaluate(({ sel, cs }) => {
    const card = document.querySelector(cs)?.getBoundingClientRect()
    const area = document.querySelector(sel)?.getBoundingClientRect()
    if (card === undefined || area === undefined) throw new Error('卡片或面板不在')
    return {
      dx: Math.abs(card.left + card.width / 2 - (area.left + area.width / 2)),
      dy: Math.abs(card.top + card.height / 2 - (area.top + area.height / 2)),
      width: card.width,
      bottomGap: area.bottom - card.bottom,
    }
  }, { sel: host, cs: cardSel })
}

/** 居中新建页的几何：卡片中心、卡片顶边、标题块底边相对面板中线的偏移；水平偏离与卡片宽度。 */
async function heroGeometry(page: Page, host: string, cardSel: string): Promise<{ dx: number; width: number; cardCenterOffset: number; cardTopOffset: number; headlineBottomOffset: number }> {
  return page.evaluate(({ host, cardSel }) => {
    const area = document.querySelector(host)?.getBoundingClientRect()
    const card = document.querySelector(cardSel)?.getBoundingClientRect()
    const head = document.querySelector('[data-room-hero-headline]')?.getBoundingClientRect()
    if (area === undefined || card === undefined || head === undefined) throw new Error('面板 / 卡片 / 标题块不在')
    const mid = area.top + area.height / 2
    return { dx: Math.abs(card.left + card.width / 2 - (area.left + area.width / 2)), width: card.width, cardCenterOffset: card.top + card.height / 2 - mid, cardTopOffset: card.top - mid, headlineBottomOffset: head.bottom - mid }
  }, { host, cardSel })
}

async function assertComposerFrame(page: Page): Promise<void> {
  const input = page.locator('[data-composer-card=""] > [data-orkest-composer-input]')
  await input.focus()
  const styles = await input.evaluate(el => {
    const box = getComputedStyle(el.parentElement!)
    return { inner: getComputedStyle(el).outlineStyle, outer: box.outlineWidth, border: box.borderTopWidth, radius: box.borderTopLeftRadius }
  })
  assert.deepEqual(styles, { inner: 'none', outer: '1px', border: '0px', radius: '28px' })
}

test('任务面：新任务的空 Room 标题与输入框居中；恢复的草稿同样居中；发出首条消息后落回底部', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '居中形态：任务')
  const headline = page.locator('[data-room-hero-headline][data-timeline-state="empty"]')
  await headline.waitFor({ timeout: 20_000 })
  assert.match(await headline.innerText(), /开始一个会话[\s\S]*任务 · 居中形态：任务/)
  assert.equal(await page.locator('[data-room-switch]').count(), 0)
  await assertComposerFrame(page)
  // 主区（会话列）中心 ±120px 内；卡片不宽于 720。
  const g = await cardGeometry(page, '[data-orkest-workbench] main')
  assert.ok(g.dx < 40 && g.dy < 120 && g.width <= 720, JSON.stringify(g))

  await send(page, '先聊聊怎么做', ['c:e2e-full'])
  await page.locator('[data-room-hero]').waitFor({ state: 'detached', timeout: 20_000 })
  await lastDispatch(page).waitFor({ timeout: 20_000 })
  await assertComposerFrame(page)
  const docked = await cardGeometry(page, '[data-orkest-workbench] main')
  assert.ok(docked.bottomGap < 40, `发出后输入框贴底：${JSON.stringify(docked)}`)

  await resumeTaskRoomDraft(page)
  await page.locator('[data-room-hero-headline][data-room-draft-note]').waitFor({ timeout: 5_000 })
  const draft = await cardGeometry(page, '[data-orkest-workbench] main')
  assert.ok(draft.dx < 40 && draft.dy < 120, `草稿居中：${JSON.stringify(draft)}`)
  await page.close()
})

test('会话面：F038「＋ 新会话」居中新建页，写明独立会话；发送后建出会话、落回底部', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  await openSoloDraft(page)
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-threads-new]').count(), 0)
  const headline = page.locator('[data-room-hero-headline]')
  assert.match(await headline.innerText(), /开始一个会话[\s\S]*独立会话/)
  // F038-CODE-017 → BUG-20261031003：照 dsh 新会话页，输入卡片本身落在面板中线上（中心偏离 < 24px），标题块在卡片上方；水平居中、卡片宽不超 720。
  const g = await heroGeometry(page, '[data-threads-surface] > :last-child', '[data-new-entry-card]')
  assert.ok(g.dx < 40 && g.width <= 720 && Math.abs(g.cardCenterOffset) < 24 && g.headlineBottomOffset <= g.cardTopOffset, `新建页居中：${JSON.stringify(g)}`)

  await page.fill('[data-new-entry-goal]', `居中形态会话 ${String(Date.now())}`)
  await page.locator('[data-new-entry-send]').click()
  await lastDispatch(page).waitFor({ timeout: 20_000 })
  await page.locator('[data-room-hero]').waitFor({ state: 'detached', timeout: 20_000 })
  await assertComposerFrame(page)
  assert.equal(await page.locator('[data-threads-new]').isVisible(), true)
  await page.close()
})

test('F038-CODE-017 / BUG-20261031003：新建任务页居中——输入卡片中心落在面板中线上、标题块在卡片上方、卡片不宽于 720', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-task-new]').click()
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  const g = await heroGeometry(page, '[data-orkest-workbench] main', '[data-new-entry-card]')
  assert.ok(g.dx < 40 && g.width <= 720 && Math.abs(g.cardCenterOffset) < 24 && g.headlineBottomOffset <= g.cardTopOffset, `新建任务页居中：${JSON.stringify(g)}`)
  await page.close()
})
