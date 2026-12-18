/**
 * F016 T033 [E2E] 验收主路径（`AC-009`, `AC-014`, `AC-016`）：真实 dsh（隔离 `DSH_HOME`、随机端口）+ 真实 Core + `@qiaozhi/orkest-evidence` 行 + 替身执行器。
 * 1. 任务头「验收」动作打开验收视图（空态）；
 * 2. 两条主张 → 实现（e2e-full）→ 冷启动检视（e2e-limited，按 `<id>@<rev>` 报 A 通过、交一条 Finding）→ A ✓、B ⚠，三卡 1 / 0 / 1，
 *    检视证据行带「这次给了它什么」、视图不出现独立性档位字样，Finding 列出；概览「验收 1/2 已独立验证」（facet）；
 *    Finding「交给实现成员」→ 草稿「附 1 条 Finding」只读条 → 移除后发送：派工不带 Finding、Finding 仍是草稿（F016-CODE-026）；
 * 3. 「发起检视」在 Room 出推荐卡，指令冻结 `<id>@<rev>` 与文本；
 * 4. 「验收通过」二次确认 → 验收区显示结论，Room 出验收结论事件行（来自 Core 上报，不是消息）。
 * 另一条：两个「开发」实例都在等检视时，输入框直接派检视须选归属，未选点发送只提示、不发派工（F016-CODE-026）。
 * 再一条：「发起检视」的待复检勾选——勾选后其中一条被关闭，摘要只数仍算数的、载荷不带它，点按后复位（F016-CODE-064）。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:evidence && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 node --test e2e/evidence-acceptance.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { fillRecommendation, SKIP, useEnv } from './support/orkest.ts'
import { createClaim, FULL, LIMITED, openTask, sendVia, waitTerminal } from './support/evidence.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const env = useEnv({ evidence: true })

interface DispatchWire { readonly dispatch_id: string; readonly state: string; readonly origin?: string; readonly finding_brief?: { readonly ids: readonly string[] } }

test('输入框「归入」：两个开发实例都在等检视时直接派检视须选归属，未选不能发送（UX-008 / IR-008，F016-CODE-026）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task, room } = await createTaskDirect(page, 'F016 归入须选')
  // 两次实现各自交接给检视 → 两个「开发」实例的下一节点都是检视（第二次实现时第一个实例已在等检视，不是候选 → 新开）。
  const a = await sendVia(page, room.room_id, { body: '实现 A [handoff:e2e-limited:verify]', comboRef: FULL, mode: 'implement' })
  await waitTerminal(page, room.room_id, a)
  const b = await sendVia(page, room.room_id, { body: '实现 B [handoff:e2e-limited:verify]', comboRef: LIMITED, mode: 'implement' })
  await waitTerminal(page, room.room_id, b)
  // 交接落下的推荐会占住输入框（带推荐关联时不须选归属）：先全部拒绝。
  for (let i = 0; i < 50; i++) {
    const rv = await callRemote<{ dispatches: readonly DispatchWire[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
    const pending = rv.dispatches.filter(d => d.state === 'proposed')
    if (pending.length === 0 && i > 0) break
    for (const d of pending) await callRemote(page, 'orkestCoordinator/reject', { input: { dispatchId: d.dispatch_id } })
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  await openTask(page, task.task_id)
  const before = (await callRemote<{ dispatches: readonly DispatchWire[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })).dispatches.length
  await page.fill('[data-orkest-composer-input]', '检视一下')
  await page.click('[data-context-settings]')
  await page.click('[data-mode-option="verify"] input')
  await page.click('[data-dispatch-panel-close]')
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
  const pick = page.locator('[data-instance-pick]')
  await pick.waitFor({ timeout: 10_000 })
  const choices = pick.locator('[data-instance-option]:not([data-instance-option="new"])')
  assert.equal(await choices.count(), 2)
  const labels = await choices.allTextContents()
  assert.ok(labels.some(label => label.includes('实现 A')) && labels.some(label => label.includes('实现 B')), '同名实例按最近工作区分')
  await page.locator('[data-instance-pick-hint]').waitFor()
  await page.click('[data-send-key="send"]')
  await page.locator('[data-rejection="combo_instance_required"]').waitFor({ timeout: 5_000 })
  const after = (await callRemote<{ dispatches: readonly DispatchWire[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })).dispatches.length
  assert.equal(after, before, '未选归属：没有发出派工')
  await page.setViewportSize({ width: 390, height: 844 })
  await choices.first().locator('input').check()
  assert.ok(await choices.evaluateAll(options => options.every(option => {
    const box = option.getBoundingClientRect()
    return box.width > 0 && box.left >= 0 && box.right <= window.innerWidth && option.scrollWidth <= option.clientWidth
  })), '窄窗下同名实例可见且无需横滚')
  await page.locator('[data-instance-pick-hint]').waitFor({ state: 'detached', timeout: 5_000 })
  await page.close()
})

test('「发起检视」的待复检勾选：过期勾选不计数、不进载荷，点按后复位（UX-005，F016-CODE-064）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task, room } = await createTaskDirect(page, 'F016 待复检勾选')
  await createClaim(page, task.task_id, '登录失败三次锁定账号')
  const impl = await sendVia(page, room.room_id, { body: '实现锁定', comboRef: FULL, mode: 'implement' })
  await waitTerminal(page, room.room_id, impl)
  const review = await sendVia(page, room.room_id, { body: '检视 [finding:计数丢失] [finding:未写日志]', comboRef: LIMITED, mode: 'verify', subjectDispatchId: impl })
  await waitTerminal(page, room.room_id, review)
  type Item = { id: string; body: string; state: string }
  const itemsOf = async () => (await callRemote<{ findings?: readonly { items: readonly Item[] }[] }>(page, 'orkestEvidence/view', { input: { taskId: task.task_id } })).findings?.flatMap(g => g.items) ?? []
  const roomView = async () => (await callRemote<{ dispatches: readonly (DispatchWire & { instruction?: string })[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })).dispatches
  let found: readonly Item[] = []
  for (let i = 0; i < 50 && found.length < 2; i++) {
    found = (await itemsOf()).filter(f => f.body === '计数丢失' || f.body === '未写日志')
    if (found.length < 2) await new Promise(resolve => setTimeout(resolve, 200))
  }
  const lost = found.find(f => f.body === '计数丢失')?.id
  const nolog = found.find(f => f.body === '未写日志')?.id
  assert.ok(lost !== undefined && nolog !== undefined, `检视留下两条 Finding：${JSON.stringify(found)}`)

  await openTask(page, task.task_id)
  await page.locator('[data-tab="acceptance"]').click()
  const view = page.locator('[data-plugin-view="acceptance"][data-plugin-state="available"]')
  // 两条一起交给实现成员并确认 → 已发送（待复检的候选）。
  for (const id of [lost, nolog]) await view.locator(`[data-finding="${id}"] input[type="checkbox"]`).check()
  await view.getByRole('button', { name: /交给实现成员/u }).click()
  let rec: DispatchWire | undefined
  for (let i = 0; i < 50 && rec === undefined; i++) {
    rec = (await roomView()).find(d => d.state === 'proposed' && d.finding_brief !== undefined)
    if (rec === undefined) await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.ok(rec !== undefined, '整批交回落下带 finding_brief 的推荐')
  await page.locator('[data-tab="room"]').click()
  await fillRecommendation(page, rec.dispatch_id)
  await page.locator(`[data-draft-note="${rec.dispatch_id}"] [data-draft-finding-brief="2"]`).waitFor({ timeout: 10_000 })
  await page.click('[data-send-key="send"]')
  for (let i = 0; i < 100; i++) {
    const states = (await itemsOf()).filter(f => f.id === lost || f.id === nolog).map(f => f.state)
    if (states.length === 2 && states.every(s => s === 'sent')) break
    assert.ok(i < 99, `确认后两条 Finding 应为已发送：${JSON.stringify(states)}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  await waitTerminal(page, room.room_id, rec.dispatch_id)

  await page.locator('[data-tab="acceptance"]').click()
  const picker = view.locator('[data-recheck-picker]')
  const summary = picker.locator('[data-recheck-summary]')
  await summary.filter({ hasText: '（0/2）' }).waitFor({ timeout: 15_000 })
  await summary.click()
  for (const id of [lost, nolog]) await picker.locator(`[data-recheck-candidate="${id}"] input`).check()
  await summary.filter({ hasText: '（2/2）' }).waitFor({ timeout: 5_000 })
  // 勾选之后其中一条被关闭：它退出候选，摘要只数仍算数的（旧实现显示 2/1）。
  const row = view.locator(`[data-finding="${lost}"]`)
  await row.getByRole('button', { name: '展开' }).click()
  await row.getByRole('button', { name: '标记已解决' }).click()
  await view.locator(`[data-finding="${lost}"][data-finding-state="resolved"]`).waitFor({ timeout: 15_000 })
  await summary.filter({ hasText: '（1/1）' }).waitFor({ timeout: 10_000 })
  assert.equal(await picker.getAttribute('data-recheck-picked'), '1')

  const before = new Set((await roomView()).map(d => d.dispatch_id))
  await view.locator('[data-start-review]').click()
  let proposed: DispatchWire | undefined
  for (let i = 0; i < 50 && proposed === undefined; i++) {
    proposed = (await roomView()).find(d => !before.has(d.dispatch_id) && d.state === 'proposed' && d.origin === 'capability_recommended')
    if (proposed === undefined) await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.ok(proposed !== undefined, '发起检视落下推荐卡（过期勾选没有让整次发起被拒）')
  assert.deepEqual(proposed.finding_brief?.ids, [nolog], '载荷只带仍算数的待复检')
  assert.equal(await view.locator('[role="alert"]').count(), 0, '没有拒绝提示')
  await summary.filter({ hasText: '（0/1）' }).waitFor({ timeout: 5_000 })
  await page.close()
})

test('验收主路径：动作打开视图 → 主张与检视证据 → 概览 facet → 发起检视推荐卡 → 验收通过事件行', { skip: SKIP }, async t => {
  const page = await env.current.open()
  page.on('dialog', d => { void d.accept(d.type() === 'prompt' ? '先按此验收' : undefined) })
  const { task, room } = await createTaskDirect(page, 'F016 验收主路径')
  await openTask(page, task.task_id)
  const view = page.locator('[data-plugin-view="acceptance"][data-plugin-state="available"]')

  await t.test('任务头「验收」动作打开验收视图（空态）（AC-014 / AC-016）', async () => {
    await page.locator('[data-task-action="evidence.open"]').click()
    await page.locator('[data-tab="acceptance"][aria-selected="true"]').waitFor({ timeout: 10_000 })
    await view.locator('[data-acceptance-empty]').waitFor({ timeout: 15_000 })
  })

  const A = await createClaim(page, task.task_id, '登录失败三次锁定账号')
  const B = await createClaim(page, task.task_id, '锁定时通知用户')
  const impl = await sendVia(page, room.room_id, { body: '实现锁定', comboRef: FULL, mode: 'implement' })
  await waitTerminal(page, room.room_id, impl)
  const review = await sendVia(page, room.room_id, { body: `检视 [claim-pass:${A}@1] [finding:并发下计数丢失]`, comboRef: LIMITED, mode: 'verify', subjectDispatchId: impl })
  assert.equal((await waitTerminal(page, room.room_id, review)).state, 'settled')

  await t.test('检视证据：A ✓、B ⚠，三卡 1 / 0 / 1；证据行带「这次给了它什么」；不出现独立性档位；Finding 列出（AC-009 / AC-016）', async () => {
    const claimA = view.locator(`[data-claim="${A}"]`)
    await claimA.locator('[data-claim-symbol]').filter({ hasText: '✓' }).waitFor({ timeout: 20_000 })
    assert.equal(await view.locator(`[data-claim="${B}"] [data-claim-symbol]`).innerText(), '⚠')
    for (const [k, n] of [['verified', 1], ['pending', 0], ['attention', 1]] as const) assert.match(await view.locator(`[data-acceptance-card="${k}"]`).innerText(), new RegExp(String(n)))
    if (await claimA.locator('[data-evidence-row]').count() === 0) await claimA.locator('button').first().click() // ✓ 默认收起
    const row = claimA.locator('[data-evidence-row="review"]')
    await row.waitFor({ timeout: 10_000 })
    assert.equal(await row.locator('[data-context-given-link]').count(), 1)
    const text = await view.innerText()
    for (const word of ['independent', 'correlated', 'degraded', '独立性档位']) assert.equal(text.includes(word), false, `验收视图不出现「${word}」`)
    assert.match(await view.locator('[data-findings]').innerText(), /并发下计数丢失/u)
  })

  await t.test('「这次给了它什么」回到会话里那次检视派工：时间线派工行在、轨迹副栏打开它（AC-009，F016-CODE-027）', async () => {
    await view.locator(`[data-claim="${A}"] [data-context-given-link="${review}"]`).click()
    await page.locator('[data-tab="room"][aria-selected="true"]').waitFor({ timeout: 10_000 })
    await page.locator(`[data-dispatch-row="${review}"]`).waitFor({ timeout: 10_000 })
    await page.locator(`[data-trajectory-panel][data-trajectory-dispatch="${review}"]`).waitFor({ timeout: 10_000 })
    await page.locator('[data-tab="acceptance"]').click()
    await view.locator('[data-findings]').waitFor({ timeout: 15_000 })
  })

  await t.test('整批交回 → 草稿「附 1 条 Finding」只读条 → 移除后发送：派工不带 Finding、Finding 不变已发送（AC-007，F016-CODE-026）', async () => {
    type EvidenceFindings = { findings: readonly { items: readonly { id: string; state: string; events: readonly unknown[] }[] }[] }
    const itemsOf = async () => (await callRemote<EvidenceFindings>(page, 'orkestEvidence/view', { input: { taskId: task.task_id } })).findings.flatMap(g => g.items)
    const original = await itemsOf()
    assert.deepEqual(original.map(f => f.state), ['draft'], '前提：检视留下一条草稿 Finding')
    await view.locator('[data-finding] input[type="checkbox"]').first().check()
    await view.getByRole('button', { name: /交给实现成员/u }).click()
    let rec: DispatchWire | undefined
    for (let i = 0; i < 50 && rec === undefined; i++) {
      const rv = await callRemote<{ dispatches: readonly DispatchWire[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
      rec = rv.dispatches.find(d => d.state === 'proposed' && d.finding_brief !== undefined)
      if (rec === undefined) await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.ok(rec !== undefined, '整批交回落下带 finding_brief 的推荐')
    // v2.0 的输入框与推荐操作在会话页。验收页只负责创建推荐。
    assert.equal(await page.locator('[data-orkest-composer-input]').isVisible(), false)
    await page.locator('[data-tab="room"]').click()
    await fillRecommendation(page, rec.dispatch_id)
    const note = page.locator(`[data-draft-note="${rec.dispatch_id}"]`)
    await note.locator('[data-draft-finding-brief="1"]').waitFor({ timeout: 10_000 })
    await note.locator('[data-draft-finding-brief-toggle]').click()
    await note.locator('[data-draft-finding-brief="dropped"]').waitFor({ timeout: 5_000 })
    await page.click('[data-send-key="send"]')
    let sent: DispatchWire | undefined
    for (let i = 0; i < 100 && sent === undefined; i++) {
      const rv = await callRemote<{ dispatches: readonly DispatchWire[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
      sent = rv.dispatches.find(d => d.dispatch_id === rec?.dispatch_id && d.state !== 'proposed')
      if (sent === undefined) await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.ok(sent !== undefined, '确认后推荐离开 proposed')
    assert.equal(sent.finding_brief, undefined, '移除只读条后确认：派工不带 Finding')
    await waitTerminal(page, room.room_id, sent.dispatch_id)
    // 只看交回的那条：返工派工的上下文里有检视指令原文（history），替身执行器会把其中的 [finding:…] 标记当作本派工的 Finding
    // 再报一条（作者是返工派工、新的草稿）——那是替身的夹具行为，不是这一步要验的东西。
    const after = await itemsOf()
    assert.deepEqual(original.map(f => after.find(x => x.id === f.id)?.state), ['draft'], 'Finding 没有随派工发出：仍是草稿')
    assert.deepEqual(original.map(f => after.find(x => x.id === f.id)?.events.length), [0], '交回的 Finding 没有任何事件（没有 sent）')
  })

  await t.test('概览简况「验收 1/2 已独立验证」来自插件 facet（AC-014）', async () => {
    await page.locator('[data-tab="overview"]').click()
    const summary = page.locator('[data-overview-summary]')
    await summary.filter({ hasText: '验收 1/2 已独立验证' }).waitFor({ timeout: 15_000 })
  })

  await t.test('「发起检视」在 Room 出推荐卡，指令冻结 <id>@<rev> 与文本（AC-014）', async () => {
    await page.locator('[data-tab="acceptance"]').click()
    // 全部主张的操作位于侧栏。单条主张也有同名操作，不能依赖 DOM 先后顺序。
    await view.locator('[data-start-review]').click()
    let proposed: { instruction: string } | undefined
    for (let i = 0; i < 50 && proposed === undefined; i++) {
      const rv = await callRemote<{ dispatches: readonly { state: string; origin: string; instruction: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
      proposed = rv.dispatches.find(d => d.state === 'proposed' && d.origin === 'capability_recommended')
      if (proposed === undefined) await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.ok(proposed !== undefined, '推荐卡落下')
    assert.match(proposed.instruction, new RegExp(`${A}@1 登录失败三次锁定账号`, 'u'))
    assert.match(proposed.instruction, new RegExp(`${B}@1 锁定时通知用户`, 'u'))
  })

  await t.test('「验收通过」二次确认 → 结论显示；Room 出验收结论事件行（AC-016）', async () => {
    await page.locator('[data-task-menu-toggle]').click()
    await page.locator('[data-task-menu-item="verdict"]').click()
    const dialog = page.getByRole('dialog', { name: '提交验收结论' })
    await dialog.locator('[data-acceptance-accept]').click()
    await dialog.getByText('请先核对未验证项和未关闭发现。').waitFor()
    await dialog.getByRole('checkbox').check()
    await dialog.locator('[data-acceptance-accept]').click()
    await dialog.getByText('请填写验收说明。').waitFor()
    await dialog.getByRole('textbox').fill('先按此验收')
    await dialog.locator('[data-acceptance-accept]').click()
    await dialog.waitFor({ state: 'hidden' })
    await view.locator('[data-acceptance-verdict="accepted"]').waitFor({ timeout: 15_000 })
    await page.locator('[data-tab="room"]').click()
    const event = page.locator('[data-acceptance-event="accepted"]')
    await event.waitFor({ timeout: 15_000 })
    assert.match(await event.innerText(), /验收结论：通过/u)
  })
  await page.close()
})
