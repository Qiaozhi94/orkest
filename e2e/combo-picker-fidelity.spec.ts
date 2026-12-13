/** Compare the task model picker against the approved interactive GP reference. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()
const reference = new URL('../ui-reference/orkest-model-picker/index.html', import.meta.url)

const styleFields = {
  '.picker': ['width', 'backgroundColor', 'borderColor', 'borderRadius', 'cornerShape', 'boxShadow', 'gap', 'padding'],
  '.picker-top': ['gap', 'padding'],
  '.search': ['height', 'borderRadius', 'cornerShape', 'backgroundColor', 'gap', 'padding'],
  '.search input': ['fontFamily', 'fontSize', 'lineHeight', 'backgroundColor', 'color'],
  '.picker-top button': ['width', 'height', 'borderRadius'],
  '.picker-main': ['gridTemplateColumns', 'height', 'borderBlockStartColor'],
  '.accounts': ['backgroundColor', 'padding', 'borderInlineEndColor'],
  '.account[aria-pressed=true]': ['backgroundColor', 'color', 'fontSize', 'padding', 'borderRadius'],
  '.results-heading': ['padding'],
  '.results-heading h2': ['fontFamily', 'fontSize', 'fontWeight', 'margin'],
  '.models': ['overflowY', 'scrollbarGutter', 'padding'],
  '.model[aria-pressed=true]': ['width', 'backgroundColor', 'color', 'fontSize', 'padding', 'borderRadius'],
  '.picker-footer': ['minHeight', 'padding', 'gap'],
  '.footer-label': ['fontSize', 'color'],
  '.depths': ['gap', 'padding', 'backgroundColor', 'borderRadius'],
  '.depths button': ['height', 'fontSize', 'padding'],
  '.confirm': ['height', 'padding', 'fontSize', 'backgroundColor', 'color'],
}

function styles(page: Page) {
  return page.evaluate(fields => Object.fromEntries(Object.entries(fields).map(([selector, properties]) => {
    const node = document.querySelector(selector)
    if (node === null) throw new Error('Missing ' + selector)
    const style = getComputedStyle(node)
    return [selector, properties.map(key => style.getPropertyValue(key.replace(/[A-Z]/gu, letter => '-' + letter.toLowerCase())))]
  })), styleFields)
}

for (const dark of [false, true]) {
  test('GP 模型选择器文本、结构和计算样式一致（' + (dark ? '深色' : '浅色') + '）', { skip: SKIP }, async () => {
    const page = await env.current.open()
    const design = await env.current.browser.newPage({ viewport: { width: 1400, height: 900 } })
    try {
      const url = new URL(reference)
      if (dark) url.searchParams.set('theme', 'dark')
      await design.goto(url.href)
      if (dark) await page.evaluate(() => { document.body.setAttribute('data-ds-dark-theme', '') })
      await design.locator('#open').click()
      await page.locator('[data-task-new]').click()
      const trigger = page.locator('[data-new-entry-combo-menu]')
      await trigger.click({ timeout: 20_000 })
      const panel = page.locator('[data-combo-panel]')
      await panel.locator('.models .model').first().waitFor()
      assert.deepEqual(await panel.locator('.picker-top label > *').evaluateAll(nodes => nodes.map(node => node.localName)), ['svg', 'input'])
      assert.equal(await panel.locator('.picker-top').innerText(), await design.locator('.picker-top').innerText())
      assert.equal(await panel.getByRole('searchbox').getAttribute('placeholder'), await design.getByRole('searchbox').getAttribute('placeholder'))
      assert.equal(await panel.locator('.results-heading h2').innerText(), await design.locator('.results-heading h2').innerText())
      assert.deepEqual(await panel.locator('.row-group').allTextContents(), await design.locator('.row-group').allTextContents())
      assert.equal(await panel.locator('.accounts button').first().innerText(), await design.locator('.accounts button').first().innerText())
      assert.ok(await panel.locator('.account small .dsh-state-dot').count() > 0)
      const gap = await trigger.evaluate((button, selector) => button.getBoundingClientRect().top - (document.querySelector(selector)?.getBoundingClientRect().bottom ?? 0), '[data-combo-panel]')
      assert.equal(gap, 6)
      const option = panel.locator('[data-new-entry-model^="e2e-limited/"]').first()
      await option.click()
      await design.locator('[data-model="plus/gpt-6.2-sol"]').click()
      await page.mouse.move(2, 2)
      await design.mouse.move(2, 2)
      assert.equal(await panel.locator('.confirm').innerText(), await design.locator('.confirm').innerText())
      assert.equal(await panel.locator('.dsh-seg-item').first().getAttribute('title'), await design.locator('#picker .dsh-seg-item').first().getAttribute('title'))
      assert.deepEqual(await panel.locator('.footer-actions button').allTextContents(), ['跟随 CLI（低）', '低', '高', '使用此组合'])
      const expected = await styles(design)
      const actual = await styles(page)
      const differences = Object.fromEntries(Object.entries(expected).flatMap(([selector, referenceValues]) => {
        const actualValues = actual[selector] ?? []
        return referenceValues.flatMap((value, index) => value === actualValues[index] ? [] : [
          [selector + ' ' + styleFields[selector as keyof typeof styleFields][index], { expected: value, actual: actualValues[index] }],
        ])
      }))
      assert.deepEqual(differences, {})
      await panel.getByRole('searchbox').fill('no-executor-matches-this-query')
      await design.getByRole('searchbox').fill('no-executor-matches-this-query')
      assert.equal(await panel.locator('.empty').innerText(), await design.locator('.empty').innerText())
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
    } finally {
      await page.close()
      await design.close()
    }
  })
}

test('GP 窄屏面板与会话新建页使用同一宽度和左留白', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const design = await env.current.browser.newPage({ viewport: { width: 390, height: 844 } })
  try {
    await design.goto(reference.href)
    await design.locator('#open').click()
    await page.locator('[data-rail-item="session"]').click()
    await page.locator('[data-threads-new]').click()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('[data-new-entry-combo-menu]').click()
    const panel = page.locator('[data-combo-panel]')
    const bounds = await panel.boundingBox()
    const approved = await design.locator('#picker').boundingBox()
    assert.ok(bounds && approved)
    assert.deepEqual({ x: bounds.x, width: bounds.width }, { x: approved.x, width: approved.width })
    assert.equal(await panel.locator('.search svg').count(), 1)
  } finally {
    await page.close()
    await design.close()
  }
})
