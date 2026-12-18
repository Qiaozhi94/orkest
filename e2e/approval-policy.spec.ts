/**
 * F018 T030 / T031（UX-003 / UX-004）—— 任务头审批档徽标与任务内「审批规则」面板（真实 dsh + 浏览器，替身执行器）：
 * 徽标显示档位与红线条数，点开面板；改档立即反映到徽标；红线可删可加、删光为空且不补默认；本项目规则与放行记录在没有记录时写明空态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'
import { assertModalFits } from './support/modal-fit.ts'

const env = useEnv()

test('F018 T030 / T031：徽标打开「审批规则」——改档即生效；红线删光为空、可再加；规则与放行记录写明空态', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `审批规则面板 ${String(Date.now())}`)
  const badge = page.locator('[data-task-tier-badge]')
  await badge.waitFor({ timeout: 10_000 })
  assert.equal(await badge.getAttribute('data-task-tier-badge'), 'auto', '新建任务缺省自动档')
  assert.match(await badge.getAttribute('title') ?? '', /自动档 · 红线 2/)
  await badge.click()
  const panel = page.locator('[data-approval-rules]')
  await panel.waitFor({ timeout: 5_000 })
  await assertModalFits(panel, ['[data-rules-done]']) // BUG-20261011001
  await page.locator('[data-rules-tier-pick="standard"]').click()
  await page.locator('[data-task-tier-badge="standard"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-rules-tier-pick="standard"]').getAttribute('aria-checked'), 'true')
  await page.locator('[data-redline-remove="force_push"]').click()
  await page.locator('[data-redline-row="force_push"]').waitFor({ state: 'detached', timeout: 10_000 })
  await page.locator('[data-redline-remove="delete_outside_workspace"]').click()
  await page.locator('[data-redlines-empty]').waitFor({ timeout: 10_000 })
  assert.match(await badge.getAttribute('title') ?? '', /无红线/)
  // F018-CODE-001：写法残缺当场提示、不提交
  await page.fill('[data-redline-input]', 'Bash(git reset --hard *')
  await page.click('[data-redline-add]')
  assert.match(await page.locator('[data-rules-error]').innerText(), /红线写法不完整/)
  assert.equal(await page.locator('[data-redlines="0"]').count(), 1)
  // F018-CODE-010：括号不配对不是非法，但先提示按字面匹配、不直接加
  await page.fill('[data-redline-input]', 'Bash(git reset --hard *))')
  await page.click('[data-redline-add]')
  assert.match(await page.locator('[data-rules-error]').innerText(), /括号不配对，将按字面匹配/)
  assert.equal(await page.locator('[data-redlines="0"]').count(), 1)
  await page.fill('[data-redline-input]', 'Bash(git reset --hard *)')
  await page.click('[data-redline-add]')
  await page.locator('[data-redlines="1"]').waitFor({ timeout: 10_000 })
  assert.match(await panel.innerText(), /Bash\(git reset --hard \*\)/)
  await page.locator('[data-rules-list="ready"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-trace="ready"]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-trace]').innerText(), /还没有 Orkest 应答的记录[\s\S]*还没有 CLI 自行处理的记录/)
  assert.equal(await page.locator('[data-rules-error], [data-policy-unavailable]').count(), 0)
  await page.click('[data-rules-done]')
  await panel.waitFor({ state: 'detached', timeout: 5_000 })
  await page.close()
})

test('F018 T030（design §5.5）：成员进程在跑时任务改到严格档 → 成员卡提示「当前进程仍按旧策略」；改回非严格档提示消失', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, `旧策略提示 ${String(Date.now())}`)
  await send(page, '[hold] 做着', ['c:e2e-full'])
  const row = page.locator('[data-dispatch-row][data-observed="running"]')
  await row.waitFor({ timeout: 20_000 })
  assert.equal(await page.locator('[data-stale-policy]').count(), 0, '按当前档启动：不提示')
  await page.locator('[data-task-tier-badge]').click()
  await page.locator('[data-rules-tier-pick="strict"]').click()
  await page.locator('[data-task-tier-badge="strict"]').waitFor({ timeout: 10_000 })
  await page.click('[data-rules-done]')
  const note = row.locator('[data-stale-policy="auto"]')
  await note.waitFor({ timeout: 10_000 })
  assert.match(await note.innerText(), /当前进程仍按旧策略（启动时为自动档）：下次拉起生效，之后按严格档/)
  await page.locator('[data-task-tier-badge]').click()
  await page.locator('[data-rules-tier-pick="auto"]').click()
  // ci:local@23a4f7a 在全量负载下这一步超时过一次（单跑 5/5 通过）：再出现时带上面板的错误与选中态，分清「被拒」还是「慢」
  await page.locator('[data-task-tier-badge="auto"]').waitFor({ timeout: 10_000 }).catch(async (e: unknown) => {
    const err = await page.locator('[data-rules-error]').allInnerTexts()
    const checked = await page.locator('[data-rules-tier-pick][aria-checked="true"]').getAttribute('data-rules-tier-pick').catch(() => null)
    throw new Error(`改回自动档后徽标未更新：面板错误=${JSON.stringify(err)}，面板选中=${String(checked)}；${String(e)}`)
  })
  await page.click('[data-rules-done]')
  await note.waitFor({ state: 'detached', timeout: 10_000 })
  await page.close()
})
