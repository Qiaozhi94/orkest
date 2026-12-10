/**
 * BUG-20260929011 — 成员进程退出（空闲回收、被结束、崩溃）后，同一宿主实例内续派同一成员：经接管续接原会话，
 * 不换新会话；续接的回答可读；接管来的会话再次退出后仍能续接。替身 `[exit-after]`：答完这一轮后进程退出。
 *
 * F041 T023（`AC-007`, `AC-006`；#19 / #39）：dsh 原生成员（真实私有 profile 的 dsh ACP 子进程 + 脚本化 provider）——成员进程被杀
 * （SIGKILL，崩溃）后，浏览器按镜像会话 id 查它（dsh 自带恢复）不会接走会话；续派原地复活（新进程、同一会话）、记得上文。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { fakeRoute, llmMarker, startFakeLlm } from './support/fake-llm.ts'
import { memberPids, memberProfileOf, mentionMember, NATIVE_IMPL, ownedSessionIds, pageHoldingSession } from './support/native.ts'

const env = useEnv()
const llm = SKIP === undefined ? await startFakeLlm() : undefined
after(() => llm?.close())
const native = useEnv({ dshNative: true, nativeRoute: fakeRoute(llm?.baseURL ?? 'http://127.0.0.1:9/v1') })

async function continueMember(page: import('playwright').Page, body: string): Promise<import('playwright').Locator> {
  const before = await page.locator('[data-dispatch-row]').count()
  await mention(page, 'p:')
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before, { timeout: 10_000 })
  const row = lastDispatch(page)
  await row.locator('[data-answer="complete"], [data-answer="unavailable"], [data-answer="failed"], [data-dispatch-failure]').first().waitFor({ timeout: 30_000 })
  return row
}

test('BUG-20260929011：成员进程退出后续派——续接原会话不换新会话，回答可读；续接后再退出仍能续接', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '进程退出后续派')
  await send(page, '[exit-after] 先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })

  const second = await continueMember(page, '[exit-after] 接着做')
  assert.equal(await second.locator('[data-session-rotated]').count(), 0, '进程退出后续派：续接原会话，不写「原会话不可用，已新开会话」')
  assert.match(await second.locator('[data-answer="complete"]').innerText(), /答完了，进程随后退出/u, '续接这一轮的回答可读')

  const third = await continueMember(page, '[md] 再接着做')
  assert.equal(await third.locator('[data-session-rotated]').count(), 0, '接管来的会话再次退出后仍能续接')
  await third.locator('[data-answer="complete"]').waitFor({ timeout: 10_000 })
  await page.close()
})

test('F041 T023：dsh 成员进程被杀后——浏览器按镜像会话 id 查它不被接走；续派原地复活（新进程、同一会话）、记得上文', { skip: SKIP, timeout: 300_000 }, async () => {
  assert.ok(llm !== undefined)
  const page = await native.current.open()
  await newTask(page, '原生：进程退出后续派')
  llm.script('exit1', [{ text: '记住了：PAPAYA-7' }])
  llm.script('exit2', [{ recall: 'PAPAYA-7', yes: '复活后仍记得：PAPAYA-7', no: 'FORGOT' }])
  await mention(page, `c:${NATIVE_IMPL}`)
  await pickMode(page, 'discuss')
  await page.click('[data-dispatch-panel-close]').catch(() => undefined)
  await page.fill('[data-orkest-composer-input]', `${llmMarker('exit1')} 暗号是 PAPAYA-7，记住它`)
  await page.click('[data-send]')
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 90_000 })
  const memberProfile = memberProfileOf(native.current.dsh.profileDir)
  const before = memberPids(memberProfile)
  assert.equal(before.length, 1, `前提：一个成员进程在跑（${before.join(', ')}）`)
  const sessions = ownedSessionIds(native.current.dsh.root)
  assert.equal(sessions.length, 1, '前提：一个镜像会话')
  process.kill(before[0] as number, 'SIGKILL')
  for (let i = 0; i < 100 && memberPids(memberProfile).length > 0; i++) await new Promise(r => setTimeout(r, 100))
  assert.deepEqual(memberPids(memberProfile), [], '成员进程已退出')

  // 浏览器按镜像会话 id 查它：dsh 自带恢复不得接走（#19 不释放写句柄、#39）。
  const held = await pageHoldingSession(native.current, sessions[0] as string)
  for (let i = 0; i < 60 && held.follows.length === 0; i++) await held.page.waitForTimeout(100)
  assert.ok(held.follows.length > 0, '前提：页面真实按 id 查了该会话')
  await held.page.waitForTimeout(1500)
  for (const r of held.refusals) assert.match(r.payload, /already owned|writer-held/u, '查询若被拒，只能是写所有权冲突')

  const before2 = await page.locator('[data-dispatch-row]').count()
  await mentionMember(page)
  await pickMode(page, 'discuss')
  await page.click('[data-dispatch-panel-close]').catch(() => undefined)
  await page.fill('[data-orkest-composer-input]', `${llmMarker('exit2')} 暗号还记得吗？`)
  await page.click('[data-send]')
  await page.waitForFunction(n => document.querySelectorAll('[data-dispatch-row]').length > n, before2, { timeout: 20_000 })
  const row = lastDispatch(page)
  await row.locator('[data-answer="complete"], [data-answer="failed"], [data-dispatch-failure]').first().waitFor({ timeout: 90_000 })
  assert.equal(await row.locator('[data-session-rotated]').count(), 0, '原地复活：续接原会话，不换会话')
  assert.match(await row.locator('[data-answer-text]').innerText(), /复活后仍记得：PAPAYA-7/u)
  const after = memberPids(memberProfile)
  assert.equal(after.length, 1)
  assert.notEqual(after[0], before[0], '新进程')
  assert.deepEqual(ownedSessionIds(native.current.dsh.root), sessions, '镜像会话没换')
  await held.page.close()
  await page.close()
})
