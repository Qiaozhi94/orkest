/**
 * F036 T005（`US-001`, `FR-001`, `AC-002`）：页面开着重启宿主，成员会话照样由 Orkest 接管（BUG-20261007007 的场景）。
 *
 * 造法：同一任务派两位成员 → 另开一页，浏览器里存着指向其中一位成员会话的 `dsh.sessions.current`（升级前在原生会话页看过它），
 * 加载时 dsh 自带恢复在后台持有该会话 → **同一端口**重启宿主（页面只会重连原地址）。
 * 断言：
 * - 启动接管两位都 claimed、无一失败；页面重连后对该会话的自带恢复被写锁明确拒绝（`api-session/error` 带 already owned）；
 * - F011 起原生会话页不再能打开成员会话：竖栏「会话」进 Orkest 会话面，dsh 分类不列成员会话（原 AC-002 后半句「原生页发消息
 *   明确失败」的入口已不存在，限制更严）；
 * - 回到 Orkest 续派两位：都续接原会话（不写「原会话不可用，已新开会话」）。
 * 门控在 Web 监听之前打开由 `support/dsh.ts` 每次启动断言（F036 T010）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { mention, mentionKeysOf, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

async function ownedSessionIds(root: string): Promise<string[]> {
  const doc = JSON.parse(await readFile(join(root, 'storages', 'orkest_executor.json'), 'utf8')) as { tables: { owned_sessions: Record<string, unknown> } }
  return Object.keys(doc.tables.owned_sessions)
}

/** 只认该页面实际发出的会话订阅，不把收到拒绝帧混同为已发起查询。 */
function followsSession(payload: unknown, sessionId: string): boolean {
  try {
    const message = JSON.parse(String(payload)) as {
      type?: string
      endpoint?: string
      payload?: { args?: { request?: { address?: { kind?: string; sessionId?: string } } } }
    }
    const address = message?.payload?.args?.request?.address
    return message?.type === 'open' && message.endpoint === 'session/follow'
      && address?.kind === 'session' && address.sessionId === sessionId
  } catch {
    return false
  }
}

test('页面后台持有成员会话时重启：两位成员都由 Orkest 接管，页面的自带恢复撞写锁被拒；成员会话在会话面打不开；续派不换会话', { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await env.current.open()
  await newTask(page, '页面开着重启')
  await send(page, '先读一下', ['c:e2e-full', 'c:e2e-limited'])
  await page.waitForFunction(() => document.querySelectorAll('[data-dispatch-row] [data-answer="complete"]').length === 2, undefined, { timeout: 30_000 })
  await page.close()

  const { root } = env.current.dsh
  const sessions = await ownedSessionIds(root)
  assert.equal(sessions.length, 2, `前提：两位成员的会话（${sessions.join(', ')}）`)
  const shown = sessions[0] as string

  // 页面在后台持有成员会话（浏览器存着它的 dsh.sessions.current；BUG-20261007007 里被抢的正是这种会话）。
  const native = await env.current.browser.newPage({ viewport: { width: 1400, height: 900 } })
  const errors: { at: number; payload: string }[] = []
  const follows: number[] = []
  native.on('websocket', ws => {
    ws.on('framesent', f => { if (followsSession(f.payload, shown)) follows.push(Date.now()) })
    ws.on('framereceived', f => { const p = String(f.payload); if (p.includes('api-session/error')) errors.push({ at: Date.now(), payload: p }) })
  })
  try {
    // BUG-20261014001：在应用启动前预置历史记忆，避免已启动的默认恢复覆盖外部 setItem。
    await native.addInitScript(id => { localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: id })) }, shown)
    await native.goto(env.current.dsh.url)
    await native.waitForSelector('[data-rail-item="session"]', { timeout: 30_000 })
    await native.locator('[data-orkest-workbench]').waitFor({ timeout: 30_000 })
    // 保留原 6 秒准备预算，以实际恢复查询证明前提，不向宿主手工发送 follow。
    for (let i = 0; i < 60 && follows.length === 0; i++) await native.waitForTimeout(100)
    assert.ok(follows.length > 0, '前提：页面已真实恢复并查询保存的成员会话')
    assert.equal(await native.evaluate(() => JSON.parse(localStorage.getItem('dsh.sessions.current') ?? '{}').sessionId), shown,
      '前提：后台恢复仍指向保存的成员会话')

    const restartedAt = Date.now()
    await env.current.dsh.restart(undefined, { samePort: true })

    const log = env.current.dsh.log()
    const boot = log.slice(log.lastIndexOf('启动门控等待启动接管结算'))
    const claimLine = /\[orkest\] 启动接管：(.*)/.exec(boot)?.[1] ?? ''
    for (const id of sessions) assert.match(claimLine, new RegExp(`${id}=claimed`), `启动接管：${claimLine}`)
    assert.doesNotMatch(boot, /claim failed/, '没有一个会话的启动接管失败')

    // 页面重连后读会话 → 自带恢复撞写锁被拒（而不是抢走写句柄）。
    for (let i = 0; i < 300 && !errors.some(e => e.at > restartedAt && e.payload.includes(shown)); i++) await native.waitForTimeout(100)
    const refused = errors.find(e => e.at > restartedAt && e.payload.includes(shown))
    assert.ok(follows.some(at => at > restartedAt), '重启后页面实际重新查询了成员会话')
    assert.ok(refused !== undefined, '重启后成员会话查询收到了拒绝帧')
    assert.match(refused.payload, /already owned by an active write handle/)

    // F038：成员会话在会话面打不开——竖栏「会话」进 Orkest 会话面，「独立」档不列成员会话（原「dsh」分类并入「独立」）。
    await native.click('[data-rail-item="session"]')
    await native.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
    await native.click('[data-threads-tab="solo"]')
    await native.locator('[data-native-filter="ready"]').waitFor({ timeout: 15_000 })
    for (const id of sessions) assert.equal(await native.locator(`[data-native-row="${id}"]`).count(), 0, `成员会话 ${id} 不在「独立」档`)
  } finally {
    await native.close()
  }

  // 回到 Orkest 续派两位：都续接原会话。
  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("页面开着重启")')
  await again.locator('[data-tab="room"]').click()
  await again.locator('[data-dispatch-row]').nth(1).waitFor({ timeout: 20_000 })
  await again.click('[data-mention-picker]')
  const members = await mentionKeysOf(again, 'p:', 2)
  assert.equal(members.length, 2, `前提：两位成员可续派（${members.join(', ')}）`)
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
  const rows = await again.locator('[data-dispatch-row]').evaluateAll(list => list.slice(2).map(row => ({
    rotated: row.querySelector('[data-session-rotated]') !== null,
    complete: row.querySelector('[data-answer="complete"]') !== null,
  })))
  assert.deepEqual(rows, [{ rotated: false, complete: true }, { rotated: false, complete: true }], '两位都续接原会话并完成')
  assert.equal(await again.locator('[data-claim-failure]').count(), 0, '没有「会话未接管」提示')
  await again.close()
})
