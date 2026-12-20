/**
 * F046 改版 T927 [TEST]（`FR-007`、`FR-008`、`AC-009`、`AC-010`、`AC-011`；兼作 T026 的 verify）—— 弹窗登录的登录终端会话。
 * 验收轨，只依据 spec FR-007 / FR-008 / NFR-001 / UX-004、design §2 / §4「弹窗登录」/ §7 改版降级与探针 H1–H3，不读改版产品文件。
 * 替身见 `./login-support.ts`（复用 `host-terminal-support.ts` 的目录 × 登记世界，`webTerminals` 换成登录终端替身）。
 *
 * 被测接口（实现轨照此实现）：`packages/core-ui/src/client/login-session.ts`
 * - `startLoginSession({ executorId, command, deps }): LoginSession`；
 *   `deps = { uiWorkspace?, workspaces?, webTerminals?, profileDir?, recheck: () => Promise<{ signedIn } | undefined>, timing? }`，
 *   `timing = { writableTimeoutMs?, quietMs?, outputCapMs?, urlTimeoutMs?, pollMs? }`（缺省 10000 / 300 / 5000 / 20000 / 50）；
 * - `LoginSession = { state: { getSnapshot(): LoginPhase; subscribe(l): () => void }, submitCode(code): 'ok' | 'invalid-input' | 'not-waiting', cancel(): void | Promise<void> }`；
 * - `LoginPhase` = `starting` | `awaiting-user { url, code?, needsCode, codeRejected? }` | `verifying` | `done { ok, reason? }` | `failed { case, detail? }`；
 *   failed 的原因经 `host-terminal.ts` 的 `degradeReasonOf(case, detail)`，新增 `login-no-url`「终端不可用：20 秒内没有拿到授权网址」。
 *
 * 验收轨补充假设（实现轨照此实现；有异议在检视里提）：
 * 1. `startLoginSession` 同步返回，返回时阶段即为 `starting`；阶段经 `state.subscribe` 通知（本文件既轮询 `getSnapshot` 也核对订阅收到的序列）。
 * 2. 写 `exec` 命令的时机同兜底路径：可写之后等到快照之后的第一帧 output，再静止 `quietMs` 才写（替身在可写后 15 ms 吐提示符）。
 * 3. 终端退出后先关闭登录终端（取消订阅 → 卸载 → `webTerminals.close`），再调 `recheck`；`recheck` 挂起期间阶段为 `verifying`
 *    （UX-004「正在确认登录结果…」）。`done.ok` 取 `recheck` 的 `signedIn`（`undefined` 视为 false），`ok` 为 false 时 `reason` 含 CLI 输出的最后一句。
 * 4. 授权码被拒（`Invalid code`）只看**提交之后新出现**的输出：缓冲里旧的那句不让新提交立刻被判无效。
 * 5. 「控制字符」= Unicode `Cc`（C0、DEL、C1；含 `\t`）；长度按 `trim()` 后的 UTF-16 长度（样本全是 ASCII）。
 * 6. `login-no-url` 从写入 `exec` 命令起计 `urlTimeoutMs`；白名单外的网址不算拿到。失败（含降级）时若已建登录终端，同样关闭它。
 * 7. 取消：写 `\x03` → 取消订阅 → 卸载 → `webTerminals.close`；取消之后 CLI 退出也不调 `recheck`；重复取消不重复关闭；取消后 `submitCode` 返回 `not-waiting`。
 * 8. 控制台（`console.*`）不出现一次性码、授权码与网址查询串（NFR-001：控制台只记阶段）。
 *
 * 红灯期（2026-11-22）全部用例挂 `todo`；转绿时由实现轨去掉 `todo`，断言不改（Phase 0 纪律）。
 * 每个用例先断言场景前提（替身世界的注入 / 目录 / 脚本），再调被测接口——失败只能落在被测接口上。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { DEDICATED, at, count } from './host-terminal-support.ts'
import {
  CLAUDE_COMMAND, CLAUDE_INVALID_CHUNK, CLAUDE_SCRIPT, CLAUDE_URL, CODEX_CHUNKS, CODEX_CODE, CODEX_COMMAND, CODEX_SCRIPT, CODEX_URL, createLoginWorld,
} from './login-support.ts'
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
  cancel(): void | Promise<void>
}

interface LoginSessionApi {
  startLoginSession(input: { readonly executorId: string; readonly command: string; readonly deps: Record<string, unknown> }): LoginSession
}

const TODO = {}
const SRC = fileURLToPath(new URL('../src/client/', import.meta.url))
const sleep = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })

async function importClient(file: string, task: string, names: readonly string[]): Promise<Record<string, unknown>> {
  let mod: Record<string, unknown>
  try { mod = await import(new URL(`../src/client/${file}`, import.meta.url).href) as Record<string, unknown> }
  catch (e) { return assert.fail(`${file} 尚未提供（${task}）：${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)}`) }
  for (const n of names) assert.equal(typeof mod[n], 'function', `${file} 尚未导出 ${n}（${task}）`)
  return mod
}

/** 动态加载尚未提供的模块：缺模块 / 缺导出时失败在这一句上（不让整个文件加载失败）。 */
const loadSession = async (): Promise<LoginSessionApi> => await importClient('login-session.ts', 'T026', ['startLoginSession']) as unknown as LoginSessionApi
const reasonOf = async (phase: Phase): Promise<string> => {
  assert.equal(phase.kind, 'failed', `应为 failed：${JSON.stringify(phase)}`)
  const { degradeReasonOf } = await importClient('host-terminal.ts', 'T026', ['degradeReasonOf']) as { degradeReasonOf(c: string, d?: string): string }
  const f = phase as Extract<Phase, { kind: 'failed' }>
  return degradeReasonOf(f.case, f.detail)
}

interface Run {
  readonly world: LoginWorld
  readonly session: LoginSession
  /** 订阅收到的阶段序列（相邻同 kind 合并前的原始快照）。 */
  readonly seen: Phase[]
  readonly errors: unknown[]
  readonly consoleLines: string[]
  readonly startedAt: number
  phase(): Phase
  until(pred: (p: Phase) => boolean, what: string, ms?: number): Promise<Phase>
}

const CONSOLE = ['log', 'info', 'warn', 'error', 'debug'] as const

/** 起一次登录会话并在 `body` 结束后收尾（恢复控制台与异常钩子、停替身）。 */
async function withLogin(o: LoginWorldOptions, executorId: 'codex' | 'claude-code', body: (run: Run) => Promise<void>): Promise<void> {
  const api = await loadSession()
  const world = createLoginWorld(o)
  const errors: unknown[] = []
  const onError = (e: unknown): void => { errors.push(e) }
  const consoleLines: string[] = []
  const saved = CONSOLE.map(k => console[k])
  for (const k of CONSOLE) console[k] = (...args: unknown[]): void => { consoleLines.push(args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')) }
  process.on('unhandledRejection', onError)
  process.on('uncaughtException', onError)
  let started: LoginSession | undefined
  try {
    const startedAt = Date.now()
    const session = started = api.startLoginSession({ executorId, command: executorId === 'codex' ? CODEX_COMMAND : CLAUDE_COMMAND, deps: world.deps })
    const seen: Phase[] = [session.state.getSnapshot()]
    session.state.subscribe(() => { seen.push(session.state.getSnapshot()) })
    const run: Run = {
      world, session, seen, errors, consoleLines, startedAt,
      phase: () => session.state.getSnapshot(),
      async until(pred, what, ms = 1500) {
        const started = Date.now()
        for (;;) {
          const p = session.state.getSnapshot()
          if (pred(p)) return p
          if (Date.now() - started > ms) {
            return assert.fail(`${String(ms)} ms 内没有${what}；当前 ${JSON.stringify(p)}；步骤 ${world.log.filter(l => !l.startsWith('login.frame')).join(' → ')}`)
          }
          await sleep(5)
        }
      },
    }
    await body(run)
  } finally {
    // 收尾一律取消（done / failed 之后应是空操作），免得实现的计时器在替身停掉后空转、拖住测试进程。
    try { started?.cancel() } catch { /* 收尾，不计 */ }
    await sleep(30)
    for (const [i, k] of CONSOLE.entries()) console[k] = saved[i] as (typeof console)[typeof k]
    process.off('unhandledRejection', onError)
    process.off('uncaughtException', onError)
    world.stop()
  }
}

const awaiting = (p: Phase): p is Extract<Phase, { kind: 'awaiting-user' }> => p.kind === 'awaiting-user'
/** 比较阶段时忽略值为 undefined 的键与 `codeRejected: false`（可选字段缺省与显式 undefined / false 等价）。 */
const norm = (p: Phase): Record<string, unknown> =>
  Object.fromEntries(Object.entries(p).filter(([k, v]) => v !== undefined && !(k === 'codeRejected' && v === false)))
const only = (world: LoginWorld): LoginTerminal => {
  assert.equal(world.terminals.length, 1, `恰建一个登录终端（实际 ${String(world.terminals.length)}）`)
  return world.terminals[0] as LoginTerminal
}

/** 登录终端已按「取消订阅 → 卸载 → close(sessionId, key, contentId)」关闭、且只关一次。 */
function assertClosed(world: LoginWorld, t: LoginTerminal): void {
  assert.deepEqual(t.closeArgs, [[...t.args]], 'webTerminals.close(sessionId, key, contentId) 恰一次、实参与 view 相同')
  assert.equal(t.unmounts, 1, '调了 mount() 返回的卸载函数')
  assert.equal(t.listenersAtUnmount, 0, '卸载前已取消全部订阅')
  assert.equal(t.unmountedAtClose, true, '先卸载再 close')
  assert.ok(at(world.log, 'login.unsubscribe') < at(world.log, 'login.unmount') && at(world.log, 'login.unmount') < at(world.log, 'login.close'), '顺序：取消订阅 → 卸载 → close')
}

/** 弹窗路径不碰右栏与兜底路径的任何入口（NFR-001：只读写自建登录终端）。 */
function assertNoSidebar(world: LoginWorld): void {
  assert.deepEqual([...world.touched].filter(k => k.startsWith('sidebarRight.')), [], '不碰 sidebarRight')
  for (const side of ['openSession', 'openTab', 'writeFocus', 'releaseRailGuard', 'cancelArchiveKeeper', 'returnToRuntime']) assert.equal(count(world.log, side), 0, `不调 ${side}`)
  for (const call of world.viewCalls) assert.match(String(call[1]), /^orkest-login:/u, `只取 orkest-login: 前缀的视图：${JSON.stringify(call)}`)
}

const execWrite = (command: string): string => `exec ${command}\r`

// ---------------------------------------------------------------- 主链（AC-009 / AC-010）

test('codex 主链：starting → awaiting-user（官方网址 + 一次性码）→ CLI 退出 → 关闭登录终端 → verifying（recheck 中）→ done ok', TODO, async () => {
  await withLogin({ login: CODEX_SCRIPT, recheck: 'hold' }, 'codex', async run => {
    const { world } = run
    assert.ok(world.items.some(i => i.path === DEDICATED) || world.dirs.has(DEDICATED), '前提：专用目录在')
    assert.equal(run.seen[0]?.kind, 'starting', '返回时即 starting')
    const shown = await run.until(p => awaiting(p) && p.code !== undefined, '显示网址与一次性码')
    assert.deepEqual(norm(shown), { kind: 'awaiting-user', url: CODEX_URL, code: CODEX_CODE, needsCode: false })
    const t = only(world)
    assert.equal(t.args.length, 3, 'webTerminals.view 只传 3 个实参')
    assert.equal(t.args[0], world.sessionId, '在 connectWorkspace 给出的专用会话里')
    assert.match(String(t.args[1]), /^orkest-login:\S+/u, 'key 以 orkest-login: 开头')
    assert.match(String(t.args[2]), /^orkest-login:\/\/\S+/u, 'contentId 以 orkest-login:// 开头')
    assert.ok(at(world.log, 'connectWorkspace:ws-dedicated') >= 0 && at(world.log, 'connectWorkspace:ws-dedicated') < at(world.log, 'login.view:'), '先确保专用会话再建视图')
    assert.equal(t.mounts, 1, '调了 view.mount()')
    assert.deepEqual(t.writes, [execWrite(CODEX_COMMAND)], '写入 exec <命令>\\r 一次')
    assert.ok(at(world.log, 'login.frame:2:output') >= 0 && at(world.log, 'login.frame:2:output') < at(world.log, 'login.write:'), '快照之后的 output 帧（提示符）到了才写命令')
    assert.ok(t.revisions.length >= CODEX_CHUNKS.length, '前提：CLI 输出帧都吐出来了')
    assert.deepEqual([...new Set(t.acks)], t.revisions, '逐帧 acknowledge(revision)')

    t.emit('Successfully logged in\r\n')
    t.exit()
    await run.until(p => p.kind === 'verifying' && world.rechecks() === 1, '终端退出后进入 verifying 并调 recheck')
    assertClosed(world, t)
    assert.ok(at(world.log, 'login.close') < at(world.log, 'recheck'), '先关闭登录终端再重新检查')
    world.releaseRecheck({ signedIn: true })
    assert.equal((await run.until(p => p.kind === 'done', 'done') as Extract<Phase, { kind: 'done' }>).ok, true, 'done ok = recheck 的 signedIn')
    await sleep(100)
    assert.equal(world.rechecks(), 1, '恰重新检查一次')
    assert.equal(t.closeArgs.length, 1)
    assertNoSidebar(world)
    const kinds = run.seen.map(p => p.kind).filter((k, i, a) => i === 0 || a[i - 1] !== k)
    assert.deepEqual(kinds, ['starting', 'awaiting-user', 'verifying', 'done'], '订阅收到的阶段序列')
    assert.deepEqual(run.errors, [])
    assert.equal(run.consoleLines.some(l => l.includes(CODEX_CODE)), false, '控制台不记一次性码（NFR-001）')
  })
})

test('claude-code 主链：awaiting-user（官方网址、needsCode）→ 错码被拒可重填 → 旧的拒绝句不影响新提交 → 正确码后 CLI 退出 → done ok', TODO, async () => {
  const replies: Record<number, { data?: string; exit?: boolean } | undefined> = {
    1: { data: CLAUDE_INVALID_CHUNK },
    2: undefined,
    3: { data: '\r\nLogin successful.\r\n', exit: true },
  }
  await withLogin({ login: { ...CLAUDE_SCRIPT, onCode: (_c, n) => replies[n] }, recheck: { signedIn: true } }, 'claude-code', async run => {
    const { world, session } = run
    const shown = await run.until(p => awaiting(p) && p.needsCode, '显示网址与授权码输入')
    assert.deepEqual(norm(shown), { kind: 'awaiting-user', url: CLAUDE_URL, needsCode: true }, '完整网址（跨帧拼接）、没有一次性码、未被拒')
    const t = only(world)

    const mark = run.seen.length
    assert.equal(session.submitCode('bad-code-1'), 'ok')
    const rejected = await run.until(p => awaiting(p) && p.codeRejected === true, 'CLI 回 Invalid code 后回到待输入')
    assert.ok(run.seen.slice(mark).some(p => p.kind === 'verifying'), '提交后先转 verifying（订阅收到）')
    assert.deepEqual(norm(rejected), { kind: 'awaiting-user', url: CLAUDE_URL, needsCode: true, codeRejected: true })

    assert.equal(session.submitCode('  good-code-2\n'), 'ok', 'trim 后合法')
    await run.until(p => p.kind === 'verifying', '重填后 verifying', 200)
    await sleep(150)
    assert.equal(run.phase().kind, 'verifying', '缓冲里旧的 Invalid code 不让新提交立刻被判无效')
    t.emit(CLAUDE_INVALID_CHUNK)
    await run.until(p => awaiting(p) && p.codeRejected === true, '第二次被拒')

    assert.equal(session.submitCode('good-code-3'), 'ok')
    assert.equal((await run.until(p => p.kind === 'done', 'done') as Extract<Phase, { kind: 'done' }>).ok, true)
    assert.deepEqual(t.writes, [execWrite(CLAUDE_COMMAND), 'bad-code-1\r', 'good-code-2\r', 'good-code-3\r'], '写入只有 exec 命令与校验过的授权码 + 回车')
    assert.equal(world.rechecks(), 1)
    assertClosed(world, t)
    assertNoSidebar(world)
    assert.deepEqual(run.errors, [])
    const leaked = run.consoleLines.filter(l => /bad-code-1|good-code-2|good-code-3|state=f046-test-state|code_challenge=/u.test(l))
    assert.deepEqual(leaked, [], '控制台不记授权码与网址查询串（NFR-001）')
  })
})

test('结束但没登录成功：CLI 输出原因后退出、recheck 读不出登录态（undefined）→ done ok=false，reason 含 CLI 最后一句', TODO, async () => {
  await withLogin({ login: CODEX_SCRIPT, recheck: undefined }, 'codex', async run => {
    await run.until(p => awaiting(p) && p.code !== undefined, '显示网址与一次性码')
    const t = only(run.world)
    t.emit('\r\nError: device code expired before authorization\r\n')
    t.exit()
    const done = await run.until(p => p.kind === 'done', 'done') as Extract<Phase, { kind: 'done' }>
    assert.equal(done.ok, false)
    assert.match(done.reason ?? '', /device code expired before authorization/u, 'reason 取 CLI 输出的最后一句')
    assert.equal(run.world.rechecks(), 1)
    assertClosed(run.world, t)
  })
})

// ---------------------------------------------------------------- 授权码（AC-011）

const badInputs: readonly [string, string][] = [
  ['空串', ''],
  ['只有空白', '   \t '],
  ['中间换行', 'ab\ncd'],
  ['中间回车', 'ab\rcd'],
  ['制表符', 'ab\tcd'],
  ['ESC', 'ab\u001b[2Jcd'],
  ['NUL', 'ab\u0000cd'],
  ['DEL', 'ab\u007fcd'],
  ['C1 CSI', 'ab\u009bcd'],
  ['超过 512 字符', 'a'.repeat(513)],
]

test('submitCode 校验：空、换行 / 回车、任何控制字符、trim 后超过 512 字符一律 invalid-input、不写入、阶段不变；512 字符与首尾空白（含末尾换行）照收', TODO, async () => {
  await withLogin({ login: CLAUDE_SCRIPT }, 'claude-code', async run => {
    const before = await run.until(p => awaiting(p) && p.needsCode, '待输入授权码')
    const t = only(run.world)
    const writes = t.writes.length
    for (const [name, input] of badInputs) {
      assert.equal(run.session.submitCode(input), 'invalid-input', `${name}：invalid-input`)
      assert.equal(t.writes.length, writes, `${name}：不写入`)
      assert.deepEqual(norm(run.phase()), norm(before), `${name}：阶段不变`)
    }
    const longest = 'a'.repeat(512)
    assert.equal(run.session.submitCode(`  ${longest}\n`), 'ok', 'trim 后 512 字符照收')
    assert.deepEqual(t.writes.slice(writes), [`${longest}\r`], '写入 trim 后的码 + 回车一次')
  })
})

test('submitCode 只在 awaiting-user 且 needsCode 时接受：starting 时、提交后 verifying 时都是 not-waiting、不写入', TODO, async () => {
  await withLogin({ login: CLAUDE_SCRIPT }, 'claude-code', async run => {
    assert.equal(run.phase().kind, 'starting', '前提：刚开始')
    assert.equal(run.session.submitCode('early-code'), 'not-waiting')
    await run.until(p => awaiting(p) && p.needsCode, '待输入授权码')
    const t = only(run.world)
    assert.equal(t.writes.includes('early-code\r'), false, 'starting 时提交的码没写入')
    assert.equal(run.session.submitCode('first-code'), 'ok')
    await run.until(p => p.kind === 'verifying', 'verifying', 200)
    assert.equal(run.session.submitCode('second-code'), 'not-waiting', 'verifying 时不再收')
    assert.deepEqual(t.writes, [execWrite(CLAUDE_COMMAND), 'first-code\r'])
  })
})

test('submitCode：codex 不需要授权码（needsCode=false）时 not-waiting、不写入', TODO, async () => {
  await withLogin({ login: CODEX_SCRIPT }, 'codex', async run => {
    const shown = await run.until(p => awaiting(p) && p.code !== undefined, '显示网址与一次性码')
    assert.equal((shown as Extract<Phase, { kind: 'awaiting-user' }>).needsCode, false, '前提：codex 不需要贴码')
    assert.equal(run.session.submitCode('ABCD-EFGH'), 'not-waiting')
    assert.deepEqual(only(run.world).writes, [execWrite(CODEX_COMMAND)])
  })
})

// ---------------------------------------------------------------- 取消（AC-009 / AC-010）

test('取消（等待授权时）：写 \\x03 → 取消订阅 → 卸载 → close；等待宿主确认关闭；重复取消不重复关闭', TODO, async () => {
  let acknowledgeClose!: () => void
  const closeAck = new Promise<void>(resolve => { acknowledgeClose = resolve })
  await withLogin({ login: { ...CLAUDE_SCRIPT, closeAck } }, 'claude-code', async run => {
    await run.until(p => awaiting(p) && p.needsCode, '待输入授权码')
    const t = only(run.world)
    const closed = run.session.cancel()
    assert.ok(closed !== undefined, '等待已建终端释放')
    let released = false
    const observed = closed.then(() => { released = true })
    await sleep(150)
    assert.equal(t.writes.at(-1), '\x03', '写 Ctrl+C 结束登录进程')
    assert.deepEqual(t.writes, [execWrite(CLAUDE_COMMAND), '\x03'])
    assert.ok(at(run.world.log, 'login.write:"\\u0003"') < at(run.world.log, 'login.close'), '先写 Ctrl+C 再关闭')
    assertClosed(run.world, t)
    assert.equal(released, false, '界面卸载后，宿主尚未释放名额')
    assert.equal(run.session.cancel(), closed, '重复取消等待同一次关闭')
    acknowledgeClose()
    await observed
    assert.equal(t.closeArgs.length, 1, '重复取消不重复关闭')
    assert.equal(run.world.rechecks(), 0, '取消不重新检查')
    assert.equal(run.session.submitCode('late-code'), 'not-waiting', '取消后不再收授权码')
    assertNoSidebar(run.world)
    assert.deepEqual(run.errors, [])
  })
})

test('取消（刚开始、终端还没就绪）：之后不再写 exec 命令；建过的登录终端都关闭；不调 recheck', TODO, async () => {
  await withLogin({ login: { ...CODEX_SCRIPT, readyAt: 60 } }, 'codex', async run => {
    assert.equal(run.phase().kind, 'starting', '前提：刚开始')
    run.session.cancel()
    await sleep(400)
    for (const t of run.world.terminals) {
      assert.ok(t.writes.every(w => w === '\x03'), `没有写 exec 命令：${JSON.stringify(t.writes)}`)
      assert.equal(t.closeArgs.length, 1, '建过的登录终端已关闭')
    }
    assert.equal(run.world.rechecks(), 0)
    assert.deepEqual(run.errors, [])
  })
})

test('每次登录都用新的登录终端（key / contentId 各不相同）', TODO, async () => {
  const keys: string[] = []
  for (let i = 0; i < 2; i++) {
    await withLogin({ login: CODEX_SCRIPT }, 'codex', async run => {
      await run.until(p => awaiting(p), '显示网址')
      const t = only(run.world)
      keys.push(`${String(t.args[1])} ${String(t.args[2])}`)
      run.session.cancel()
    })
  }
  assert.equal(new Set(keys).size, 2, `两次登录的 key 不同：${keys.join(' / ')}`)
})

// ---------------------------------------------------------------- 降级（design §7 改版降级）

test('degradeReasonOf：新增 login-no-url「终端不可用：20 秒内没有拿到授权网址」', TODO, async () => {
  const { degradeReasonOf } = await importClient('host-terminal.ts', 'T026', ['degradeReasonOf']) as { degradeReasonOf(c: string, d?: string): string }
  assert.equal(degradeReasonOf('login-no-url'), '终端不可用：20 秒内没有拿到授权网址')
})

test('降级 · 拿不到授权网址（只出现白名单外网址）：urlTimeoutMs 后 failed login-no-url，从不进 awaiting-user，关闭登录终端，不 recheck', TODO, async () => {
  const evil = { afterExec: [{ at: 5, data: `exec ${CODEX_COMMAND}\r\n1. Open this link in your browser and sign in to your account\r\n   https://auth.openai.com.evil.test/codex/device\r\n` }] }
  await withLogin({ login: evil }, 'codex', async run => {
    assert.match(evil.afterExec[0]?.data ?? '', /evil\.test/u, '前提：只有伪造域名网址')
    const failed = await run.until(p => p.kind === 'failed', 'failed', 2000)
    assert.equal(await reasonOf(failed), '终端不可用：20 秒内没有拿到授权网址')
    const t = only(run.world)
    const wroteAt = at(run.world.log, 'login.write:')
    assert.ok(wroteAt >= 0, '前提：已写 exec 命令')
    assert.ok(Date.now() - run.startedAt >= 350, '等满 urlTimeoutMs（400 ms）才判定')
    assert.equal(run.seen.some(p => p.kind === 'awaiting-user'), false, '白名单外网址不显示「打开授权页」')
    assert.equal(t.closeArgs.length, 1, '关闭登录终端')
    assert.equal(run.world.rechecks(), 0)
  })
})

const degradeCases: readonly { name: string; o: LoginWorldOptions; reason: string | RegExp; viewCreated: boolean }[] = [
  { name: 'webTerminals 未注入', o: { omit: ['webTerminals'] }, reason: '终端不可用：dsh 终端插件未启用', viewCreated: false },
  { name: 'uiWorkspace 未注入', o: { omit: ['uiWorkspace'] }, reason: '终端不可用：dsh 工作区服务不可用', viewCreated: false },
  { name: 'workspaces 未注入', o: { omit: ['workspaces'] }, reason: '终端不可用：dsh 工作区服务不可用', viewCreated: false },
  { name: 'profileDir 缺失', o: { profileDir: null }, reason: '终端不可用：读不到 Orkest 的 profile 目录', viewCreated: false },
  { name: 'connectWorkspace 抛错', o: { fail: { connect: 'session/create-refused: probe-connect' } }, reason: /^终端不可用：建不了终端会话（.*probe-connect.*）$/u, viewCreated: false },
  { name: '登录终端报 terminalLimit', o: { login: { ...CODEX_SCRIPT, fail: 'terminalLimit' } }, reason: '终端不可用：主机终端会话已开满 8 个终端，请在该会话页的右栏关闭不用的终端后重试', viewCreated: true },
  { name: '登录终端一直不可写', o: { login: { ...CODEX_SCRIPT, fail: 'neverWritable' } }, reason: '终端不可用：终端 10 秒内没有就绪', viewCreated: true },
]

for (const c of degradeCases) {
  test(`降级 · ${c.name}：failed，原因经 degradeReasonOf；不写命令、不 recheck；建过的登录终端关闭`, TODO, async () => {
    await withLogin(c.o, 'codex', async run => {
      if (c.o.omit !== undefined) for (const k of c.o.omit) assert.equal(run.world.deps[k], undefined, `前提：${k} 未注入`)
      if (c.o.profileDir === null) assert.equal(run.world.deps.profileDir, undefined, '前提：profileDir 缺失')
      const failed = await run.until(p => p.kind === 'failed', 'failed', 2000)
      const text = await reasonOf(failed)
      if (typeof c.reason === 'string') assert.equal(text, c.reason)
      else assert.match(text, c.reason)
      assert.equal(run.world.terminals.length > 0, c.viewCreated, c.viewCreated ? '建了登录终端' : '建视图之前就判定')
      for (const t of run.world.terminals) {
        assert.deepEqual(t.writes, [], '不写入')
        assert.equal(t.closeArgs.length, 1, '关闭登录终端')
      }
      assert.equal(run.world.rechecks(), 0)
      assert.deepEqual(run.errors, [])
    })
  })
}

test('不需要右栏：sidebarRight 未注入时弹窗登录照常到 awaiting-user', TODO, async () => {
  await withLogin({ omit: ['sidebarRight'], login: CODEX_SCRIPT }, 'codex', async run => {
    assert.equal(run.world.deps.sidebarRight, undefined, '前提：sidebarRight 未注入')
    assert.deepEqual(norm(await run.until(p => awaiting(p) && p.code !== undefined, '显示网址与一次性码')), { kind: 'awaiting-user', url: CODEX_URL, code: CODEX_CODE, needsCode: false })
    run.session.cancel()
  })
})

test('专用会话复用 host-terminal 的目录 × 登记逻辑：目录与登记都没有时逐级建目录、登记、在专用工作区 connectWorkspace，不跳转', TODO, async () => {
  await withLogin({ dirs: 'none', registered: false, login: CODEX_SCRIPT }, 'codex', async run => {
    assert.equal(run.world.dirs.has(DEDICATED), false, '前提：目录不在')
    assert.equal(run.world.items.some(i => i.path === DEDICATED), false, '前提：未登记')
    await run.until(p => awaiting(p), '显示网址')
    const log = run.world.log
    assert.equal(count(log, 'createDirectory:'), 2, '逐级建 orkest / host-terminal')
    assert.deepEqual(log.filter(l => l.startsWith('workspaces.create:')), [`workspaces.create:${DEDICATED}`])
    assert.ok(at(log, 'workspaces.create:') < at(log, 'connectWorkspace:ws-dedicated'))
    assertNoSidebar(run.world)
    run.session.cancel()
  })
})

// ---------------------------------------------------------------- 静态（AC-010 / NFR-001）

/** 去掉注释（行注释与块注释；只为扫描用，不求严格）。 */
const stripComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1')

test('AC-010 静态：login-session / login-parse 不落盘、不引用 Remote 门面与 Remote terminal.*、不拉进程、不引用 CLI 凭据路径', TODO, () => {
  for (const file of ['login-session.ts', 'login-parse.ts']) {
    const path = join(SRC, file)
    assert.ok(existsSync(path), `${file} 尚未提供（T025a / T026）`)
    const code = stripComments(readFileSync(path, 'utf8'))
    assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|document\.cookie/u, `${file}：解析结果只在内存，不进存储`)
    assert.doesNotMatch(code, /\bctx\s*\.\s*remote\b|@Remote\b|\bremote\s*\.\s*\w+\s*\(/u, `${file}：不引用 Remote 门面`)
    assert.doesNotMatch(code, /['"`]terminal\/|\bterminal\s*\.\s*(follow|write|create|close)\b/u, `${file}：不调 Remote terminal.*`)
    assert.doesNotMatch(code, /child_process|node:fs|['"`]fs['"`]/u, `${file}：不拉进程、不读写文件`)
    assert.doesNotMatch(code, /(?:^|[\s'"`/~])\.(?:codex|claude)\b|auth\.json|\.credentials\.json/imu, `${file}：不引用 CLI 凭据路径`)
  }
})

// ---------------------------------------------------------------- 代码检视 Round 1 回归（F046-CODE-001 / 004 / 003 附带）

test('F046-CODE-001：页面卸载（pagehide）即取消——写 Ctrl+C、关闭登录终端一次；结束后摘掉监听，再派发不重复关闭', async () => {
  const g = globalThis as unknown as { addEventListener?: (t: string, l: () => void) => void; removeEventListener?: (t: string, l: () => void) => void }
  const saved = { add: g.addEventListener, remove: g.removeEventListener }
  const handlers = new Set<() => void>()
  g.addEventListener = (t, l) => { if (t === 'pagehide') handlers.add(l) }
  g.removeEventListener = (t, l) => { if (t === 'pagehide') handlers.delete(l) }
  try {
    await withLogin({ login: CODEX_SCRIPT }, 'codex', async run => {
      await run.until(p => awaiting(p), '显示网址与一次性码')
      assert.equal(handlers.size, 1, '登录进行中挂了 pagehide 监听')
      const t = only(run.world)
      for (const h of new Set(handlers)) h()
      await sleep(100)
      assert.equal(t.writes.at(-1), '\x03', 'pagehide 写 Ctrl+C')
      assertClosed(run.world, t)
      assert.equal(handlers.size, 0, '结束后摘掉 pagehide 监听')
      assert.equal(run.world.rechecks(), 0, '页面卸载不重新检查')
    })
  } finally {
    g.addEventListener = saved.add
    g.removeEventListener = saved.remove
  }
})

test('F046-CODE-001：正常结束（CLI 退出）后也摘掉 pagehide 监听', async () => {
  const g = globalThis as unknown as { addEventListener?: (t: string, l: () => void) => void; removeEventListener?: (t: string, l: () => void) => void }
  const saved = { add: g.addEventListener, remove: g.removeEventListener }
  const handlers = new Set<() => void>()
  g.addEventListener = (t, l) => { if (t === 'pagehide') handlers.add(l) }
  g.removeEventListener = (t, l) => { if (t === 'pagehide') handlers.delete(l) }
  try {
    await withLogin({ login: CODEX_SCRIPT, recheck: { signedIn: true } }, 'codex', async run => {
      await run.until(p => awaiting(p), '显示网址')
      only(run.world).exit()
      await run.until(p => p.kind === 'done', 'done')
      assert.equal(handlers.size, 0)
    })
  } finally {
    g.addEventListener = saved.add
    g.removeEventListener = saved.remove
  }
})

test('F046-CODE-004：输出超过缓冲上限（64 KiB）后提交授权码，CLI 回「无效」仍能判出、回到待输入', async () => {
  await withLogin({ login: { ...CLAUDE_SCRIPT, onCode: () => ({ data: CLAUDE_INVALID_CHUNK }) } }, 'claude-code', async run => {
    await run.until(p => awaiting(p) && p.needsCode, '待输入授权码')
    const t = only(run.world)
    t.emit(`${'x'.repeat(70 * 1024)}\r\n`)
    await sleep(60)
    assert.equal(run.session.submitCode('bad-code'), 'ok')
    const back = await run.until(p => awaiting(p) && p.codeRejected === true, '缓冲滑动后仍判出无效')
    assert.equal((back as Extract<Phase, { kind: 'awaiting-user' }>).url, CLAUDE_URL, '网址仍是原官方网址')
  })
})

test('F046-CODE-003 附带：登录终端以 info.state = failed 结束，同样关闭并重新检查一次', async () => {
  await withLogin({ login: CODEX_SCRIPT, recheck: undefined }, 'codex', async run => {
    await run.until(p => awaiting(p), '显示网址')
    const t = only(run.world)
    t.crash()
    const done = await run.until(p => p.kind === 'done', 'done')
    assert.equal((done as Extract<Phase, { kind: 'done' }>).ok, false)
    assertClosed(run.world, t)
    assert.equal(run.world.rechecks(), 1)
  })
})
