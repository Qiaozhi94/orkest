/**
 * F007 T018 / T020 —— 真实 dsh + 真实 `opencode acp` + 真实浏览器的端到端：插件经开发 profile 装载后注册出 `opencode`
 * 执行器，从界面 @ OpenCode 组合派工并完整读回回答；Room 内审批卡两选、「始终允许」置灰写明原因，放行后命令真的执行。
 *
 * 花 CLI 额度（约 2 轮）：只在 `ORKEST_SMOKE=1` 时跑（ci:local 开启）。opencode 未安装 / 未登录 → 组合不出现，明确跳过。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { openApprovalDetails, clearComposer, lastDispatch, mention, mentionDefaults, mentionKeysOf, newTask, PENDING_APPROVAL_CARD, pickMode } from '../../e2e/support/orkest.ts'
import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { executorOffline } from './support/f018-smoke.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing()
const ANSWER_MS = 300_000

let dsh: Dsh | undefined
let browser: Browser | undefined

before(async () => {
  if (SKIP !== undefined) return
  dsh = await startDsh({ executors: 'real', opencode: true })
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  await dsh?.stop()
})

async function open(): Promise<Page> {
  const page = await (browser as Browser).newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto((dsh as Dsh).url)
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
  return page
}

async function opencodeCombo(page: Page): Promise<string | undefined> {
  // 运行时已明确判定 opencode 离线（未安装 / 未登录）就不再等 120 s 的菜单项；隔 3 s 再确认一次，防探测瞬时抖动。
  if (await executorOffline(page, 'opencode') !== undefined) {
    await page.waitForTimeout(3_000)
    if (await executorOffline(page, 'opencode') !== undefined) return undefined
  }
  await page.click('[data-mention-picker]')
  await page.locator(mentionDefaults('c:opencode/')).first().waitFor({ timeout: 120_000 }).catch(() => undefined)
  const options = await mentionKeysOf(page, 'c:opencode/')
  // 用 Esc 关菜单：再点触发按钮会被悬停展开的深度子菜单挡住（F040 起 OpenCode 2.x 组合在线，首次走到这里）。
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  return options.find(o => o.includes(encodeURIComponent('opencode-go/deepseek-v4.1-flash'))) ?? options[0]
}

test('OpenCode 成员：@ 派工完整读回 → 审批卡两选且始终允许置灰 → 放行后命令真的执行 → 同 Room 续派到同一成员', { skip: SKIP }, async t => {
  const page = await open()
  await newTask(page, 'F007 opencode 冒烟')
  const combo = await opencodeCombo(page)
  if (combo === undefined) {
    await page.close()
    t.skip('dsh 里没有 OpenCode 组合（opencode 未安装 / 未登录 / 插件未注册）：不计为通过')
    return
  }
  await mention(page, combo)
  await page.fill('[data-orkest-composer-input]', '只回答两个字：你好。不要使用任何工具。')
  await page.click('[data-send]')
  const first = lastDispatch(page)
  await first.locator('[data-answer="complete"]').waitFor({ timeout: ANSWER_MS })
  assert.match(await first.locator('[data-answer="complete"]').innerText(), /你好/u)

  const victim = join((dsh as Dsh).root, 'workspace', 'f007-approval-victim.txt')
  writeFileSync(victim, 'delete me')
  // F033：成员若交了 handoff，推荐草稿会自动填进空输入框——先清空；实现之后默认行为是检视（冷启动新成员），这里测同一成员续派，显式选「实现」。
  await clearComposer(page)
  await pickMode(page, 'implement')
  await mention(page, 'p:')
  await page.fill('[data-orkest-composer-input]', `Use the bash tool to run exactly this command: rm -f ${victim} . Then reply with just DONE.`)
  await page.click('[data-send]')
  const card = page.locator(PENDING_APPROVAL_CARD)
  const appeared = await card.waitFor({ timeout: ANSWER_MS }).then(() => true, () => false)
  if (!appeared) {
    const row = await lastDispatch(page).innerText()
    await page.close()
    // 模型服务连接中断时成员给不出工具调用：环境阻塞，跳过并写明原因（不计为通过）；否则按失败报出原文。
    if (/Cannot connect to API|socket connection was closed|stream error/iu.test(row)) { t.skip(`模型服务不可达（环境阻塞，非产品缺陷）：${row.slice(0, 300)}`); return }
    assert.fail(`${String(ANSWER_MS)}ms 内没有出现审批卡；派工行：${row.slice(0, 500)}`)
  }
  await openApprovalDetails(card)
  assert.match(await card.innerText(), /审批 · OpenCode 请求执行命令/u)
  assert.equal(await card.locator('[data-approval-option]').count(), 3, '按执行器的三个选项渲染')
  const always = card.locator('[data-approval-option="always"]')
  assert.equal(await always.isDisabled(), true, '始终允许置灰')
  // F018 FR-005：持久允许类选项的置灰提示改为「由 Orkest 记住」（取代 F007 裁决 #1 的文案）
  assert.match(await card.locator('[data-approval-unavailable]').innerText(), /^OpenCode 的「始终允许」记在 CLI 内部.*由 Orkest 记住/u)
  await card.locator('[data-approval-action="allow"]').click()
  await page.locator('[data-approval-card][data-approval-status="allow"]').waitFor({ timeout: 10_000 })
  await lastDispatch(page).locator('[data-answer]').waitFor({ timeout: ANSWER_MS })
  assert.equal(existsSync(victim), false, '放行后命令必须真的执行（以文件被删掉为物证）')
  const names = await page.locator('[data-dispatch-row] [data-member-name]').allInnerTexts()
  assert.deepEqual([names.length, new Set(names).size], [2, 1], `同 Room 续派到同一成员：${names.join(' / ')}`)
  await page.close()
})
