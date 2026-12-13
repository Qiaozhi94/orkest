/**
 * F004 T021 — 粘贴标记（spec FR-007、AC-008）：浏览器记下粘贴片段随派工提交，派工记 context_manual。
 * BUG-20261017008：输入框下的「会计入手工转述」提示与「这次给了它什么」里的手工转述行已去掉（开发态指标，不给用户看）；
 * 判定本身不变，这里改为直接读派工记录核对浏览器侧的粘贴标记（含 F004-CODE-005 的偏移与 CRLF）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { lastDispatch, mention, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

async function paste(page: Parameters<typeof send>[0], text: string): Promise<void> {
  await page.locator('[data-orkest-composer-input]').focus()
  await page.evaluate(t => {
    const el = document.querySelector('[data-orkest-composer-input]') as HTMLTextAreaElement
    const data = new DataTransfer()
    data.setData('text/plain', t)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
  await page.keyboard.insertText(text)
}

/** 从存储里读一条派工的 context_manual（落盘可能稍晚于界面：轮询到读出为止）。 */
async function contextManualOf(dispatchId: string): Promise<boolean | undefined> {
  const dir = join(env.current.dsh.root, 'storages', 'orkest_core', 'dispatches')
  for (let i = 0; i < 50; i++) {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith('.json')) continue
      const doc = JSON.parse(await readFile(join(dir, name), 'utf8')) as { record?: { dispatch_id?: string; context_manual?: boolean } }
      if (doc.record?.dispatch_id === dispatchId && doc.record.context_manual !== undefined) return doc.record.context_manual
    }
    await new Promise(r => setTimeout(r, 200))
  }
  return undefined
}

async function discussRow(page: Parameters<typeof send>[0]): Promise<string> {
  const row = page.locator('[data-dispatch-row][data-dispatch-mode="discuss"]')
  await row.locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-paste-hint]').count(), 0, '不再显示转述提示')
  return await row.getAttribute('data-dispatch-row') ?? ''
}

test('粘贴了本可由装配提供的内容：不阻止提交、不出提示；派工记为手工转述', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '派工弹窗：粘贴提示')
  await send(page, '[long] 写一份长说明', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="discuss"] input')
  await mention(page, 'c:e2e-limited')
  await paste(page, '把引用解析改成按内容哈希派生：同一份内容在任何机器上得到同一个 locator，历史引用不会因为重排而漂移。')
  await page.click('[data-send]')
  assert.equal(await contextManualOf(await discussRow(page)), true)
  await page.close()
})

test('手打同样的内容：派工不记手工转述（宁可漏判）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '派工弹窗：手打不提示')
  await send(page, '[long] 写一份长说明', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="discuss"] input')
  await mention(page, 'c:e2e-limited')
  await page.fill('[data-orkest-composer-input]', '把引用解析改成按内容哈希派生：同一份内容在任何机器上得到同一个 locator，历史引用不会因为重排而漂移。')
  await page.click('[data-send]')
  assert.equal(await contextManualOf(await discussRow(page)), false)
  await page.close()
})

test('F004-CODE-005：粘贴后在前面补字、或粘贴带 CRLF 的多行文本，仍记为粘贴并判手工转述', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '派工弹窗：粘贴偏移')
  await send(page, '[long] 写一份长说明', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="discuss"] input')
  await mention(page, 'c:e2e-limited')
  await paste(page, '把引用解析改成按内容哈希派生：同一份内容在任何机器上得到同一个 locator，\r\n历史引用不会因为重排而漂移。')
  await page.locator('[data-orkest-composer-input]').press('Home')
  await page.locator('[data-orkest-composer-input]').press('Control+Home')
  await page.keyboard.insertText('我补一句开头：')
  await page.click('[data-send]')
  assert.equal(await contextManualOf(await discussRow(page)), true)
  await page.close()
})
