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
import { backToTasks, cellOf, countOf, expandComboGroups, menuCombosOf, openDiagnostics, openRuntime, openTab, recheckAll, tabKeysOf, waitComboRow, waitText } from './support/runtime.ts'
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

test('AC-001：竖栏「运行时」可用，左栏一行本机，「添加机器」置灰写后续版本开放；tab 依次为 概览 → dsh 原生 → 已装执行器，未装的没有 tab', { skip: SKIP }, async () => {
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
  assert.equal(await machines.locator('[data-rt-dot="online"]').count(), 1, '在线（基线 VS-27：绿色信号点）')
  const add = page.locator('[data-later="add-machine"]')
  assert.equal(await add.getAttribute('aria-disabled'), 'true')
  assert.match(await add.getAttribute('title') ?? '', /添加机器.*后续版本开放/, '置灰的「＋」，说明在悬停里（BUG-20261109003）')

  await page.locator('[data-rt-tab="codex"]').waitFor({ timeout: 10_000 })
  const keys = await tabKeysOf(page)
  assert.deepEqual(keys, ['overview', 'dsh-native', 'e2e-full', 'e2e-limited', 'e2e-maxed', 'codex', 'claude-code'], 'tab 顺序：概览 → dsh 原生 → 注册顺序 → 已安装未加载')
  for (const absent of ['opencode', 'zcode']) assert.ok(!keys.includes(absent), `未安装的 ${absent} 没有 tab`)
  assert.equal(await page.locator('[data-rt-tab="e2e-full"] [data-rt-dot="online"]').count(), 1, '已启用的 tab 显示实际在线状态')
  await page.close()
})

test('AC-001 / FR-002：已安装但停用的执行器 tab 仍在、带状态点，内容写明原因并给去启用入口', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  const tab = page.locator('[data-rt-tab="codex"]')
  assert.equal(await tab.getAttribute('data-rt-tab-state'), 'disabled')
  assert.equal(await tab.locator('[data-rt-dot]').count(), 1, '带状态点')
  assert.match(await page.locator('[data-runtime-adapter-row="codex"]').innerText(), /已停用/, '适配器表同样列出它')
  await openTab(page, 'codex')
  assert.equal(await page.locator('[data-adapter-off-why]').innerText(), 'Codex 执行器已停用——它的执行组合当前不可派工')
  const unavailable = page.locator('[data-rt-tab="claude-code"]')
  assert.equal(await unavailable.getAttribute('data-rt-tab-state'), 'unavailable', '已装但不可用：tab 保留')
  assert.equal(await unavailable.locator('[data-rt-dot]').count(), 1)
  await openTab(page, 'claude-code')
  assert.match(await page.locator('[data-adapter-off-why]').innerText(), /Claude Code 执行器.*它的执行组合当前不可派工/)
  assert.equal(await page.locator('[data-adapter-enable="claude-code"]').count(), 1)
  await openTab(page, 'codex')
  await page.locator('[data-adapter-enable="codex"]').click()
  // 去启用：F013 T024 起直达 dsh 插件面板（经 pluginNavigation 打开该执行器的包；本用例的执行器行经 --patch 插入、不是 bundle 层，
  // 面板停在列表页），不再打开设置壳。
  await page.locator('[data-plugin-detail], [data-plugin-group]').first().waitFor({ timeout: 10_000 })
  assert.equal(await page.getByRole('dialog').count(), 0, '不再打开设置壳')
  await page.close()
})

test('AC-002：概览展示机器、CLI 与账号，派工框可查看额度读数', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  await page.locator('[data-rt-tab="codex"]').waitFor({ timeout: 10_000 })
  const tabs = (await tabKeysOf(page)).filter(key => key !== 'overview')
  assert.deepEqual(await page.locator('[data-runtime-adapter-row]').evaluateAll(rows => rows.map(row => row.getAttribute('data-runtime-adapter-row'))),
    ['e2e-full', 'e2e-limited', 'e2e-maxed', 'dsh-native', 'codex', 'claude-code'], '在线 CLI 账号优先，随后是内置载体与不可用项')
  assert.equal(await page.locator('[data-runtime-adapter-row]').count(), tabs.length)
  assert.equal(await page.locator('[data-runtime-machine-count]').innerText(), '1 台在线')
  for (const name of ['管理执行主机', '暂停派工', '添加 CLI']) {
    assert.ok(await page.getByRole('button', { name, exact: true }).isDisabled())
  }
  assert.equal(await page.locator('[data-runtime-head] [data-runtime-recheck="all"]').innerText(), '重新检查')
  // F056（FR-012 / AC-014 / T031）：额度窗口口径统一为「已用 N%」（不再折算「剩余」）。
  const window = page.locator('[data-runtime-account-overview="e2e-full"] .quota-row').first()
  assert.equal(await window.locator('.quota-label').innerText(), '5H 已用')
  assert.equal(await window.locator('.quota-pct').innerText(), '22%')
  assert.equal(await window.locator('.quota-meter span').evaluate(el => (el as HTMLElement).style.width), '22%')
  assert.equal(await page.locator('[data-runtime-account-overview="e2e-maxed"] .quota-pct').first().innerText(), '100%')
  assert.equal(await page.locator('[data-runtime-ratings]').getAttribute('open'), null)
  assert.equal(await page.locator('[data-runtime-machine-diagnostics]').getAttribute('open'), null)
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
  await page.locator('[data-rt-tab="codex"]').waitFor({ timeout: 10_000 })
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

test('AC-008 / FR-009：dsh 原生 tab 恒在线、没有 CLI 字段；写明只作协调载体，其组合不进可用组合与派工菜单；能力位照列 11 位', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '原生：菜单')
  const menu = await menuCombosOf(page)
  await openRuntime(page)
  await openTab(page, 'dsh-native')
  await openDiagnostics(page)
  const native = page.locator('[data-adapter-page="dsh-native"]')
  assert.equal(await native.getAttribute('data-adapter-kind'), 'dsh')
  const text = await native.innerText()
  assert.match(text, /状态\s*在线/)
  assert.equal(await native.locator('[data-rt-dot="online"]').count(), 1, '恒在线')
  assert.match(await native.locator('[data-native-role]').innerText(), /只作协调载体、不接成员派工/)
  assert.match(text, /设置 › 模型/, '模型与密钥的只读摘要与跳转')
  // F046 T012：CLI 类的登录入口有两种锚点——codex / Claude Code 是「在终端登录」（data-login-terminal），OpenCode 仍是 data-login-command
  for (const anchor of ['[data-login-command]', '[data-login-terminal]', '[data-config-item="cli-path"]', '[data-version-warning]', '[data-runtime-table="members"]']) {
    assert.equal(await native.locator(anchor).count(), 0, `没有 CLI 字段：${anchor}`)
  }
  const rows = native.locator('[data-runtime-combo-row]')
  assert.ok(await rows.count() >= 1, '列出可作协调载体的模型')
  for (const ref of await rows.evaluateAll(els => els.map(e => e.getAttribute('data-runtime-combo-row') ?? ''))) {
    assert.ok(!menu.some(k => k.includes(ref)), `协调载体 ${ref} 不出现在派工组合菜单`)
  }
  assert.equal(await native.locator('[data-cap-row], [data-cap-cell]').count(), 11, '能力位照列 11 位')
  await page.close()
})

test('AC-009 / FR-010 / FR-011 / FR-012：运行中清单只读、计数同步、能打开 Room；工具表口径与未观测事实；生效配置只读与跳转', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openRuntime(page)
  await openTab(page, 'e2e-maxed')
  await openDiagnostics(page)
  assert.match(await page.locator('[data-tool-scope]').innerText(), /尚未观测 · 本次启动后还没有该执行器的成员会话/)
  assert.equal(await page.locator('[data-runtime-empty="inflight"]').innerText(), '当前没有运行中的执行')
  await backToTasks(page)

  await newTask(page, '运行中清单')
  await send(page, '先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await send(page, '[hold] 做着', ['p:'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  const dispatchId = await page.locator('[data-dispatch-row][data-observed="running"]').getAttribute('data-dispatch-row') ?? ''

  await openRuntime(page)
  await page.locator('[data-runtime-machine-diagnostics]:not([open]) > summary').click()
  await page.waitForFunction(() => Number(document.querySelector('[data-runtime-count="inflight"]')?.textContent) > 0)
  const inFlightCount = await countOf(page, 'inflight')
  let rowsTotal = 0
  for (const id of ['e2e-maxed', 'e2e-limited', 'e2e-full']) {
    await openTab(page, id)
    rowsTotal += await page.locator('[data-runtime-table="inflight"] [data-runtime-inflight-row]').count()
  }
  assert.equal(rowsTotal, inFlightCount, '机器诊断在飞数与各 CLI 的运行中清单一致')
  await openDiagnostics(page)
  const inflight = page.locator('[data-runtime-table="inflight"] [data-runtime-inflight-row]')
  assert.equal(await inflight.count(), 1, '只有这一条')
  assert.match(await inflight.innerText(), /运行中清单/)
  const page_ = page.locator('[data-adapter-page="e2e-full"]')
  assert.equal(await page_.getByRole('button', { name: /停止|干预/ }).count(), 0, '运行时页不提供停止或干预入口')

  const scope = await page.locator('[data-tool-scope]').innerText()
  assert.match(scope, /已调用过的工具/)
  assert.match(scope, /不是完整清单/)
  assert.match(await page.locator('[data-tool-list="builtin"]').innerText(), /Read/)
  const observed = await page.locator('[data-tool-observed]').innerText()
  assert.match(observed, /观测于 /)
  assert.match(observed, /来源会话：运行中清单/)

  assert.match(await page.locator('[data-config-item="cli-path"]').innerText(), /\(e2e fake\)/)
  assert.equal(await page_.locator('input, textarea').count(), 0, '生效配置只读：运行时页没有可编辑的配置项')
  await page.locator('[data-config-jump="e2e-full"]').click()
  // 去配置：F013 T024 起直达 dsh 插件面板（替身执行器退回执行器共享层的包）。
  await page.locator('[data-plugin-detail], [data-plugin-group]').first().waitFor({ timeout: 10_000 })

  // 两种口径：CLI 在会话启动时报告完整清单的（Claude 的 init 帧）列「本会话带着的全部工具」，内置与 MCP 分列。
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
  await openTab(page, 'e2e-full')
  await openDiagnostics(page)

  await inflight.click()
  await page.waitForSelector('[data-orkest-workbench]')
  await page.locator(`[data-dispatch-row="${dispatchId}"]`).waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-task-title]').innerText(), /运行中清单/, '打开对应 Room')
  assert.ok(await page.locator(`[data-dispatch-row="${dispatchId}"]`).isVisible(), '定位到该派工')
  await page.close()
})

test('AC-014 / FR-017：首屏 1 秒内用已验证结论呈现；重新检查期间显示「检查中」并保留旧结论，结论同步到派工弹窗', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  await openRuntime(page)
  await recheckAll(page)
  await dsh.setControl({ probeDelayMs: { 'e2e-limited': 4000 } })
  try {
    // BUG-20261121001：设离线之前先起一次普通后台探测（任务面载入时的 `combos` 同一路径），它跨过之后的「设离线」——
    // 结论须是发起时的「在线」，检查期间界面保留的仍是在线；替身在延时之后才读离线时这里必红。
    const background = callRemote(page, 'orkestProjection/combos', { input: {} })
    await backToTasks(page)

    const t0 = Date.now()
    await page.click('[data-rail-item="runtime"]')
    await page.locator('[data-runtime-table="adapters"]').waitFor({ timeout: 10_000 })
    const firstPaint = Date.now() - t0
    assert.ok(firstPaint < 1000, `首屏 ${String(firstPaint)}ms（NFR-001：1 秒内，不等探测）`)

    await dsh.setOffline('e2e-limited', '替身：CLI 不在了')
    const button = page.locator('[data-runtime-recheck="all"]')
    await page.waitForFunction(() => document.querySelector('[data-runtime-recheck="all"]')?.hasAttribute('disabled') === false, undefined, { timeout: 30_000 })
    await button.click()
    await page.locator('[data-runtime-checking]').waitFor({ timeout: 5_000 })
    assert.match(await page.locator('[data-runtime-checking]').innerText(), /检查中/)
    assert.equal(await button.isDisabled(), true, '检查中不重复发起')
    assert.equal(await page.locator('[data-runtime-adapter-row="e2e-limited"] [data-rt-status]').getAttribute('data-rt-status'), 'online', '检查期间保留上一次结论')
    await background
    await waitText(page, '[data-runtime-adapter-row="e2e-limited"]', /离线/, 30_000)
    await page.locator('[data-runtime-checking]').waitFor({ state: 'detached', timeout: 10_000 })

    await backToTasks(page)
    await newTask(page, '结论同步到派工弹窗')
    await page.click('[data-mention-picker]')
    await page.locator('[data-combo-account="e2e-full"]').waitFor({ timeout: 10_000 })
    assert.equal(await page.locator('[data-combo-account="e2e-limited"], [data-mention-model^="c:e2e-limited/"]').count(), 0)
    await page.keyboard.press('Escape')
  } finally {
    // BUG-20261121001：失败也要复原替身，否则延时与离线漏进后续用例（J4 曾因此连带失败）。
    await dsh.setControl({ probeDelayMs: {} })
    await dsh.setOffline('e2e-limited', undefined)
  }
  await openRuntime(page)
  await recheckAll(page)
  await waitText(page, '[data-runtime-adapter-row="e2e-limited"]', /在线/)
  await page.close()
})

test('J4 / AC-010：档次与来源呈现、未标写「未标」、悬停看依据；用户改过的组合之后的协调调用不再改写', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  await openRuntime(page)
  await waitComboRow(page, '[data-runtime-combo-row^="e2e-limited/"]') // F048：组合表按模型折叠，按组合定位前先展开
  const limited = await page.locator('[data-runtime-combo-row^="e2e-limited/"]').first().getAttribute('data-runtime-combo-row') ?? ''
  assert.notEqual(limited, '')
  const tierOf = (ref: string): import('playwright').Locator => page.locator(`[data-runtime-table="combos-all"] [data-runtime-combo-row="${ref}"] [data-combo-tier]`)
  const maxedRow = await page.locator('[data-runtime-combo-row^="e2e-maxed/"]').first().getAttribute('data-runtime-combo-row') ?? ''
  assert.match(await tierOf(maxedRow).innerText(), /未评级/, '未评级仍可派工')
  await backToTasks(page)

  const ask = async (goal: string): Promise<void> => {
    await newTask(page, goal)
    await send(page, '做完就停，不给建议', ['c:e2e-full'])
    const row = page.locator('[data-attention-row="member_done_no_suggestion"]')
    await row.waitFor({ timeout: 30_000 })
    await row.locator('[data-action="ask"]').click()
  }

  await dsh.setControl({ sealedRecommend: { action: 'done', reason: '这件事做完了', tiers: [{ combo_ref: limited, tier: 'economy', basis: '替身标的依据 A' }, { combo_ref: FULL, tier: 'standard', basis: '替身标的依据 B' }] } })
  await ask('档次：第一次协调')
  await openRuntime(page)
  await recheckAll(page)
  await expandComboGroups(page)
  await page.waitForFunction(ref => document.querySelector(`[data-runtime-table="combos-all"] [data-runtime-combo-row="${ref}"] [data-combo-tier]`)?.textContent?.includes('economy（自动）') === true, limited, { timeout: 30_000 })
  assert.match(await tierOf(limited).getAttribute('title') ?? '', /替身标的依据 A/, '悬停可见依据')

  await page.locator(`[data-runtime-table="combos-all"] [data-combo-tier-menu="${limited}"]`).click()
  await page.locator('[data-combo-tier-option="strong"]').click()
  await page.waitForFunction(ref => document.querySelector(`[data-runtime-table="combos-all"] [data-runtime-combo-row="${ref}"] [data-combo-tier]`)?.textContent?.includes('strong（你改）') === true, limited, { timeout: 5_000 })

  await openTab(page, 'e2e-limited')
  await openDiagnostics(page)
  await expandComboGroups(page)
  assert.match(await page.locator(`[data-runtime-table="combos-e2e-limited"] [data-runtime-combo-row="${limited}"] [data-combo-tier]`).innerText(), /strong（你改）/, 'adapter 页与概览同一事实')
  await openTab(page, 'overview')
  await backToTasks(page)

  await dsh.setControl({ sealedRecommend: { action: 'done', reason: '又做完一件', tiers: [{ combo_ref: limited, tier: 'economy', basis: '替身又标一次' }, { combo_ref: FULL, tier: 'strong', basis: '替身改标' }] } })
  await ask('档次：第二次协调')
  await openRuntime(page)
  await recheckAll(page)
  await expandComboGroups(page)
  // FULL 没被用户改过：它变成 strong（自动）即证明这次协调调用确实标了档次。
  await page.waitForFunction(ref => document.querySelector(`[data-runtime-table="combos-all"] [data-runtime-combo-row="${ref}"] [data-combo-tier]`)?.textContent?.includes('strong（自动）') === true, FULL, { timeout: 30_000 })
  assert.match(await tierOf(limited).innerText(), /strong（你改）/, '用户覆盖后协调调用不改写')
  assert.match(await tierOf(limited).getAttribute('title') ?? '', /用户指定/)
  await page.close()
})

test('边界：全部离线时页面仍可打开，写明离线原因与「没有可派工的执行器」，可用组合 0；组合不可派工并带原因', { skip: SKIP }, async () => {
  const dsh = env.current.dsh
  const page = await env.current.open()
  for (const id of ['e2e-full', 'e2e-limited', 'e2e-maxed']) await dsh.setOffline(id, `${id} 未登录：请先运行 login`)
  try {
    await openRuntime(page)
    await recheckAll(page)
    for (const id of ['e2e-full', 'e2e-limited', 'e2e-maxed']) {
      const row = page.locator(`[data-runtime-adapter-row="${id}"]`)
      await row.locator('[data-rt-status="offline"]').waitFor({ timeout: 30_000 })
      assert.match(await row.innerText(), /未登录/, '离线原因在账号读数处可见')
    }
    // F048 FR-002：离线原因只在状态处出现一次——组合胶囊只写「不可派工 · 执行器离线」，原因全文进悬停
    await expandComboGroups(page)
    const blockedRows = await page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-state="blocked"]').all()
    assert.ok(blockedRows.length >= 1, '前提：三个执行器离线后组合表里有不可派工的行（否则下面的循环空过，F048-CODE-004）')
    for (const row of blockedRows) {
      assert.match(await row.innerText(), /不可派工 · 执行器离线/)
      assert.doesNotMatch(await row.innerText(), /未登录/)
      assert.match(await row.locator('[data-combo-blocked]').getAttribute('title') ?? '', /执行器离线：.*未登录/s)
    }
    assert.equal(await page.locator('[data-runtime-combo-state="dispatchable"]').count(), 0)
    await openTab(page, 'e2e-limited')
    await openDiagnostics(page)
    assert.match(await page.locator('[data-runtime-offline-why]').innerText(), /e2e-limited 未登录/)
    await openTab(page, 'overview')
    assert.equal(await page.locator('[data-runtime-adapter-row="e2e-limited"] [data-rt-status="offline"]').count(), 1)
  } finally {
    for (const id of ['e2e-full', 'e2e-limited', 'e2e-maxed']) await dsh.setOffline(id, undefined)
    await recheckAll(page).catch(() => undefined)
    await page.close()
  }
})

test('边界：状态未知写「状态未知：<原因>」，不写成离线；后来探测恢复即可派工，再抖动也不把组合判为不可派工（F033 FR-016）', { skip: SKIP }, async () => {
  const dsh = await startDsh({ control: { probeThrows: { 'e2e-limited': '探测抖动' } } })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(dsh.url)
    await openRuntime(page)
    const row = page.locator('[data-runtime-adapter-row="e2e-limited"]')
    await row.locator('[data-rt-status="unknown"]').waitFor({ timeout: 20_000 })
    const pending = page.locator('[data-group-section="pending"]')
    await pending.getByRole('button', { name: '查看' }).click()
    assert.match(await pending.innerText(), /e2e-limited.*状态未知/u)
    await pending.getByRole('button', { name: '收起' }).click()
    const status = await row.locator('[data-rt-status]').innerText()
    assert.match(status, /^状态未知：.*探测抖动/)
    assert.doesNotMatch(status, /离线/)
    assert.equal(await row.locator('[data-quota]').getAttribute('data-quota'), 'unknown')
    await expandComboGroups(page)
    assert.equal(await page.locator('[data-runtime-combo-row^="e2e-limited/"][data-runtime-combo-state="blocked"]').count(), 0, '没有把它的组合列成不可派工')
    await openTab(page, 'e2e-limited')
    await openDiagnostics(page)
    assert.match(await page.locator('[data-adapter-page="e2e-limited"] [data-rt-status]').first().innerText(), /状态未知/)
    assert.equal(await page.locator('[data-caps-table="e2e-limited"] [data-cap-row="stop"]').getAttribute('data-cap-value'), 'unknown', '没探测结论的位不写成 ✗')
    await openTab(page, 'overview')

    await dsh.setControl({ probeThrows: {} })
    await recheckAll(page)
    await waitComboRow(page, '[data-runtime-combo-row^="e2e-limited/"][data-runtime-combo-state="dispatchable"]', 20_000)

    await dsh.setControl({ probeThrows: { 'e2e-limited': '探测又抖动' } })
    await recheckAll(page)
    await expandComboGroups(page)
    assert.equal(await page.locator('[data-runtime-combo-row^="e2e-limited/"][data-runtime-combo-state="blocked"]').count(), 0, '上次在线、这次探测没结论：组合不判为不可派工')
    assert.ok(await page.locator('[data-runtime-combo-row^="e2e-limited/"][data-runtime-combo-state="dispatchable"]').count() >= 1)
    await page.close()
  } finally {
    await browser.close()
    await dsh.stop()
  }
})

test('边界 / UX-002：一个执行器都没装时概览显示 dsh 原生与「没有可派工的执行器」及去安装的入口，不是空白', { skip: SKIP }, async () => {
  const dsh = await startDsh({ disabledRows: ['orkest-e2e-fake-executor'] })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(dsh.url)
    await openRuntime(page)
    assert.deepEqual(await tabKeysOf(page), ['overview', 'dsh-native'])
    assert.equal(await countOf(page, 'adapters'), 1, '适配器数只有 dsh 原生')
      const empty = page.locator('[data-runtime-empty="executors"]')
    assert.match(await empty.innerText(), /还没有配置 CLI 执行器/)
    // spec「边界场景」：「及去安装的入口」——要能点，只写一句话不算入口。
    assert.ok(await empty.locator('button, a').count() >= 1, `去安装的入口可点：${await empty.innerHTML()}`)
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

test('F041 T022 / AC-008：可用态——原生 tab 在线 · dsh 版本、接入方式 dsh ACP（私有 profile）、能力位按探测；成员组合可派工，不再标「仅协调」', { skip: SKIP }, async () => {
  const page = await nativeEnv.current.open()
  await openRuntime(page)
  await openTab(page, 'dsh-native')
  await openDiagnostics(page)
  const native = page.locator('[data-adapter-page="dsh-native"][data-native-state="available"]')
  await native.waitFor({ timeout: 30_000 })
  assert.ok((await native.locator('[data-native-status]').innerText()).startsWith(`在线 · dsh ${PINNED_DSH}`), '原生 tab 写钉住的 dsh 版本')
  assert.equal(await native.locator('[data-rt-dot="online"]').count() >= 1, true)
  assert.match(await native.locator('[data-native-access]').innerText(), /dsh ACP（私有 profile）/u)
  assert.equal(await native.locator('[data-native-role]').count() === 0 || !/只作协调载体、不接成员派工/u.test(await native.locator('[data-native-role]').innerText()), true, '可用态不写「只作协调载体」')
  const caps = native.locator('[data-cap-row], [data-cap-cell]')
  assert.equal(await caps.count(), 11)
  assert.equal(await native.locator('[data-cap-row="steer_followup"]').getAttribute('data-cap-value'), 'false')
  assert.equal(await native.locator('[data-cap-row="stop"]').getAttribute('data-cap-value'), 'true')
  const memberRow = native.locator('[data-runtime-combo-row="dsh-native//fake-e2e%2Ffake-model/"]')
  await expandComboGroups(page)
  await memberRow.waitFor({ timeout: 10_000 })
  assert.equal(await memberRow.getAttribute('data-runtime-combo-state'), 'dispatchable')
  assert.doesNotMatch(await memberRow.innerText(), /仅协调/u)
  assert.match(await memberRow.innerText(), /fake-e2e · fake-model/u)
  assert.match(await native.innerText(), /同时可作协调载体/u)
  // 「默认协调载体」写来源（没设 Orkest 设置 → dsh 缺省模型）。
  assert.equal(await native.locator('[data-native-carrier-source]').getAttribute('data-native-carrier-source'), 'dsh')
  // 「模型与密钥 · 去配置」打开 dsh 设置弹窗（F052 T060：0.2.2 的竖栏设置入口先弹账号菜单，产品要再点菜单里的「设置」）。
  await native.getByRole('button', { name: '去配置 →' }).first().click()
  await page.locator('[role="dialog"][data-shortcut-modal="settings"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[role="menu"]').count(), 0, '账号菜单已收起')
  await page.close()
})

test('F041 T022 / AC-001 / AC-002：可用态计数同源——派工菜单可选数 = 可用组合数 = 组合表可派工行数，含原生成员组合（同名模型按 provider 区分）', { skip: SKIP }, async () => {
  const page = await nativeEnv.current.open()
  await newTask(page, '原生可用：菜单与计数')
  const menu = await menuCombosOf(page)
  assert.ok(menu.includes('c:dsh-native//fake-e2e%2Ffake-model/'), `菜单有原生成员组合：${menu.join(', ')}`)
  assert.ok(menu.includes('c:dsh-native//fake-e2e%2Ffake-model/high'), '深度子菜单的叶子可选')
  await openRuntime(page)
  await waitComboRow(page, '[data-runtime-combo-row^="dsh-native/"][data-runtime-combo-state="dispatchable"]') // F048：先展开再按组合计
  const dispatchable = await page.locator('[data-runtime-combo-state="dispatchable"]').count()
  assert.equal(await countOf(page, 'combos'), dispatchable, '可用组合数 = 组合表可派工行数')
  assert.equal(menu.length, dispatchable, '可用组合数 = 派工菜单可选数')
  const nativeRows = await page.locator('[data-runtime-combo-row^="dsh-native/"][data-runtime-combo-state="dispatchable"]').count()
  assert.equal(menu.filter(k => k.startsWith('c:dsh-native/')).length, nativeRows, '原生成员组合在菜单与组合表里同数')
  await page.close()
})
