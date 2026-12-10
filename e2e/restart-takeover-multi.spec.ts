/**
 * F041 T023（`AC-007`, `AC-006`；#19 / #29 / #39）另加 dsh 原生成员一例：两位原生成员 → 页面在后台持有其中一位的镜像会话
 * （浏览器按 id 查）→ **同一端口**重启宿主 → 启动接管两位都 claimed、页面的自带恢复撞写锁被拒 → 续派两位都续接原会话、记得上文。
 *
 * BUG-20260929011 — 宿主重启后，同一进程里接管第二个成员会话时，dsh 插件在 `agent/created` 里经 `agent.ctx` 登记的
 * 提示片段（file-reference 的 `context:file-reference`）落到全局层撞名，接管失败、换新会话。造法：同一任务派两位成员
 * → 重启宿主 → 续派两位：两位都必须续接原会话。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'

import { mention, mentionKeysOf, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { sendVia, waitTerminal } from './support/evidence.ts'
import { fakeRoute, llmMarker, startFakeLlm } from './support/fake-llm.ts'
import { createTaskDirect } from './support/remote.ts'
import { mentionMember, NATIVE_HIGH, NATIVE_IMPL, ownedSessionIds, pageHoldingSession } from './support/native.ts'

const env = useEnv()
const llm = SKIP === undefined ? await startFakeLlm() : undefined
after(() => llm?.close())
const native = useEnv({ dshNative: true, nativeRoute: fakeRoute(llm?.baseURL ?? 'http://127.0.0.1:9/v1') })

test('BUG-20260929011：重启后续派两位成员——两位都续接原会话，不换新会话', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '重启后续派两位')
  await send(page, '先读一下', ['c:e2e-full', 'c:e2e-limited'])
  await page.waitForFunction(() => document.querySelectorAll('[data-dispatch-row] [data-answer="complete"]').length === 2, undefined, { timeout: 30_000 })
  await page.close()

  await env.current.dsh.restart()

  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("重启后续派两位")')
  await again.locator('[data-tab="room"]').click()
  await again.locator('[data-dispatch-row]').nth(1).waitFor({ timeout: 20_000 })
  await again.click('[data-mention-picker]')
  const members = await mentionKeysOf(again, 'p:', 2)
  assert.equal(members.length, 2, `前提：两位成员可续派（${members.join(', ')}）`)
  // 选择器已打开：第一位直接点，其余经 mention（它会先打开选择器）。
  await again.locator(`[data-mention-option="${members[0]}"]:not([data-effort])`).first().click()
  await mention(again, members[1] ?? '')
  await again.fill('[data-orkest-composer-input]', '接着做')
  // F016 IR-008 / UX-008：两次派工各开了一个「开发」实例、都在等检视，缺省行为「检视」有两个候选 → 须显式选归入（#36）。
  // 本用例只关心续接，归入哪个无关：选第一个候选实例（两位都归入它）。
  await again.locator('[data-instance-pick-hint]').waitFor({ timeout: 5_000 })
  await again.locator('[data-instance-pick] [data-instance-option]:not([data-instance-option="new"]) input').first().check()
  await again.locator('[data-instance-pick-hint]').waitFor({ state: 'detached', timeout: 5_000 })
  await again.click('[data-send]')
  await again.waitForFunction(() => document.querySelectorAll('[data-dispatch-row]').length === 4, undefined, { timeout: 10_000 })
  await again.waitForFunction(() => Array.from(document.querySelectorAll('[data-dispatch-row]')).slice(2)
    .every(row => row.querySelector('[data-answer="complete"], [data-answer="unavailable"], [data-answer="failed"], [data-dispatch-failure]') !== null), undefined, { timeout: 30_000 })
  const rotated = await again.locator('[data-dispatch-row]').evaluateAll(rows => rows.slice(2).map(row => row.querySelector('[data-session-rotated]') !== null))
  assert.deepEqual(rotated, [false, false], '两位成员都续接原会话：不写「原会话不可用，已新开会话」')
  await again.close()
})

test('F041 T023：两位 dsh 原生成员，页面后台按 id 持有其一时重启——两位都由 Orkest 接管、自带恢复被拒；续派都续接原会话、记得上文', { skip: SKIP, timeout: 400_000 }, async () => {
  assert.ok(llm !== undefined)
  const page = await native.current.open()
  llm.script('rt-a', [{ text: '记住了 A：KIWI-1' }])
  llm.script('rt-b', [{ text: '记住了 B：KIWI-2' }])
  // 造前提经网关直调派工（界面派工另有旅程覆盖）：两位不同组合 → 两位成员、两个会话。
  const { room } = await createTaskDirect(page, '原生：重启后续派两位（前提）')
  for (const [ref, marker, secret] of [[NATIVE_IMPL, 'rt-a', 'KIWI-1'], [NATIVE_HIGH, 'rt-b', 'KIWI-2']] as const) {
    const id = await sendVia(page, room.room_id, { body: `${llmMarker(marker)} 暗号 ${secret}，记住`, comboRef: ref, mode: 'discuss' })
    assert.equal((await waitTerminal(page, room.room_id, id, 120_000)).state, 'settled')
  }
  await page.close()
  const sessions = ownedSessionIds(native.current.dsh.root)
  assert.equal(sessions.length, 2, `前提：两位成员的镜像会话（${sessions.join(', ')}）`)
  const held = await pageHoldingSession(native.current, sessions[0] as string)
  try {
    for (let i = 0; i < 60 && held.follows.length === 0; i++) await held.page.waitForTimeout(100)
    assert.ok(held.follows.length > 0, '前提：页面已真实按 id 查询成员会话')
    const restartedAt = Date.now()
    await native.current.dsh.restart(undefined, { samePort: true })
    const log = native.current.dsh.log()
    const boot = log.slice(log.lastIndexOf('启动门控等待启动接管结算'))
    const claimLine = /\[orkest\] 启动接管：(.*)/u.exec(boot)?.[1] ?? ''
    for (const id of sessions) assert.match(claimLine, new RegExp(`${id}=claimed`, 'u'), `启动接管：${claimLine}`)
    assert.doesNotMatch(boot, /claim failed/u)
    for (let i = 0; i < 300 && !held.refusals.some(e => e.at > restartedAt); i++) await held.page.waitForTimeout(100)
    const refused = held.refusals.find(e => e.at > restartedAt)
    assert.ok(held.follows.some(at => at > restartedAt), '重启后页面重新查询了成员会话')
    assert.ok(refused !== undefined, '重启后成员会话查询收到拒绝帧（没被自带恢复接走）')
    assert.match(refused.payload, /already owned by an active write handle/u)
  } finally {
    await held.page.close()
  }
  const again = await native.current.open()
  await again.click('[data-task-row]:has-text("原生：重启后续派两位（前提）")')
  await again.locator('[data-tab="room"]').click()
  await again.locator('[data-dispatch-row]').nth(1).waitFor({ timeout: 20_000 })
  llm.script('rt-a2', [{ recall: 'KIWI-1', yes: '重启后记得 KIWI-1', no: 'FORGOT' }])
  llm.script('rt-b2', [{ recall: 'KIWI-2', yes: '重启后记得 KIWI-2', no: 'FORGOT' }])
  for (const [match, marker, expected] of [[/fake-model(?!.*high)/u, 'rt-a2', /重启后记得 KIWI-1/u], [/high/u, 'rt-b2', /重启后记得 KIWI-2/u]] as const) {
    const before = await again.locator('[data-dispatch-row]').count()
    await mentionMember(again, match)
    if (await again.locator('[data-instance-pick-hint]').count() > 0) await again.locator('[data-instance-pick] [data-instance-option]:not([data-instance-option="new"]) input').first().check()
    await pickMode(again, 'discuss')
    await again.click('[data-dispatch-panel-close]').catch(() => undefined)
    await again.fill('[data-orkest-composer-input]', `${llmMarker(marker)} 暗号还记得吗？`)
    await again.click('[data-send]')
    await again.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 20_000 })
    const row = again.locator('[data-dispatch-row]').nth(before)
    await row.locator('[data-answer="complete"], [data-answer="failed"], [data-dispatch-failure]').first().waitFor({ timeout: 90_000 })
    assert.equal(await row.locator('[data-session-rotated]').count(), 0, '续接原会话')
    assert.match(await row.locator('[data-answer-text]').innerText(), expected)
  }
  assert.equal(await again.locator('[data-claim-failure]').count(), 0)
  await again.close()
})
