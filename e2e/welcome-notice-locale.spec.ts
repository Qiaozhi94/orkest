/**
 * BUG-20261122002 —— 全新 `DSH_HOME` 首次启动弹「预览版说明」，`startDsh` 用无头浏览器点一次确认；此前只认英文按钮名 `Continue`，
 * 在中文系统（LANG=zh_CN）上按钮是「继续」，静默找不到、仍写标记，之后每条用例都被弹框挡住、逐条等满 30 s 超时。
 *
 * 本文件自带隔离 home（只有全新 home 才会弹说明；`DSH_HOME` 在 support 模块加载时读取，故先设再动态 import），并让整个进程
 * 以中文环境运行（无头浏览器的界面语言随 LANG），确认步骤必须不受语言影响。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dismissPreviewNotice } from './support/welcome-notice.ts'

const home = mkdtempSync(join(tmpdir(), 'orkest-e2e-welcome-'))
process.env.DSH_HOME = home
process.env.LANG = 'zh_CN.UTF-8'
process.env.LC_ALL = 'zh_CN.UTF-8'
const { SKIP, useEnv } = await import('./support/orkest.ts')

const env = useEnv()
after(() => { rmSync(home, { recursive: true, force: true }) })

test('全新 home、中文环境：首次启动的预览版说明已被确认，中文页面没有对话框挡住、竖栏可点', { skip: SKIP }, async () => {
  const page = await env.current.browser.newPage({ locale: 'zh-CN' })
  await page.goto(env.current.dsh.url)
  await page.waitForTimeout(1000)
  assert.deepEqual(await page.getByRole('dialog').filter({ visible: true }).allInnerTexts(), [], '没有对话框挡着')
  await page.click('[data-rail-item="task"]', { timeout: 10_000 })
  await page.close()
})

test('等待仍在保存的确认，只有明确收到写入错误时才重试', { skip: SKIP }, async () => {
  const page = await env.current.browser.newPage()
  try {
    for (const rejectFirst of [false, true]) {
      await page.setContent(`
        <div role="dialog"><p role="alert" hidden>保存失败</p><button>继续</button></div>
        <output>0</output>
        <script>
          (() => {
            const button = document.querySelector('button');
            const error = document.querySelector('[role=alert]');
            const count = document.querySelector('output');
            button.onclick = () => {
              count.textContent = Number(count.textContent) + 1;
              button.disabled = true;
              error.hidden = true;
              setTimeout(() => {
                if (${rejectFirst} && count.textContent === '1') {
                  error.hidden = false;
                  button.disabled = false;
                } else {
                  button.closest('[role=dialog]').remove();
                }
              }, 300);
            };
          })();
        </script>`)
      await dismissPreviewNotice(page, 5000)
      assert.equal(await page.getByRole('dialog').count(), 0)
      assert.equal(await page.locator('output').textContent(), rejectFirst ? '2' : '1')
    }
  } finally {
    await page.close()
  }
})
