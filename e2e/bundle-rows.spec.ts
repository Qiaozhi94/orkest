/**
 * T028 — bundle 增加 storage / service 两行 row（design §1：storage → service 排在既有 ui row 之前）：
 * 用正式的 `bundle/cordis.patch.yml` 起真实 dsh（overlay 只补 F002 共享层与替身执行器），
 * 组合后的 profile 树里两行都在且未停用，启动日志零缺包 / 未激活告警，界面连得上 Core。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

import { SKIP } from './support/orkest.ts'
import { startDsh } from './support/dsh.ts'
import type { Dsh } from './support/dsh.ts'

let dsh: Dsh | undefined

before(async () => { if (SKIP === undefined) dsh = await startDsh({ bundle: true }) })
after(async () => { await dsh?.stop() })

test('dump-config：bundle 带出 orkest-core-storage → orkest-core-service → orkest-core-ui 三行，顺序如设计且都未停用', { skip: SKIP }, () => {
  const tree = (dsh as Dsh).dumpConfig()
  const at = (id: string): number => tree.indexOf(`id: ${id}\n`)
  for (const id of ['orkest-core-storage', 'orkest-core-service', 'orkest-core-ui']) assert.ok(at(id) >= 0, `${id} 不在组合后的 profile 树里`)
  assert.ok(at('orkest-core-storage') < at('orkest-core-service') && at('orkest-core-service') < at('orkest-core-ui'), 'storage → service → ui')
  for (const id of ['orkest-core-storage', 'orkest-core-service']) {
    const block = tree.slice(at(id), tree.indexOf('\n- ', at(id) + 1))
    assert.doesNotMatch(block, /disabled: true/, `${id} 被停用`)
  }
})

test('启动日志：零缺包 / 未激活告警，core-service 激活', { skip: SKIP }, () => {
  const log = (dsh as Dsh).log()
  assert.doesNotMatch(log, /did not activate|failed to import|Cannot find module|missing/i, log.slice(-2000))
  assert.match(log, /\[orkest\] core-service activated/)
  assert.match(log, /\[orkest\] core-service ready/, 'F033 FR-010：宿主就绪后 Core 启动完成')
})

test('界面：bundle 装出来的 Core 能被工作面连上（任务列表 empty 态）', { skip: SKIP }, async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto((dsh as Dsh).url)
    await page.click('[data-rail-item="task"]', { timeout: 30_000 })
    await page.locator('[data-issue-first]').waitFor({ timeout: 30_000 })
  } finally { await browser.close() }
})
