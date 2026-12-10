/**
 * BUG-20261012001 · 缺少 dsh 运行前置（停用执行器共享层 → `orkest-core-service` 停在 pending）时，工作台不再静默停在
 * 「正在读取任务…」：弹出关不掉的说明窗，点名缺的行与它提供的服务；补上这一行重启后，开着的页面自动恢复、任务列表读得出来。
 *
 * F041（design §2.4）：执行器共享层并入 Core bundle 之后，`orkest-executor-shared` 就是 Core 自己的一行——用例停用的是 Core 的行
 * （停 Core 行 → Core 不可用），语义不变；行 id 来自 `bundle/cordis.patch.yml`（不再来自可选的执行器共享层 bundle）。断言原样。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SKIP, useEnv } from './support/orkest.ts'

const env = useEnv({ disabledRows: ['orkest-executor-shared'], corePending: true })

test('Core 服务挂起：弹阻断说明，点名执行器共享层；Escape 与点遮罩关不掉；补上后重启自动恢复', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const dialog = page.locator('[data-core-unavailable][role="alertdialog"]')
  await dialog.waitFor({ timeout: 20_000 })
  const text = await dialog.innerText()
  assert.match(text, /Orkest 还不能使用/)
  assert.match(text, /@qiaozhi\/orkest-executor-shared（提供 orkestExecutors、orkestRuntimes）：这一行被停用了/)  // 用例以停用 Core 里的这一行模拟；「没装」由单测覆盖
  assert.match(text, /详见 dsh 启动日志/)
  assert.doesNotMatch(text, /dogfood\.patch\.example\.yml|did not activate/, 'BUG-20261017008：不放开发路径')

  // 盖住整个工作面：工作面里的任何一点都落在遮罩上（新建任务按钮点不到）；Escape 与点遮罩关不掉。
  const covered = await page.evaluate(() => {
    const wb = document.querySelector('[data-orkest-workbench]')?.getBoundingClientRect()
    const create = document.querySelector('[aria-label="新建任务"]')?.getBoundingClientRect()
    if (wb === undefined || create === undefined) return 'missing'
    const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('[data-core-unavailable-mask]') !== null
    return hit(wb.left + 4, wb.top + 4) && hit(create.left + create.width / 2, create.top + create.height / 2)
  })
  assert.equal(covered, true)
  await page.keyboard.press('Escape')
  const mask = await page.locator('[data-core-unavailable-mask]').boundingBox()
  assert.ok(mask !== null)
  await page.mouse.click(mask.x + 4, mask.y + 4)
  await page.waitForTimeout(500)
  assert.equal(await dialog.isVisible(), true, '阻断说明不能被 Escape / 点遮罩关掉')
  // 不挡 dsh 自己的界面：竖栏仍可点（补前置要用设置 / 插件管理）。
  const rail = await page.locator('[data-rail-item="task"]').boundingBox()
  assert.ok(rail !== null)
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x as number, y as number)?.closest('[data-core-unavailable-mask]') === null, [rail.x + rail.width / 2, rail.y + rail.height / 2]), true)

  // 补上缺的行、原端口重启：开着的页面重连后重探，阻断窗消失，任务列表从 loading 进到 ready（空列表引导）。
  await env.current.dsh.setRowsDisabled([])
  env.current.dsh.setCorePending(false)
  await env.current.dsh.restart(undefined, { samePort: true })
  await dialog.waitFor({ state: 'detached', timeout: 30_000 })
  await page.locator('[data-issue-first], [data-task-row]').first().waitFor({ timeout: 30_000 })
  await page.close()
})
