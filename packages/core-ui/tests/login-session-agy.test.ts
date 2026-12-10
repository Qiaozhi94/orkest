/**
 * F047 T907 [TEST]（`AC-003`、`FR-007`）—— agy 的弹窗登录会话（用户 2026-11-23 裁决：agy 与 codex / Claude Code 一致走 F046 登录弹窗）。
 * 验收轨，只依据 F047 spec FR-007 / AC-003 / SC-002、design §4「登录」与 F046 design §4「弹窗登录（改版）」，不读 T022 产品实现。
 * 替身沿用 `./login-support.ts` 的登录终端世界；agy 输出样本见 `./login-agy-support.ts`（lab 2026-11-23 实测形状）。
 * 被测接口同 `login-session.test.ts` 文件头（`startLoginSession({ executorId, command, deps })`、`LoginPhase`、`submitCode`、`cancel`）。
 *
 * 口径（spec FR-007 / design §4）：
 * 1. 就绪判据：agy 要等到授权网址**与**贴码提示都出现才进 `awaiting-user`，且 `needsCode: true`（弹窗给授权码输入框，SC-002「填回授权码」）；
 *    网址先到、提示后到时不得先以 `needsCode: false` 进 `awaiting-user`（阶段只从 `starting` 进一次，进了就没有输入框）。
 * 2. 授权码错误：agy 打印「couldn't log in: …」并退出、不重新等待——会话不回到 `awaiting-user`（没有 `codeRejected`），按结束流程：
 *    关闭登录终端 → 重新检查一次 → `done { ok: false, reason }`，`reason` 含那句原因（F046：输出里最后一句非空行作原因）。
 * 3. 授权码正确：agy 打印「Logged in as …」并退出 → 重新检查为已登录 → `done { ok: true }`。
 *
 * 红灯期（2026-11-23）全部用例挂 `todo`；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { at } from './host-terminal-support.ts'
import { AGY_BAD_CODE, AGY_BAD_LINE, AGY_COMMAND, AGY_GOOD_CODE, AGY_URL, agyBadReply, agyGoodReply, agyScript } from './login-agy-support.ts'
import { createLoginWorld } from './login-support.ts'
import type { LoginTerminal, LoginWorld, LoginWorldOptions } from './login-support.ts'

type Phase =
  | { readonly kind: 'starting' }
  | { readonly kind: 'awaiting-user'; readonly url: string; readonly code?: string; readonly needsCode: boolean; readonly codeRejected?: boolean }
  | { readonly kind: 'verifying' }
  | { readonly kind: 'done'; readonly ok: boolean; readonly reason?: string }
  | { readonly kind: 'failed'; readonly case: string; readonly detail?: string }

interface LoginSession {
  readonly state: { getSnapshot(): Phase; subscribe(listener: () => void): () => void }
  submitCode(code: string): 'ok' | 'invalid-input' | 'not-waiting'
  cancel(): void
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })
const CONSOLE = ['log', 'info', 'warn', 'error', 'debug'] as const

async function loadSession(): Promise<{ startLoginSession(input: { executorId: string; command: string; deps: Record<string, unknown> }): LoginSession }> {
  let mod: Record<string, unknown>
  try { mod = await import(new URL('../src/client/login-session.ts', import.meta.url).href) as Record<string, unknown> }
  catch (e) { return assert.fail(`login-session.ts 加载失败：${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)}`) }
  assert.equal(typeof mod.startLoginSession, 'function', 'login-session.ts 未导出 startLoginSession')
  return mod as unknown as { startLoginSession(input: { executorId: string; command: string; deps: Record<string, unknown> }): LoginSession }
}

interface Run {
  readonly world: LoginWorld
  readonly session: LoginSession
  readonly seen: Phase[]
  readonly consoleLines: string[]
  until(pred: (p: Phase) => boolean, what: string, ms?: number): Promise<Phase>
}

/** 起一次 agy 登录会话并在 `body` 结束后收尾（恢复控制台、停替身）。 */
async function withAgyLogin(o: LoginWorldOptions, body: (run: Run) => Promise<void>): Promise<void> {
  const api = await loadSession()
  const world = createLoginWorld(o)
  const consoleLines: string[] = []
  const saved = CONSOLE.map(k => console[k])
  for (const k of CONSOLE) console[k] = (...args: unknown[]): void => { consoleLines.push(args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')) }
  let started: LoginSession | undefined
  try {
    const session = started = api.startLoginSession({ executorId: 'agy', command: AGY_COMMAND, deps: world.deps })
    const seen: Phase[] = [session.state.getSnapshot()]
    session.state.subscribe(() => { seen.push(session.state.getSnapshot()) })
    await body({
      world, session, seen, consoleLines,
      async until(pred, what, ms = 1500) {
        const t0 = Date.now()
        for (;;) {
          const p = session.state.getSnapshot()
          if (pred(p)) return p
          if (Date.now() - t0 > ms) return assert.fail(`${String(ms)} ms 内没有${what}；当前 ${JSON.stringify(p)}；步骤 ${world.log.filter(l => !l.startsWith('login.frame')).join(' → ')}`)
          await sleep(5)
        }
      },
    })
  } finally {
    try { started?.cancel() } catch { /* 收尾，不计 */ }
    await sleep(30)
    for (const [i, k] of CONSOLE.entries()) console[k] = saved[i] as (typeof console)[typeof k]
    world.stop()
  }
}

const awaiting = (p: Phase): p is Extract<Phase, { kind: 'awaiting-user' }> => p.kind === 'awaiting-user'
const norm = (p: Phase): Record<string, unknown> =>
  Object.fromEntries(Object.entries(p).filter(([k, v]) => v !== undefined && !(k === 'codeRejected' && v === false)))
const only = (world: LoginWorld): LoginTerminal => {
  assert.equal(world.terminals.length, 1, `恰建一个登录终端（实际 ${String(world.terminals.length)}）`)
  return world.terminals[0] as LoginTerminal
}
const dedupe = (kinds: readonly string[]): string[] => kinds.filter((k, i, a) => i === 0 || a[i - 1] !== k)

function assertClosedBeforeRecheck(world: LoginWorld, t: LoginTerminal): void {
  assert.deepEqual(t.closeArgs, [[...t.args]], 'webTerminals.close(sessionId, key, contentId) 恰一次')
  assert.equal(t.unmounts, 1, '调了 mount() 返回的卸载函数')
  assert.ok(at(world.log, 'login.close') >= 0 && at(world.log, 'login.close') < at(world.log, 'recheck'), '先关闭登录终端再重新检查')
}

test('agy 就绪：网址先到、贴码提示后到——等到提示才进 awaiting-user（完整 accounts.google.com 网址、needsCode: true、没有一次性码）', async () => {
  await withAgyLogin({ login: agyScript() }, async run => {
    const shown = await run.until(p => awaiting(p) && p.needsCode, '显示网址与授权码输入框')
    assert.deepEqual(norm(shown), { kind: 'awaiting-user', url: AGY_URL, needsCode: true })
    assert.deepEqual(run.seen.filter(awaiting).filter(p => !p.needsCode), [], '没有以 needsCode: false 进过 awaiting-user（否则弹窗没有输入框）')
    const t = only(run.world)
    assert.match(String(t.args[1]), /^orkest-login:\S+/u, '只用自建的登录终端')
    assert.deepEqual(t.writes, [`exec ${AGY_COMMAND}\r`], '写入 exec <agy 登录命令>\\r 一次')
    assert.equal(run.world.rechecks(), 0)
  })
})

test('agy 错码：submitCode 写「码 + 回车」一次 → verifying；agy 打印 couldn\'t log in 后退出 → 关闭 → 重新检查一次 → done ok=false、reason 为那句原因；不回到待输入', async () => {
  const script = agyScript((code, n) => n === 1 ? { data: agyBadReply(code), exit: true } : undefined)
  await withAgyLogin({ login: script, recheck: { signedIn: false } }, async run => {
    await run.until(p => awaiting(p) && p.needsCode, '待输入授权码')
    const t = only(run.world)
    const mark = run.seen.length
    assert.equal(run.session.submitCode(` ${AGY_BAD_CODE}\n`), 'ok', 'trim 后合法')
    assert.deepEqual(t.writes, [`exec ${AGY_COMMAND}\r`, `${AGY_BAD_CODE}\r`], '授权码 + 回车写入一次')
    assert.ok(run.seen.slice(mark).some(p => p.kind === 'verifying') || run.session.state.getSnapshot().kind === 'verifying', '提交后转 verifying')
    const done = await run.until(p => p.kind === 'done', 'done') as Extract<Phase, { kind: 'done' }>
    assert.equal(done.ok, false)
    assert.ok((done.reason ?? '').includes(AGY_BAD_LINE), `reason 含 agy 输出的最后一句（couldn't log in: …）：${String(done.reason)}`)
    assert.deepEqual(dedupe(run.seen.slice(mark).map(p => p.kind)), ['verifying', 'done'], '错码后不回到 awaiting-user（agy 不重新等待）')
    assert.equal(run.seen.some(p => awaiting(p) && p.codeRejected === true), false, '没有 codeRejected')
    await sleep(80)
    assert.equal(run.world.rechecks(), 1, '恰重新检查一次')
    assertClosedBeforeRecheck(run.world, t)
    assert.deepEqual(run.consoleLines.filter(l => l.includes(AGY_BAD_CODE) || /state=f047-test-state|code_challenge=/u.test(l)), [], '控制台不记授权码与网址查询串（F046 NFR-001）')
  })
})

test('agy 正确码：agy 打印 Logged in as 后退出 → 重新检查为已登录 → done ok=true', async () => {
  const script = agyScript((code, n) => n === 1 ? { data: agyGoodReply(code), exit: true } : undefined)
  await withAgyLogin({ login: script, recheck: { signedIn: true } }, async run => {
    await run.until(p => awaiting(p) && p.needsCode, '待输入授权码')
    const t = only(run.world)
    assert.equal(run.session.submitCode(AGY_GOOD_CODE), 'ok')
    const done = await run.until(p => p.kind === 'done', 'done') as Extract<Phase, { kind: 'done' }>
    assert.equal(done.ok, true)
    assert.deepEqual(t.writes, [`exec ${AGY_COMMAND}\r`, `${AGY_GOOD_CODE}\r`], '写入只有 exec 命令与授权码 + 回车')
    assert.equal(run.world.rechecks(), 1)
    assertClosedBeforeRecheck(run.world, t)
  })
})
