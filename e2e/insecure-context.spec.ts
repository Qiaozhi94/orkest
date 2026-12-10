/**
 * BUG-20261130002 —— 非安全上下文（经明文 http 的 tailnet / 局域网地址打开）浏览器不提供 `crypto.randomUUID`。
 * e2e 一律经 `http://127.0.0.1` 打开（安全上下文），这里在页面脚本之前去掉 `randomUUID` 模拟：
 * 新建页照常渲染、能建任务并派工拿到回答，且没有座位崩溃。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('没有 crypto.randomUUID：新建页渲染、建任务、派工拿到回答，控制台无座位崩溃', { skip: SKIP }, async () => {
  const errors: string[] = []
  const page = await env.current.open({
    beforeGoto: async p => {
      p.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
      p.on('pageerror', e => { errors.push(String(e)) })
      await p.addInitScript(() => {
        Object.defineProperty(Crypto.prototype, 'randomUUID', { value: undefined, configurable: true })
      })
    },
  })
  assert.equal(await page.evaluate(() => typeof globalThis.crypto.randomUUID), 'undefined', '模拟生效：页面里没有 randomUUID')
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 10_000 })
  await newTask(page, '非安全上下文：建任务')
  await send(page, '非安全上下文：派工', ['c:e2e-full'])
  await page.locator('[data-dispatch-row]').first().locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const crashes = errors.filter(e => /randomUUID|slot entry crashed/u.test(e))
  assert.deepEqual(crashes, [], `控制台出现座位崩溃：\n${crashes.join('\n')}`)
  await page.close()
})
