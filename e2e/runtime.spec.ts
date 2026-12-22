/**
 * F014 T101 / T104（US-001 / US-004；AC-001 / 002 / 003 / 004 / 008 / 009 / 010 / 014）—— 运行时工作面旅程。
 *
 * J1 派工前盘点：竖栏进入、左栏本机、tab 三态、概览计数同源、能力位表、重新检查、全部离线 / 无执行器 / 状态未知。
 * J4 档次覆盖：协调调用标的档次可见，用户改过的不再被协调调用改写。
 * 替身：`e2e/support/fake-executor`；Codex 插件行只装不启用（停用态的 tab），不拉真实 CLI。
 * F041 T022（`AC-001`, `AC-008`）：缺省环境停用 dsh 原生成员行（不可用态，「仅协调」系列断言原样保留）；另起一套环境打开该行、路由指向脚本化
 * provider（`support/fake-llm.ts`，不调真实模型），断言可用态：原生 tab 在线 · dsh 版本、成员组合进派工菜单与可用组合计数、模型行与显示名。
 */
import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'

import { chromium } from 'playwright'

import { lastDispatch, mention, newTask, send, SKIP, useEnv } from './support/orkest.ts'
import { startDsh } from './support/dsh.ts'
import { backToTasks, cellOf, menuCombosOf, openDiagnostics, openRuntime, openTab, recheckAll, tabKeysOf, waitText } from './support/runtime.ts'
import { fakeRoute, startFakeLlm } from './support/fake-llm.ts'
import { callRemote } from './support/remote.ts'

const FULL = 'e2e-full//full-model/'
/** 钉住的 dsh 版本（根 `orkest.dsh.version`；原生 tab 的「在线 · dsh <版本>」按它断言，与 dsh-native-journey 同口径）。 */
const PINNED_DSH = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { orkest: { dsh: { version: string } } }).orkest.dsh.version

const env = useEnv({
  coordinatorCarrier: FULL,
  // Codex 行停用（停用态）；Claude 行追加一个没人提供的依赖（已装但一直没就绪 = 不可用态；F041 起 `orkestRunner` 随 Core 总在，
  // 不能再靠不装 runner 造这一态）。都不拉真实 CLI。
  extraRows: [{ id: 'orkest-executor-codex', name: '@qiaozhi/orkest-executor-codex' }, { id: 'orkest-executor-claude-code', name: '@qiaozhi/orkest-executor-claude-code', inject: ['orkestE2eNeverProvided'] }],
  disabledRows: ['orkest-executor-codex'],
  control: {
    sealed: ['e2e-full'],
    // e2e-maxed：`approvals_active` 探测不报（?）、`stop` 探测不报（退回声明）、`queue_followup` 声明 false 探测 true（不一致）。
    probeOmit: { 'e2e-maxed': ['approvals_active', 'stop'] },
    probeCaps: { 'e2e-maxed': { queue_followup: true } },
  },
})

/** `CAPABILITY_IDS` 的顺序（spec FR-005：恰好 11 位）。写死：断言的是契约，不从产品代码取。 */
const CAPABILITY_ORDER = ['resume', 'stream_events', 'approvals', 'approvals_active', 'per_turn_model', 'per_turn_effort', 'structured_output', 'queue_followup', 'steer_followup', 'stop', 'rate_limits']

test('AC-001：竖栏「运行时」可用，左栏一行本机，「添加机器」置灰写后续版本开放；F055 顶层页签仅含概览与在线家族，离线与未装不占页签', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const rail = page.locator('[data-rail-item="runtime"]')
  assert.equal(await rail.getAttribute('aria-disabled'), null, '运行时不再置灰')
  assert.equal(await rail.getAttribute('data-rail-off'), null)
  assert.doesNotMatch(await rail.getAttribute('title') ?? '', /暂未开放/, '「运行时 · 暂未开放」已删除')
  await openRuntime(page)
  assert.equal(await rail.getAttribute('aria-current'), 'page')

  const machines = page.locator('[data-machine-list] [data-machine-pick]')
  assert.equal(await machines.count(), 1, 'v0.1 左栏只有本机一行')
  assert.equal(await machines.locator('[data-machine-hostname]').innerText(), hostname(), '主机名')
  assert.match(await machines.innerText(), /本机/)
  const add = page.locator('[data-later="add-machine"]')
  assert.equal(await add.getAttribute('aria-disabled'), 'true')
  assert.match(await add.getAttribute('title') ?? '', /添加机器.*后续版本开放/, '置灰的「＋」，说明在悬停里（BUG-20261109003）')

  await page.locator('[data-rt-tab="e2e-full"]').waitFor({ timeout: 10_000 })
  const keys = await tabKeysOf(page)
  assert.ok(keys.includes('overview') && keys.includes('e2e-full') && keys.includes('e2e-limited') && keys.includes('e2e-maxed'), '在线家族占顶层页签')
  for (const absent of ['codex', 'claude-code', 'opencode', 'zcode']) assert.ok(!keys.includes(absent), `离线或未安装的 ${absent} 不占顶层页签`)
  await page.close()
})

test('AC-001 / FR-002：已安装但停用/不可用的执行器不占顶层页签，归入离线折叠组并给去启用插件入口', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  assert.equal(await page.locator('[data-rt-tab="codex"]').count(), 0, '停用的 codex 不占顶层页签')
  assert.equal(await page.locator('[data-rt-tab="claude-code"]').count(), 0, '不可用的 claude-code 不占顶层页签')
  const offlineGroup = page.locator('[data-rt-offline-group]')
  await offlineGroup.waitFor({ timeout: 10_000 })
  if (await offlineGroup.getAttribute('data-expanded') === 'false') await offlineGroup.locator('button').first().click()
  const codexCard = page.locator('[data-runtime-family-card="codex"]')
  await codexCard.waitFor({ timeout: 10_000 })
  assert.match(await codexCard.innerText(), /已停用/)
  await codexCard.getByRole('button', { name: '去启用插件' }).click()
  await page.locator('[data-plugin-detail], [data-plugin-group]').first().waitFor({ timeout: 10_000 })
  assert.equal(await page.getByRole('dialog').count(), 0, '不再打开设置壳')
  await page.close()
})

test('AC-002：概览展示机器、在线 CLI 与账号额度，零详细组合，派工框可查看额度读数', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  await page.locator('[data-rt-tab="e2e-full"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-runtime-machine-count]').innerText(), '1 台在线')
  for (const name of ['管理执行主机', '暂停派工']) {
    assert.ok(await page.getByRole('button', { name, exact: true }).isDisabled())
  }
  assert.equal(await page.getByRole('button', { name: '添加 CLI', exact: true }).isDisabled(), false, 'F055 添加 CLI 入口已开放')
  assert.equal(await page.locator('[data-runtime-head] [data-runtime-recheck="all"]').innerText(), '重新检查')
  const window = page.locator('[data-runtime-account-overview="e2e-full"] .quota-row').first()
  assert.equal(await window.locator('.quota-label').innerText(), '5H 已用')
  assert.equal(await window.locator('.quota-pct').innerText(), '22%')
  assert.equal(await window.locator('.quota-meter span').evaluate(el => (el as HTMLElement).style.width), '22%')
  assert.equal(await page.locator('[data-runtime-account-overview="e2e-maxed"] .quota-pct').first().innerText(), '100%')
  assert.equal(await page.locator('[data-runtime-ratings]').count(), 0, 'F055 概览零详细组合')
  await backToTasks(page)
  await newTask(page, '派工框查看额度')
  await page.click('[data-mention-picker]')
  const exhausted = page.locator('[data-mention-option^="c:e2e-maxed"]')
  await exhausted.waitFor({ timeout: 15_000 })
  assert.equal(await exhausted.getAttribute('data-availability'), 'available')
  await exhausted.click()
  await waitText(page, '[data-composer] [data-quota]', /5H:100%/u, 10_000)
  await page.close()
})

test('AC-003：能力位表 11 位、顺序等于契约；✓ / ✗（带原因）/ ?（带事实与重新探测）；声明 / 探测 / 未知三种来源；approvals 与 approvals_active 同行两格；不一致有提示', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  await openTab(page, 'e2e-limited')
  await openDiagnostics(page)
  const table = page.locator('[data-caps-table="e2e-limited"]')
  const order = await table.locator('[data-cap-row], [data-cap-cell]').evaluateAll(els => els.map(e => e.getAttribute('data-cap-row') ?? e.getAttribute('data-cap-cell') ?? ''))
  assert.deepEqual(order, CAPABILITY_ORDER, '11 位、顺序等于 CAPABILITY_IDS')
  assert.equal(await table.locator('[data-cap-row="approvals"] [data-cap-cell="approvals_active"]').count(), 1, 'approvals_active 与 approvals 同行')

  const stop = table.locator('[data-cap-row="stop"]')
  assert.equal(await stop.getAttribute('data-cap-value'), 'false')
  assert.equal(await cellOf(stop, 1), '✗')
  // BUG-20261109003：基线三列（能力 / 取值 / 说明），来源挂在取值格的悬停与 data-cap-source 上。
  assert.equal(await stop.locator('td').nth(1).getAttribute('data-cap-source'), '探测')
  assert.equal(await cellOf(stop, 2), '停止请求被接受，但轮次只能跑到自然结束', '✗ 带一句原因')
  const resume = table.locator('[data-cap-row="resume"]')
  assert.equal(await cellOf(resume, 1), '✓')

  await openTab(page, 'e2e-maxed')
  await openDiagnostics(page)
  const maxed = page.locator('[data-caps-table="e2e-maxed"]')
  const active = maxed.locator('[data-cap-cell="approvals_active"]')
  assert.equal(await active.getAttribute('data-cap-value'), 'unknown')
  assert.match(await active.innerText(), /\?/, '未探测显示 ?，不按不支持处理')
  assert.equal(await active.getAttribute('data-cap-source'), '未知', '来源：未知')
  assert.match(await active.innerText(), /尚未探测 · 这台机器上还没跑过/, '写一句事实')
  assert.doesNotMatch(await active.innerText(), /✗/)
  const unknownNote = page.locator('[data-caps-unknown]')
  assert.match(await unknownNote.innerText(), /重新探测/)
  const declared = maxed.locator('[data-cap-row="stop"]')
  assert.equal(await declared.locator('td').nth(1).getAttribute('data-cap-source'), '声明', '探测没报的位退回声明值、来源写声明')
  assert.equal(await cellOf(declared, 1), '✓')
  const mismatch = page.locator('[data-caps-mismatch]')
  assert.equal(await mismatch.getAttribute('data-caps-mismatch'), '1', '只有真正声明与探测不一致的位')
  assert.match(await mismatch.innerText(), /声明与探测不一致/)
  assert.match(await mismatch.innerText(), /排队/)
  await page.close()
})

test('UX-003 / FR-005：界面文案不出现 Feature 编号、调研编号与内部字段名；approvals ✓ 而 approvals_active ✗ 时标「本机不经审批」', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  await openRuntime(page)
  await page.locator('[data-rt-tab="e2e-full"]').waitFor({ timeout: 10_000 })
  const internal = /\bF0\d\d\b|\bR-0\d\d\b|\bBUG-\d|\bADR-\d|rate_limits|approvals_active|steer_followup|queue_followup|stream_events|per_turn_|stateUnknown|oauth\/usage|undefined|\[object/u
  for (const key of await tabKeysOf(page)) {
    await openTab(page, key)
    const text = await page.locator('[data-runtime-surface]').innerText()
    assert.doesNotMatch(text, internal, `${key} 页的文案`)
  }
  await dsh.setControl({ probeOmit: {}, probeCaps: { 'e2e-maxed': { approvals_active: false } } })
  try {
    await recheckAll(page)
    await openTab(page, 'e2e-maxed')
    await openDiagnostics(page)
    await page.locator('[data-approvals-note="e2e-maxed"]').waitFor({ timeout: 10_000 })
    assert.match(await page.locator('[data-approvals-note="e2e-maxed"]').innerText(), /本机不经审批/)
  } finally {
    await dsh.setControl({ probeOmit: { 'e2e-maxed': ['approvals_active', 'stop'] }, probeCaps: { 'e2e-maxed': { queue_followup: true } } })
    await recheckAll(page)
    await page.close()
  }
})

test('FR-005：approvals_active 只取探测值，探测给出结论不算「声明与探测不一致」', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  await openTab(page, 'e2e-full')
  await openDiagnostics(page)
  // e2e-full 的 approvals_active 探测为 true。声明对探测专属位不构成依据（spec FR-005、contracts/descriptor），不该提示「不一致」。
  assert.equal(await page.locator('[data-cap-cell="approvals_active"]').getAttribute('data-cap-value'), 'true')
  assert.equal(await page.locator('[data-caps-mismatch]').count(), 0, `不该有不一致提示：${await page.locator('[data-caps-mismatch]').allInnerTexts().then(t => t.join('|'))}`)
  await page.close()
})

test('AC-004：输入框停止键与引导被拒的置灰原因与能力位表逐字一致，执行器不支持不写成后续版本开放', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  await openTab(page, 'e2e-limited')
  await openDiagnostics(page)
  // 说明格里的原因带 data-cap-reason（approvals 一行的说明格另有「本机启用」一格，原因按锚点取）。
  const reasonOf = (id: string): Promise<string> => page.locator(`[data-caps-table="e2e-limited"] [data-cap-row="${id}"] [data-cap-reason]`).first().innerText()
  const stopReason = await reasonOf('stop')
  const steerReason = await reasonOf('steer_followup')
  const approvalReason = await reasonOf('approvals')
  await backToTasks(page)

  await newTask(page, '置灰同源')
  await send(page, '[hold] 做着', ['c:e2e-limited'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  const greyedApproval = page.locator('[data-approvals-greyed]').first()
  await greyedApproval.waitFor({ timeout: 10_000 })
  assert.equal(await greyedApproval.getAttribute('title'), `e2e-limited 不支持审批转交：${approvalReason}`, '成员卡的审批说明与能力位表逐字一致')
  await mention(page, 'p:')
  const key = page.locator('[data-send-key="stop"]')
  await key.waitFor({ timeout: 5_000 })
  assert.equal(await key.getAttribute('title'), `e2e-limited 不支持停止：${stopReason}`, '停止键的说明与能力位表逐字一致')
  assert.doesNotMatch(await key.getAttribute('title') ?? '', /后续版本开放/)

  await page.fill('[data-orkest-composer-input]', '插一句')
  await page.click('[data-send]')
  const rejection = page.locator('[data-rejection]')
  await rejection.waitFor({ timeout: 10_000 })
  assert.ok((await rejection.innerText()).includes(steerReason), `引导被拒的提示带同一句原因（表：${steerReason}；实际：${await rejection.innerText()}）`)
  assert.doesNotMatch(await rejection.innerText(), /后续版本开放/)
  await page.close()
})

test('AC-008 / FR-009：DeepSeek Harness 宿主协调服务独立管理且不提供移除；不可用时原生不占顶层页签且组合不进派工菜单', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '原生：菜单')
  const menu = await menuCombosOf(page)
  await openRuntime(page)
  const hostCard = page.locator('[data-rt-host-coordinator]')
  await hostCard.waitFor({ timeout: 10_000 })
  assert.match(await hostCard.innerText(), /DeepSeek Harness 宿主协调服务/)
  assert.match(await hostCard.innerText(), /不提供清除宿主凭据的移除操作/)
  assert.equal(menu.filter(k => k.startsWith('c:dsh-native/')).length, 0, '未启用原生成员时组合不出现在派工菜单')
  await page.close()
})

test('AC-009 / FR-010 / FR-011 / FR-012：运行中清单可打开 Room；工具表口径与未观测事实；生效配置只读与跳转', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  await openTab(page, 'e2e-maxed')
  await openDiagnostics(page)
  assert.match(await page.locator('[data-tool-scope]').innerText(), /尚未观测 · 本次启动后还没有该执行器的成员会话/)
  await backToTasks(page)

  await newTask(page, '运行中清单')
  await send(page, '先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await send(page, '[hold] 做着', ['p:'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  const dispatchId = await page.locator('[data-dispatch-row][data-observed="running"]').getAttribute('data-dispatch-row') ?? ''

  await openRuntime(page)
  await openTab(page, 'e2e-full')
  const activity = page.locator('[data-rt-activity-section="e2e-full"]')
  await activity.getByText(/运行中清单/).first().waitFor({ timeout: 10_000 })

  await openDiagnostics(page)
  const scope = await page.locator('[data-tool-scope]').innerText()
  assert.match(scope, /已调用过的工具/)
  assert.match(scope, /不是完整清单/)
  assert.match(await page.locator('[data-tool-list="builtin"]').innerText(), /Read/)
  const observed = await page.locator('[data-tool-observed]').innerText()
  assert.match(observed, /观测于 /)
  assert.match(observed, /来源会话：运行中清单/)

  assert.match(await page.locator('[data-config-item="cli-path"]').innerText(), /\(e2e fake\)/)
  await page.locator('[data-config-jump="e2e-full"]').click()
  await page.locator('[data-plugin-detail], [data-plugin-group]').first().waitFor({ timeout: 10_000 })

  await backToTasks(page)
  await newTask(page, '工具表：完整清单')
  await send(page, '[tools-full:Read,Bash,mcp__context7__query] 看一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await openRuntime(page)
  await openTab(page, 'e2e-full')
  await openDiagnostics(page)
  await page.waitForFunction(() => /本会话带着的全部工具/.test(document.querySelector('[data-tool-scope]')?.textContent ?? ''), undefined, { timeout: 20_000 })
  assert.doesNotMatch(await page.locator('[data-tool-scope]').innerText(), /不是完整清单/)
  const builtin = await page.locator('[data-tool-list="builtin"]').innerText()
  assert.ok(builtin.includes('Read') && builtin.includes('Bash'), `内置工具：${builtin}`)
  assert.doesNotMatch(builtin, /mcp__/, 'MCP 工具分列')
  assert.match(await page.locator('[data-tool-list="mcp"]').innerText(), /mcp__context7__query/)
  assert.match(await page.locator('[data-tool-observed]').innerText(), /来源会话：工具表：完整清单/)

  await activity.getByRole('button', { name: '打开会话' }).first().click()
  await page.waitForSelector('[data-orkest-workbench]')
  await page.locator(`[data-dispatch-row="${dispatchId}"]`).waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-task-title]').innerText(), /运行中清单/, '打开对应 Room')
  assert.ok(await page.locator(`[data-dispatch-row="${dispatchId}"]`).isVisible(), '定位到该派工')
  await page.close()
})

test('AC-014 / FR-017：首屏 1 秒内用已验证结论呈现；重新检查期间按钮禁用并保留旧结论，结论同步到派工弹窗', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  await openRuntime(page)
  await recheckAll(page)
  await dsh.setControl({ probeDelayMs: { 'e2e-limited': 4000 } })
  try {
    const background = callRemote(page, 'orkestProjection/combos', { input: {} })
    await backToTasks(page)

    const t0 = Date.now()
    await page.click('[data-rail-item="runtime"]')
    await page.locator('[data-runtime-overview]').waitFor({ timeout: 10_000 })
    const firstPaint = Date.now() - t0
    assert.ok(firstPaint < 1000, `首屏 ${String(firstPaint)}ms（NFR-001：1 秒内，不等探测）`)

    await dsh.setOffline('e2e-limited', '替身：CLI 不在了')
    const button = page.locator('[data-runtime-recheck="all"]')
    await page.waitForFunction(() => document.querySelector('[data-runtime-recheck="all"]')?.hasAttribute('disabled') === false, undefined, { timeout: 30_000 })
    await button.click()
    assert.equal(await button.isDisabled(), true, '检查中不重复发起')
    assert.equal(await page.locator('[data-rt-tab="e2e-limited"]').count(), 1, '检查期间保留上一次在线页签')
    await background
    await page.locator('[data-rt-tab="e2e-limited"]').waitFor({ state: 'detached', timeout: 30_000 })

    await backToTasks(page)
    await newTask(page, '结论同步到派工弹窗')
    await page.click('[data-mention-picker]')
    await page.locator('[data-combo-account="e2e-full"]').waitFor({ timeout: 10_000 })
    assert.equal(await page.locator('[data-combo-account="e2e-limited"], [data-mention-model^="c:e2e-limited/"]').count(), 0)
    await page.keyboard.press('Escape')
  } finally {
    await dsh.setControl({ probeDelayMs: {} })
    await dsh.setOffline('e2e-limited', undefined)
  }
  await openRuntime(page)
  await recheckAll(page)
  await page.locator('[data-rt-tab="e2e-limited"]').waitFor({ timeout: 20_000 })
  await page.close()
})

test('J4 / AC-010：CLI 详情推荐档次覆盖仅写精确组合，用户改过的组合之后的协调调用不再改写', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  const combos = await callRemote<readonly { comboRef: string; executorId: string }[]>(page, 'orkestProjection/combos', { input: {} })
  const limited = combos.find(c => c.executorId === 'e2e-limited')?.comboRef ?? ''
  assert.notEqual(limited, '')

  const ask = async (goal: string): Promise<void> => {
    await newTask(page, goal)
    await send(page, '做完就停，不给建议', ['c:e2e-full'])
    const row = page.locator('[data-attention-row="member_done_no_suggestion"]')
    await row.waitFor({ timeout: 30_000 })
    await row.locator('[data-action="ask"]').click()
  }

  await dsh.setControl({ sealedRecommend: { action: 'done', reason: '这件事做完了', tiers: [{ combo_ref: limited, tier: 'economy', basis: '替身标的依据 A' }, { combo_ref: FULL, tier: 'standard', basis: '替身标的依据 B' }] } })
  await ask('档次：第一次协调')

  // 进入 e2e-limited 详情 → 推荐档次，改为「主力」（strong）
  await openRuntime(page)
  await openTab(page, 'e2e-limited')
  await page.locator('[data-rt-tier-section="e2e-limited"] button').first().click()
  const depthRow = page.locator(`[data-tier-depth-row="${limited}"]`)
  await depthRow.waitFor({ timeout: 10_000 })
  await depthRow.getByText('主力', { exact: true }).click()
  await page.waitForTimeout(300)

  await backToTasks(page)
  await dsh.setControl({ sealedRecommend: { action: 'done', reason: '又做完一件', tiers: [{ combo_ref: limited, tier: 'economy', basis: '替身又标一次' }, { combo_ref: FULL, tier: 'strong', basis: '替身改标' }] } })
  await ask('档次：第二次协调')

  let fullTier: { value: string; source: string } | undefined
  let limTier: { value: string; source: string } | undefined
  for (let i = 0; i < 60; i++) {
    const rv = await callRemote<{ executors: readonly { executorId: string; combos: readonly { comboRef: string; tier?: { value: string; source: string } }[] }[] }>(page, 'orkestProjection/runtimeView', { _input: {} })
    fullTier = rv.executors.find(e => e.executorId === 'e2e-full')?.combos.find(c => c.comboRef === FULL)?.tier
    limTier = rv.executors.find(e => e.executorId === 'e2e-limited')?.combos.find(c => c.comboRef === limited)?.tier
    if (fullTier?.value === 'strong') break
    await page.waitForTimeout(250)
  }
  assert.equal(fullTier?.value, 'strong', '未覆盖的组合随协调调用更新')
  assert.equal(limTier?.value, 'strong', '用户覆盖后的组合不被协调调用改写')
  assert.equal(limTier?.source, 'user')
  await page.close()
})

test('边界：全部离线时页面仍可打开，离线组折叠收纳、展开写明离线原因与诊断入口', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  for (const id of ['e2e-full', 'e2e-limited', 'e2e-maxed']) await dsh.setOffline(id, `${id} 未登录：请先运行 login`)
  try {
    await openRuntime(page)
    await recheckAll(page)
    await page.locator('[data-rt-offline-group]').waitFor({ timeout: 30_000 })
    if (await page.locator('[data-rt-offline-group]').getAttribute('data-expanded') === 'false') {
      await page.locator('[data-rt-offline-group] button').first().click()
    }
    for (const id of ['e2e-full', 'e2e-limited', 'e2e-maxed']) {
      await waitText(page, `[data-runtime-family-card="${id}"]`, /未登录/u, 30_000)
    }
    assert.deepEqual(await tabKeysOf(page), ['overview'], '全部离线时顶层仅剩概览页签')
  } finally {
    for (const id of ['e2e-full', 'e2e-limited', 'e2e-maxed']) await dsh.setOffline(id, undefined)
    await recheckAll(page).catch(() => undefined)
    await page.close()
  }
})

test('边界：状态未知归入待核验不计入离线也不占页签，恢复后回到在线页签', { skip: SKIP }, async () => {
  const dsh = await startDsh({ control: { probeThrows: { 'e2e-limited': '探测抖动' } } })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(dsh.url)
    await openRuntime(page)
    const pending = page.locator('[data-rt-pending-banner]')
    await pending.waitFor({ timeout: 20_000 })
    assert.match(await pending.innerText(), /e2e-limited/)
    assert.ok(!(await tabKeysOf(page)).includes('e2e-limited'), '待核验项不占顶层页签')

    await dsh.setControl({ probeThrows: {} })
    await recheckAll(page)
    await page.locator('[data-rt-tab="e2e-limited"]').waitFor({ timeout: 20_000 })
    await page.close()
  } finally {
    await browser.close()
    await dsh.stop()
  }
})

test('边界 / UX-002：无可执行 CLI 时概览显示 DeepSeek Harness 协调服务与添加 CLI 入口，不是空白', { skip: SKIP }, async () => {
  const dsh = await startDsh({ disabledRows: ['orkest-e2e-fake-executor'] })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(dsh.url)
    await openRuntime(page)
    assert.ok(await page.locator('[data-rt-add-cli]').isVisible())
    assert.ok(await page.locator('[data-rt-host-coordinator], [data-rt-empty]').first().isVisible())
    await page.close()
  } finally {
    await browser.close()
    await dsh.stop()
  }
})

test('AC-005（J1 部分）：组合已选时输入框额度与运行时同一格式', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '额度同格式')
  await mention(page, 'c:e2e-full')
  const composerQuota = (await page.locator('[data-quota]').first().innerText()).replace(/^额度\s*/u, '')
  await openRuntime(page)
  assert.match(composerQuota, /5H:22%/u)
  // F056（FR-012 / AC-014 / T031）：运行时概览与派工框统一展示「已用 22%」。
  assert.match(await page.locator('[data-runtime-account-overview="e2e-full"] [data-quota]').innerText(), /5H 已用 22%/u)
  await page.close()
})

// ---- F041 T022：dsh 原生成员可用态（打开原生成员行，路由 → 脚本化 provider） ----

const llm = SKIP === undefined ? await startFakeLlm() : undefined
after(() => llm?.close())
const nativeEnv = useEnv({ dshNative: true, nativeRoute: fakeRoute(llm?.baseURL ?? 'http://127.0.0.1:9/v1') })

test('F041 T022 / AC-008：可用态——DeepSeek Harness 原生 tab 在线 · dsh 版本、接入方式 dsh ACP（私有 profile）、能力位按探测', { skip: SKIP }, async () => {
  const page = await nativeEnv.current.open()
  await openRuntime(page)
  await openTab(page, 'dsh-native')
  await openDiagnostics(page)
  const native = page.locator('[data-adapter-page="dsh-native"][data-native-state="available"]')
  await native.waitFor({ timeout: 30_000 })
  assert.ok((await native.locator('[data-native-status]').innerText()).startsWith(`在线 · dsh ${PINNED_DSH}`), '原生 tab 写钉住的 dsh 版本')
  assert.match(await native.locator('[data-native-access]').innerText(), /dsh ACP（私有 profile）/u)
  const caps = native.locator('[data-cap-row], [data-cap-cell]')
  assert.equal(await caps.count(), 11)
  assert.equal(await native.locator('[data-cap-row="steer_followup"]').getAttribute('data-cap-value'), 'false')
  assert.equal(await native.locator('[data-cap-row="stop"]').getAttribute('data-cap-value'), 'true')
  await native.getByRole('button', { name: '去宿主设置 →' }).first().click()
  await page.locator('[role="dialog"][data-shortcut-modal="settings"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[role="menu"]').count(), 0, '账号菜单已收起')
  await page.close()
})

test('F041 T022 / AC-001 / AC-002：可用态计数同源——派工菜单可选数 = 组合目录数，含原生成员组合（同名模型按 provider 区分）', { skip: SKIP }, async () => {
  const page = await nativeEnv.current.open()
  await newTask(page, '原生可用：菜单与计数')
  const menu = await menuCombosOf(page)
  assert.ok(menu.includes('c:dsh-native//fake-e2e%2Ffake-model/'), `菜单有原生成员组合：${menu.join(', ')}`)
  assert.ok(menu.includes('c:dsh-native//fake-e2e%2Ffake-model/high'), '深度子菜单的叶子可选')
  const combos = await callRemote<readonly { comboRef: string }[]>(page, 'orkestProjection/combos', { input: { reuseLast: true } })
  assert.equal(menu.filter(k => k.startsWith('c:dsh-native/')).length, combos.filter(c => c.comboRef.startsWith('dsh-native/')).length, '原生成员组合在菜单与组合目录同数')
  await page.close()
})
