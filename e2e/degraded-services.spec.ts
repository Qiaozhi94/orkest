/**
 * F009 T030 · 降级（spec NFR-002；AC-011）：插件被移除后重启 / 刷新，验收 tab 呈 absent 态（不抛错、不留空白），任务工作面的
 * Core 旅程照常。这里走的是「刷新后」路径；tab 打开期间的在页卸载（task.view 登记变化 / 插件管理器事件 → 重新查询并重算页面事实）
 * 由单测 plugin-host `createPluginTabWatch` 覆盖（F009-CODE-007）——e2e 宿主不能在页面打开时热卸载一个 loader 条目。
 * 协调服务缺席时卡片照常、动作置灰并写「协调服务未就绪」由单测 plugin-host 覆盖（F009-CODE-010；e2e 无法单独拔掉 core-service 里的一个 Remote）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv({ capabilityFixture: true })

test('Evidence 替身在时验收 tab 不是 absent；卸载（去掉 row 后重启）→ absent 安装指引，派工照常', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '降级：卸载插件')
  await page.locator('[data-tab="acceptance"]').click()
  await page.locator('[data-plugin-view="acceptance"][data-plugin-state="blocked"]').waitFor({ timeout: 15_000 })
  await page.close()
  await env.current.dsh.setCapabilityFixture(false)
  await env.current.dsh.restart()
  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("降级：卸载插件")')
  await again.locator('[data-tab="acceptance"]').click()
  const absent = again.locator('[data-plugin-view="acceptance"][data-plugin-state="absent"]')
  await absent.waitFor({ timeout: 15_000 })
  assert.match(await absent.innerText(), /验收视图由 Evidence 提供，当前未安装/)
  await again.locator('[data-tab="room"]').click()
  await send(again, '插件卸载后照常派工', ['c:e2e-full'])
  await again.locator('[data-dispatch-row][data-observed="completed"]').waitFor({ timeout: 30_000 })
  await again.close()
})
