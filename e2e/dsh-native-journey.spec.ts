/**
 * F041（用户 2026-11-10 追加）—— dsh 原生成员的浏览器旅程：真实 dsh（钉住版本，F052 起 0.2.2-rc.5；隔离 `DSH_HOME`、随机端口）+ 真实 Core / Evidence / Artifact +
 * **真实 dsh 原生成员执行器**（私有 profile 的 dsh ACP 子进程，经 `ctx.subprocess`），模型换成脚本化 provider（`support/fake-llm.ts`，
 * 按提示词里的 `[[llm:<场景>]]` 标记给出回答与工具调用；不调真实模型）。逐项覆盖：
 * 1. 组合面板显示「DeepSeek Harness」及原生模型，深度区可选；选中后显示名「dsh · <provider> · <模型>」；
 * 2. 选原生组合发送：Room 里流式出回答，改动落在派工目录，资源 tab 的变更清单可见；
 * 3. 续派同一成员：回答证明记得上文（暗号）；
 * 4. 严格档任务（F052 FR-011：dsh 原生不支持严格档）：@ 菜单里 dsh 原生模型行置灰、写原因；直接派工被入口以 `tier_unsupported` 拒绝、不发给模型；
 * 4b. 标准档的真实审批卡（F052-CODE-004：原严格档用例的审批卡断言移到这里）：成员对**工作区外**路径 write 并请求沙箱升级
 *    （`sandbox_permissions: danger-full-access` + `justification`，dsh 0.2.2 `tool-fs` → `approveEscalation` → `approval.request` →
 *    ACP `session/request_permission`）→ Room 审批卡：执行器选项只有允许 / 拒绝、来问原因「规则未命中」（标准档无规则；不是「摘要缺失」）、
 *    调用目录按会话目录推导、「记住此规则」有候选且无严格档注记；拒绝后不执行（模型收到拒绝）、允许后执行；
 * 5. 成员调用 handoff：出推荐（成员建议行 + 输入框草稿），不出审批卡；确认后以「检视」派给第二位原生成员（独立会话）；检视给出 fail
 *    （主张 fail + Finding）→ 以「返工」派回实现成员；验收视图里主张与 Finding 可见；
 * 6. 停止：轮次显示已停止；在跑时再 @ 它追加被拒并写明原因（引导不支持），没有排队入口；
 * 7. 重启 dsh 后续派仍在原会话、记得上文；会话面看不到成员会话；
 * 8. 运行时面「dsh 原生」可用态：组合计入可用组合，能力位与执行器说明可见；构造隔离核验失败（旧版 settings.yaml 未导入）→ 不可用态写原因与
 *    处理办法；再停掉该行重启 → 不可用（没有加载）。
 * 截图存到 `ORKEST_E2E_SHOTS`（缺省系统临时目录下 `f041-journey/`）。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:artifact && pnpm run build:evidence && pnpm run build:notify && pnpm run build:client &&
 * DSH_HOME=$(mktemp -d) ORKEST_E2E=1 node --test e2e/dsh-native-journey.spec.ts`
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Page } from 'playwright'

import { openApprovalDetails, openMemberProcess, fillRecommendation, clearComposer, lastDispatch, mention, pickMode, SKIP, stopViaComposer, useEnv } from './support/orkest.ts'
import { DSH_HOME } from './support/dsh.ts'
import { createClaim, openTask } from './support/evidence.ts'
import { fakeRoute, llmMarker, startFakeLlm } from './support/fake-llm.ts'
import { callRemote, createTaskDirect, workspaceProjectId } from './support/remote.ts'
import type { CreatedTask } from './support/remote.ts'
import { openDiagnostics, openRuntime, openTab } from './support/runtime.ts'

const SHOTS = process.env.ORKEST_E2E_SHOTS ?? join(tmpdir(), 'f041-journey')
const llm = SKIP === undefined ? await startFakeLlm() : undefined
after(() => llm?.close())
const env = useEnv({ dshNative: true, nativeRoute: fakeRoute(llm?.baseURL ?? 'http://127.0.0.1:9/v1'), evidence: true, artifact: true })

const IMPL = 'dsh-native//fake-e2e%2Ffake-model/'
/** 钉住的 dsh 版本（根 `orkest.dsh.version`；运行时面的「在线 · dsh <版本>」按它断言）。 */
const PINNED_DSH = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { orkest: { dsh: { version: string } } }).orkest.dsh.version
const REVIEW = 'dsh-native//fake-e2e%2Ffake-model/high'
const SECRET = 'MANGO-42'

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}

function gitInit(dir: string): void {
  const git = (...args: string[]): void => { execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }) }
  git('init', '-q')
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init')
}

interface DispatchWire { readonly dispatch_id: string; readonly state: string; readonly mode?: string; readonly origin?: string; readonly target_participant_id?: string; readonly instruction?: string }
const roomView = async (page: Page, roomId: string) => (await callRemote<{ dispatches: readonly DispatchWire[] }>(page, 'orkestProjection/roomView', { input: { roomId } })).dispatches

async function closeDispatchPanel(page: Page): Promise<void> {
  const close = page.locator('[data-dispatch-panel-close]')
  if (await close.isVisible()) await close.click()
}

/** 发送后等新的派工行出现并到终态（回答 / 失败）。 */
async function sendAndSettle(page: Page, body: string, before: number, timeout = 60_000) {
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 20_000 })
  const row = lastDispatch(page)
  await row.locator('[data-answer="complete"], [data-answer="failed"], [data-answer="error"], [data-answer="stopped"], [data-dispatch-failure]').first().waitFor({ timeout })
  return row
}

async function ownedSessionIds(root: string): Promise<string[]> {
  const doc = JSON.parse(readFileSync(join(root, 'storages', 'orkest_executor.json'), 'utf8')) as { tables: { owned_sessions: Record<string, unknown> } }
  return Object.keys(doc.tables.owned_sessions)
}

test('dsh 原生成员旅程：菜单 → 派工 → 续派 → 标准档沙箱升级审批 → 交接检视返工与验收 → 停止 → 重启续派 → 运行时两态', { skip: SKIP, timeout: 900_000 }, async t => {
  assert.ok(llm !== undefined)
  const workspace = join(env.current.dsh.root, 'workspace')
  gitInit(workspace)
  const page = await env.current.open()
  page.on('dialog', d => { void d.accept() })
  const { task, room } = await callRemote<CreatedTask>(page, 'orkestTasks/createTask', {
    input: { goal: 'F041 原生成员旅程', projectId: await workspaceProjectId(page, workspace), approvalTier: 'standard', idempotencyKey: randomUUID() },
  })
  await openTask(page, task.task_id)
  await page.locator('[data-tab="room"]').click()

  await t.test('1. 组合面板：「DeepSeek Harness」与原生模型、深度区；选中后显示名「dsh · <provider> · <模型>」', async () => {
    await page.click('[data-mention-picker]')
    const model = page.locator(`[data-mention-model="c:${IMPL}"]`)
    await model.waitFor({ timeout: 30_000 })
    assert.equal(await page.locator('[data-combo-account="dsh-native"] strong').textContent(), 'DeepSeek Harness')
    assert.match(await model.locator('strong').innerText(), /Fake Model$/u)
    assert.equal(await model.locator('small').innerText(), 'dsh · DeepSeek Harness')
    await model.click()
    for (const effort of ['low', 'high']) await page.locator(`[data-mention-option="c:${IMPL}${effort}"]`).waitFor({ timeout: 5_000 })
    assert.equal(await page.locator(`[data-mention-option="c:${IMPL}"]`).count(), 1, '子菜单里有「默认」那档')
    await shot(page, '01-menu-native-group')
    await page.locator(`[data-mention-option="c:${IMPL}"]`).click()
    const chip = page.locator('[data-mention-chip]')
    await chip.waitFor({ timeout: 5_000 })
    assert.match(await chip.innerText(), /dsh · fake-e2e · fake-model/u)
    await clearComposer(page)
  })

  await t.test('2. 派工：流式回答、改动落在派工目录、变更清单可见', async () => {
    llm.script('impl1', [
      { tool: '^write$', args: { file_path: join(workspace, 'hello.txt'), content: 'hello' } },
      { text: `实现完成：已写 hello.txt。暗号我记下了。${'流式输出。'.repeat(12)}`, chunks: 12, delayMs: 250 },
    ])
    await mention(page, `c:${IMPL}`)
    await pickMode(page, 'implement')
    await closeDispatchPanel(page)
    const before = await page.locator('[data-dispatch-row]').count()
    await page.fill('[data-orkest-composer-input]', `${llmMarker('impl1')} 写 hello.txt。暗号是 ${SECRET}，记住它。`)
    await page.click('[data-send]')
    await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 20_000 })
    const row = lastDispatch(page)
    // 流式：回答完成之前，派工行里已经出现一部分回答正文。
    let partial = ''
    for (let i = 0; i < 1800 && partial === ''; i++) {
      const text = await row.innerText()
      if (/实现完成/u.test(text) && await row.locator('[data-answer="complete"]').count() === 0) partial = text
      else await page.waitForTimeout(50)
    }
    if (partial === '') console.log(`DEBUG ${JSON.stringify({ row: await row.innerText(), llm: llm.requests().map(r => [r.marker, r.step, r.lastToolResult?.slice(0, 200)]) })}`)
    assert.notEqual(partial, '', '回答完成之前已流式出现部分正文')
    await shot(page, '02-streaming')
    await row.locator('[data-answer="complete"]').waitFor({ timeout: 60_000 })
    assert.match(await row.locator('[data-answer-text]').innerText(), /实现完成：已写 hello\.txt/u)
    assert.equal(readFileSync(join(workspace, 'hello.txt'), 'utf8'), 'hello', '改动落在派工目录')
    await page.locator('[data-tab="resources"]').click()
    const file = page.locator('[data-plugin-view="resources"] [data-change-file="hello.txt"]')
    for (let i = 0; i < 30 && await file.count() === 0; i++) {
      await page.locator('[data-tab="overview"]').click()
      await page.locator('[data-tab="resources"]').click()
      await page.waitForTimeout(500)
    }
    await file.first().waitFor({ timeout: 10_000 })
    await shot(page, '02-change-list')
    await page.locator('[data-tab="room"]').click()
  })

  await t.test('3. 续派同一成员：记得上文（暗号）、不换会话', async () => {
    llm.script('recall1', [{ recall: SECRET, yes: `记得：${SECRET}`, no: 'FORGOT' }])
    await clearComposer(page)
    await page.click('[data-mention-picker]')
    await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
    await pickMode(page, 'discuss')
    await closeDispatchPanel(page)
    const row = await sendAndSettle(page, `${llmMarker('recall1')} 我们约定的暗号是什么？`, await page.locator('[data-dispatch-row]').count())
    assert.match(await row.locator('[data-answer-text]').innerText(), new RegExp(`记得：${SECRET}`, 'u'))
    assert.equal(await row.locator('[data-session-rotated]').count(), 0)
    await shot(page, '03-continue-recall')
  })

  let claimId = ''
  await t.test('5. 交接：推荐（无审批卡）→ 检视派给第二位原生成员 → 检视 fail → 返工派回实现成员 → 验收视图可见', async () => {
    claimId = await createClaim(page, task.task_id, 'hello.txt 以换行结尾')
    llm.script('impl2', [
      { tool: '^write$', args: { file_path: join(workspace, 'hello.txt'), content: 'hello world' } },
      { tool: '^mcp__orkest__handoff$', args: { action: 'next_member', combo_ref: REVIEW, mode: 'verify', instruction: `${llmMarker('review1')} 请检视 hello.txt，按主张 ${claimId}@1 给结论`, reason: '实现完成，交给独立检视' } },
      { text: '已交接给检视' },
    ])
    llm.script('review1', [
      { tool: '^read$', args: { file_path: join(workspace, 'hello.txt') } },
      {
        tool: '^mcp__orkest__handoff$', args: {
          action: 'next_member', combo_ref: IMPL, mode: 'implement', instruction: `${llmMarker('rework1')} 文件末尾缺换行，请补上`, reason: '检视不通过：缺少换行',
          evidence: { claim_results: [{ claim_id: claimId, rev: 1, result: 'fail', argument: 'hello.txt 末尾没有换行' }], findings: [{ severity: 'major', body: 'hello.txt 末尾缺换行', claim_id: claimId }] },
        },
      },
      { text: '检视结论：不通过' },
    ])
    llm.script('rework1', [{ tool: '^write$', args: { file_path: join(workspace, 'hello.txt'), content: 'hello world\n' } }, { text: '已返工：补上换行' }])
    await clearComposer(page)
    await page.click('[data-mention-picker]')
    await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
    await pickMode(page, 'implement')
    await closeDispatchPanel(page)
    const implRow = await sendAndSettle(page, `${llmMarker('impl2')} 把 hello.txt 改成 hello world，然后交给检视`, await page.locator('[data-dispatch-row]').count())
    await implRow.locator('[data-answer="complete"]').waitFor({ timeout: 10_000 })
    const rec = page.locator('[data-recommendation-row][data-form="member"][data-state="pending"]')
    await rec.waitFor({ timeout: 30_000 })
    assert.equal(await page.locator('[data-approval-card]').count(), 0, 'handoff 是宿主工具：不出审批卡（#26）')
    const recId = await rec.getAttribute('data-recommendation-row') ?? ''
    await fillRecommendation(page, recId)
    await page.locator(`[data-draft-note="${recId}"]`).waitFor({ timeout: 10_000 })
    assert.match(await page.locator('[data-mode-button]').innerText(), /检视/u)
    assert.match(await page.locator('[data-mention-chip]').innerText(), /dsh · fake-e2e · fake-model · high/u)
    await shot(page, '05-recommendation')
    await page.click('[data-send-key="send"]')
    const reviewRow = page.locator(`[data-dispatch-row="${recId}"]`)
    await reviewRow.locator('[data-answer="complete"]').waitFor({ timeout: 60_000 })
    const dispatches = await roomView(page, room.room_id)
    const implTarget = dispatches.find(d => d.mode === 'implement')?.target_participant_id
    const review = dispatches.find(d => d.dispatch_id === recId)
    assert.equal(review?.mode, 'verify')
    assert.notEqual(review?.target_participant_id, implTarget, '检视派给另一位成员（独立会话）')
    // 检视交回 fail → 返工推荐（回到实现成员）。
    const rework = page.locator('[data-recommendation-row][data-form="member"][data-state="pending"]')
    await rework.waitFor({ timeout: 30_000 })
    const reworkId = await rework.getAttribute('data-recommendation-row') ?? ''
    await fillRecommendation(page, reworkId)
    await page.locator(`[data-draft-note="${reworkId}"]`).waitFor({ timeout: 10_000 })
    await shot(page, '05-rework-recommendation')
    await page.click('[data-send-key="send"]')
    const reworkRow = page.locator(`[data-dispatch-row="${reworkId}"]`)
    await reworkRow.locator('[data-answer="complete"]').waitFor({ timeout: 60_000 })
    assert.match(await reworkRow.locator('[data-answer-text]').innerText(), /已返工/u)
    const reworked = (await roomView(page, room.room_id)).find(d => d.dispatch_id === reworkId)
    assert.equal(reworked?.target_participant_id, implTarget, '返工派回实现成员')
    assert.equal(readFileSync(join(workspace, 'hello.txt'), 'utf8'), 'hello world\n')
    await page.locator('[data-tab="acceptance"]').click()
    const view = page.locator('[data-plugin-view="acceptance"][data-plugin-state="available"]')
    await view.locator(`[data-claim="${claimId}"]`).waitFor({ timeout: 20_000 })
    await view.locator('[data-findings]').filter({ hasText: 'hello.txt 末尾缺换行' }).waitFor({ timeout: 20_000 })
    await shot(page, '05-acceptance')
    await page.locator('[data-tab="room"]').click()
  })

  await t.test('6. 停止：在跑时再 @ 它追加被拒并写明原因（不支持引导）、没有排队入口；停止后轮次显示已停止', async () => {
    llm.script('slow1', [{ text: `慢慢写。${'这是一段很长的输出。'.repeat(60)}`, chunks: 120, delayMs: 300 }])
    await clearComposer(page)
    await page.click('[data-mention-picker]')
    await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
    await pickMode(page, 'discuss')
    await closeDispatchPanel(page)
    const before = await page.locator('[data-dispatch-row]').count()
    await page.fill('[data-orkest-composer-input]', `${llmMarker('slow1')} 慢慢写一段长文`)
    await page.click('[data-send]')
    await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 20_000 })
    await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 30_000 })
    await page.locator('[data-mention-chip]').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined)
    await page.click('[data-mention-picker]')
    await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
    await page.fill('[data-orkest-composer-input]', '插一句')
    await page.click('[data-send]')
    const rejection = page.locator('[data-rejection]')
    await rejection.waitFor({ timeout: 10_000 })
    assert.match(await rejection.innerText(), /dsh 不支持运行中追加/u)
    assert.equal(await page.locator('[data-inflight-action], [data-inflight-panel]').count(), 0, '没有排队入口')
    await shot(page, '06-steer-rejected')
    await clearComposer(page)
    await stopViaComposer(page)
    const row = lastDispatch(page)
    await row.locator('[data-answer="stopped"]').waitFor({ timeout: 30_000 })
    assert.match(await row.innerText(), /已停止/u)
    await shot(page, '06-stopped')
  })

  await t.test('4b. 标准档审批卡（F052-CODE-004）：工作区外写入请求沙箱升级 → 只有允许 / 拒绝；来问原因「规则未命中」、目录推导、「记住」有候选；拒绝不执行、允许执行', async () => {
    // dsh 0.2.2：沙箱（workspace-write）挡工作区外写入；模型带 sandbox_permissions + justification 重试时 tool-fs 经 approveEscalation
    // 走 approval.request（policy ask）→ ACP session/request_permission，Orkest 标准档没有匹配规则 → 审批卡。
    const outside = join(env.current.dsh.root, 'outside')
    mkdirSync(outside, { recursive: true })
    const escalate = (file: string) => ({ tool: '^write$', args: { file_path: join(outside, file), content: file === 'allowed.txt' ? 'ok' : 'no', sandbox_permissions: 'danger-full-access', justification: `要把结果写到工作区外的 ${file}` } })
    llm.script('escalate1', [escalate('denied.txt'), escalate('allowed.txt'), { text: '工作区外两步做完' }])
    await clearComposer(page)
    await page.click('[data-mention-picker]')
    await page.locator('[data-mention-option^="p:"]:not([data-effort])').first().click()
    await pickMode(page, 'implement')
    await closeDispatchPanel(page)
    await page.fill('[data-orkest-composer-input]', `${llmMarker('escalate1')} 先写工作区外的 denied.txt，再写 allowed.txt`)
    await page.click('[data-send]')
    const pending = page.locator('[data-approval-card][data-approval-status="pending"]:not([data-approval-deciding])')
    await pending.first().waitFor({ timeout: 60_000 })
    const card = pending.first()
    await openApprovalDetails(card)
    assert.match(await card.innerText(), /审批 · dsh 请求执行操作/u)
    assert.equal(await card.locator('[data-approval-tool]').innerText(), 'write')
    assert.equal(await card.locator('[data-approval-detail]').innerText(), join(outside, 'denied.txt'))
    assert.deepEqual((await card.locator('[data-approval-action]').evaluateAll(els => els.map(e => e.getAttribute('data-approval-action')))).sort(), ['allow', 'deny'], '执行器选项只有允许一次 / 拒绝（dsh 没有「总是允许」）')
    // dsh 的 request_permission 只带 toolCallId：摘要按首帧入参（file_path）与会话目录推导——标准档无规则即「规则未命中」，不是「摘要缺失」。
    assert.equal(await card.locator('[data-approval-reason]').getAttribute('data-approval-reason'), 'rule_miss')
    assert.doesNotMatch(await card.innerText(), /摘要缺失或目标无法确定/u)
    assert.equal(await card.locator('[data-approval-cwd]').innerText(), `目录：${workspace}`, '调用目录 = 会话目录（派工目录）')
    const remember = card.locator('[data-approval-orkest-action="remember"]')
    await remember.waitFor({ timeout: 10_000 })
    assert.equal(await remember.isDisabled(), false, '「记住」可用（有候选）')
    assert.deepEqual(await card.locator('[data-approval-prefix] option').allInnerTexts(), [`write(${join(outside, 'denied.txt')})`])
    assert.equal(await card.locator('[data-approval-remember-note]').count(), 0)
    assert.equal(await card.locator('[data-approval-strict-note]').count(), 0, '标准档没有严格档注记')
    await shot(page, '04b-escalation-card')
    await card.locator('[data-approval-action="deny"]').click()
    await page.locator('[data-approval-card][data-approval-status="deny"]').waitFor({ timeout: 15_000 })
    const second = page.locator('[data-approval-card][data-approval-status="pending"]:not([data-approval-deciding])').first()
    await second.waitFor({ timeout: 60_000 })
    await openApprovalDetails(second)
    assert.equal(await second.locator('[data-approval-detail]').innerText(), join(outside, 'allowed.txt'))
    await second.locator('[data-approval-action="allow"]').click()
    const row = lastDispatch(page)
    await row.locator('[data-answer="complete"]').waitFor({ timeout: 60_000 })
    assert.equal(existsSync(join(outside, 'denied.txt')), false, '拒绝后没有执行')
    assert.equal(readFileSync(join(outside, 'allowed.txt'), 'utf8'), 'ok', '允许后执行')
    assert.match(llm.requests().find(r => r.marker === 'escalate1' && r.step === 1)?.lastToolResult ?? '', /rejected escalating this operation/u, '模型收到的是拒绝（工具 failed），不是执行结果')
    const panel = await openMemberProcess(row)
    const failures = panel.locator('[data-tool-status="failed"]')
    await failures.first().waitFor()
    assert.equal(await failures.count(), 1, '被拒的那次调用记为失败')
    await shot(page, '04b-escalation-done')
    await page.click('[data-layout-mode="standard"]')
  })

  await t.test('4. 严格档任务（F052 FR-011）：dsh 原生不支持严格档——@ 菜单里置灰并写原因；直接派工被入口以 tier_unsupported 拒绝，不发给模型', async () => {
    const strict = await createTaskDirect(page, 'F052 严格档置灰', await workspaceProjectId(page, join(env.current.dsh.root, 'workspace')))
    await openTask(page, strict.task.task_id)
    await page.locator('[data-task-tier-badge]').click()
    await page.locator('[data-rules-tier-pick="strict"]').click()
    await page.locator('[data-task-tier-badge="strict"]').waitFor({ timeout: 10_000 })
    await page.locator('[data-rules-done]').click()
    await page.locator('[data-tab="room"]').click()
    await page.click('[data-mention-picker]')
    const row = page.locator(`[data-mention-model="c:${IMPL}"], [data-mention-option="c:${IMPL}"]`).first()
    await row.waitFor({ timeout: 30_000 })
    assert.equal(await row.getAttribute('data-availability'), 'unavailable', 'dsh 原生模型行置灰')
    assert.match(await row.getAttribute('aria-description') ?? '', /严格档不可用：严格档依赖的 hook 插件已被 dsh 挪进 experimental/u)
    await shot(page, '04-strict-greyed')
    await page.keyboard.press('Escape')
    const before = llm.requests().length
    const sent = await callRemote<{ code?: string; message?: string }>(page, 'orkestDispatch/send', {
      input: { roomId: strict.room.room_id, clientMessageId: `strict-${Date.now()}`, body: '先写 denied.txt', mentions: [{ comboRef: IMPL }], mode: 'implement', modeSource: 'user' },
    })
    assert.equal(sent.code, 'tier_unsupported', JSON.stringify(sent))
    assert.match(sent.message ?? '', /dsh不支持严格档/u)
    assert.equal(llm.requests().length, before, '没有发给模型')
  })

  await page.close()

  await t.test('7. 重启后续派：仍在原会话、记得上文；会话面看不到成员会话', async () => {
    const sessions = await ownedSessionIds(env.current.dsh.root)
    assert.ok(sessions.length >= 2, `前提：成员会话（${sessions.join(', ')}）`)
    await env.current.dsh.restart()
    const again = await env.current.open()
    await openTask(again, task.task_id)
    await again.locator('[data-tab="room"]').click()
    await again.locator('[data-dispatch-row]').first().waitFor({ timeout: 20_000 })
    llm.script('recall2', [{ recall: SECRET, yes: `重启后仍记得：${SECRET}`, no: 'FORGOT' }])
    await clearComposer(again)
    await again.click('[data-mention-picker]')
    const impl = again.locator('[data-mention-option^="p:"]:not([data-effort])', { hasText: /fake-model(?! · high)/u }).first()
    await impl.click()
    if (await again.locator('[data-instance-pick-hint]').count() > 0) await again.locator('[data-instance-pick] [data-instance-option] input').first().check()
    await pickMode(again, 'discuss')
    await again.click('[data-dispatch-panel-close]').catch(() => undefined)
    const row = await sendAndSettle(again, `${llmMarker('recall2')} 暗号还记得吗？`, await again.locator('[data-dispatch-row]').count())
    assert.equal(await row.locator('[data-session-rotated]').count(), 0, '续接原会话，不换会话')
    assert.match(await row.locator('[data-answer-text]').innerText(), new RegExp(`重启后仍记得：${SECRET}`, 'u'))
    await shot(again, '07-restart-recall')
    await again.click('[data-rail-item="session"]')
    await again.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
    await again.click('[data-threads-tab="solo"]')
    await again.locator('[data-native-filter="ready"]').waitFor({ timeout: 15_000 })
    for (const id of sessions) assert.equal(await again.locator(`[data-native-row="${id}"]`).count(), 0, `成员会话 ${id} 不在会话面`)
    await shot(again, '07-threads-no-member')
    await again.close()
  })

  await t.test('8. 运行时面：可用态计入可用组合、能力位与说明可见；隔离核验失败 → 不可用态原因与处理办法；停掉该行 → 不可用', async () => {
    const rt = await env.current.open()
    await openRuntime(rt)
    // F055 T010：概览零详细组合，改为经同源 combos 与 DeepSeek Harness 详情页校验可用组合与诊断两态
    const liveCombos = await callRemote<readonly { comboRef: string }[]>(rt, 'orkestProjection/combos', { input: { reuseLast: true } })
    assert.ok(liveCombos.some(c => c.comboRef.startsWith('dsh-native/')), '可用组合含原生组合')
    await openTab(rt, 'dsh-native')
    await openDiagnostics(rt)
    const native = rt.locator('[data-adapter-page="dsh-native"]')
    assert.equal(await native.getAttribute('data-native-state'), 'available')
    assert.ok((await native.locator('[data-native-status]').innerText()).includes(`在线 · dsh ${PINNED_DSH}`), '运行时面写钉住的 dsh 版本')
    assert.match(await native.locator('[data-native-access]').innerText(), /dsh ACP（私有 profile）/u)
    assert.equal(await native.locator('[data-cap-row], [data-cap-cell]').count(), 11, '能力位 11 位')
    assert.match(await native.innerText(), /dsh 不支持运行中追加/u)
    await shot(rt, '08-runtime-available')
    const settings = join(DSH_HOME, 'settings.yaml')
    // F055 详情按钮只跟踪本页发起的重查。后台探测若已通过隔离核验，随后拉起的进程会导入测试文件。
    // 等 Host 全量重查完成（与在途探测合流），再确认页面已结束探测，避免按固定时长猜测。
    const checked = await callRemote<{ executors: readonly { executorId: string; online: boolean }[] }>(
      rt, 'orkestProjection/recheckRuntime', { input: {} }, { timeoutMs: 60_000 },
    )
    assert.ok(checked.executors.some(e => e.executorId === 'dsh-native' && e.online), '注入旧设置前原生成员应已完成在线探测')
    await rt.locator('[data-runtime-recheck="all"]:enabled').waitFor({ timeout: 60_000 })
    writeFileSync(settings, '# F041 e2e：未导入的旧版全局设置（核验应拒绝拉起）\n')
    try {
      await native.locator('[data-runtime-recheck="dsh-native"]').click()
      await rt.locator('[data-adapter-page="dsh-native"][data-native-state="unavailable"]').waitFor({ timeout: 60_000 })
      assert.ok(existsSync(settings), '隔离核验应拒绝拉起，保留未导入的 settings.yaml')
      assert.match(await rt.locator('[data-native-unavailable-why]').innerText(), /settings\.yaml/u)
      assert.ok((await rt.locator('[data-native-fix]').innerText()).length > 0, '写处理办法')
      await shot(rt, '08-runtime-unavailable-isolation')
    } finally {
      rmSync(settings, { force: true })
    }
    await rt.locator('[data-runtime-recheck="dsh-native"]').click()
    await rt.locator('[data-adapter-page="dsh-native"][data-native-state="available"]').waitFor({ timeout: 60_000 })
    await rt.close()
    await env.current.dsh.setRowsDisabled(['orkest-executor-dsh-native'])
    await env.current.dsh.restart()
    const off = await env.current.open()
    await openRuntime(off)
    // 重启后首屏标题先出现，等离线分组挂载后再展开，确保能进入已停用的原生行。
    await off.locator('[data-rt-offline-group]').waitFor({ timeout: 30_000 })
    await openTab(off, 'dsh-native')
    await off.locator('[data-adapter-page="dsh-native"][data-native-state="unavailable"]').waitFor({ timeout: 30_000 })
    assert.match(await off.locator('[data-native-unavailable-why]').innerText(), /没有加载/u)
    await shot(off, '08-runtime-unavailable-row-off')
    await off.close()
  })
})
