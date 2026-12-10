/**
 * F046 T903 / T905 [TEST]（`US-003`、`AC-005` / `AC-007` / `AC-008`；兼作 T003 / T004 / T005 / T006 / T021 的 verify）——
 * 验收轨，只依据 spec 与 design §2 / §4 / §5 / §7 的公开约定，不读 F046 产品实现。替身服务见 `./host-terminal-support.ts`。
 *
 * 被测接口（实现轨照此实现）：
 * - `packages/core-ui/src/client/host-terminal.ts`：`openLoginTerminal({ executorId, command, deps }): Promise<OpenOutcome>`、
 *   `degradeReasonOf(case, detail?): string`（「终端不可用：」+ design §7「原因文案」）。
 * - `packages/core-ui/src/client/runtime-focus.ts`：`writeRuntimeFocus(mark)`、`takeRuntimeFocus()`（取出即清除）。
 *
 * 验收轨对公开约定的补充假设（约定没写到、断言又需要的，实现轨照此实现；有异议在检视里提）：
 * 1. 降级结果带可选 `detail?: string`（`workspace-failed` / `session-failed` 的 dsh 错误摘要、`terminal-failed` 的 issue），
 *    界面原因 = `degradeReasonOf(outcome.case, outcome.detail)`。断言只比原因文案，不比 `case` 取值（T903）。
 * 2. 跳转后降级与中断写进焦点标记的 `notice`：降级为 `{ case, detail? }`（同第 1 条，原因按同一函数还原），中断为 `'interrupted'`。
 * 3. 服务缺失（终端插件 / 工作区服务）与 profile 目录缺失在**任何副作用之前**判定：不建目录、不登记工作区、不建会话、不跳转。
 * 4. 「用户自行切走」= 右栏挂到该会话之后，`sidebarRight.mounted` 变成别的会话或 `undefined`（选回 Orkest 面板时右栏卸载）。
 * 5. 「新出现的 terminal tab」= `openTab` 之后 `tabsIn(sessionId)` 里多出来的那个 kind 为 `terminal` 的 tab（会话里预置了一个旧终端 tab）；
 *    视图实参 = `(sessionId, tab.id, occurrence.navigation.getSnapshot().address, params.terminalId, params.shellPath)`
 *    （与 `ui-sidebar-terminal/src/client/index.ts:39-49` 同一推导；替身里 `TabRecord.contentId` 故意与导航地址不同）。
 * 6. `deps.timing` 覆盖等待上限（本文件统一缩短，见支架）；原因文案里的「10 秒」是固定文案，不随 timing 变。
 *
 * **F046 改版（用户 2026-11-22）口径变更**（spec UX-003 / FR-008）：原「UX-003 / AC-008：登录入口界面没有授权码类输入框」改为
 * 「登录入口界面（含弹窗）只有一个输入框——Claude Code 的授权码输入框（`data-login-code-input`），且关闭自动填充（`autocomplete="off"`）
 * 与拼写检查；没有 textarea / contentEditable，也不引用 Remote 门面」。扫描范围从「含 `data-login-terminal` 的 .tsx」扩到所有含登录锚点的
 * .tsx（弹窗是新文件）。其余用例（兜底路径）不受影响。该例挂 `todo` 等 T027。
 *
 * 红灯期（2026-11-22）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不得改（Phase 0 纪律）。
 * 每个用例先断言场景前提（替身世界的目录 / 登记 / 注入现状），再调被测接口——失败只能落在被测接口上。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { COMMAND, DEDICATED, PROFILE_DIR, SCRIPTS, at, count, createWorld } from './host-terminal-support.ts'
import type { World, WorldOptions } from './host-terminal-support.ts'

type Outcome =
  | { readonly kind: 'opened' }
  | { readonly kind: 'degraded'; readonly case: string; readonly stage: 'before-jump' | 'after-jump'; readonly detail?: string }
  | { readonly kind: 'interrupted' }

interface HostTerminalApi {
  openLoginTerminal(input: { readonly executorId: string; readonly command: string; readonly deps: Record<string, unknown> }): Promise<Outcome>
  degradeReasonOf(c: string, detail?: string): string
}

interface RuntimeFocusApi {
  writeRuntimeFocus(mark: unknown): void
  takeRuntimeFocus(): unknown
}

const SRC = fileURLToPath(new URL('../src/client/', import.meta.url))

/** 动态加载尚未提供的模块：缺模块 / 缺导出时失败在这一句上（不让整个文件加载失败）。 */
async function load<T>(file: string, task: string, names: readonly string[]): Promise<T> {
  let mod: Record<string, unknown>
  try { mod = await import(new URL(`../src/client/${file}`, import.meta.url).href) as Record<string, unknown> }
  catch (e) { return assert.fail(`${file} 尚未提供（${task}）：${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)}`) }
  for (const n of names) assert.equal(typeof mod[n], 'function', `${file} 尚未导出 ${n}（${task}）`)
  return mod as unknown as T
}

const hostTerminal = (): Promise<HostTerminalApi> => load<HostTerminalApi>('host-terminal.ts', 'T004', ['openLoginTerminal', 'degradeReasonOf'])
const sleep = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })

interface Run { readonly api: HostTerminalApi; readonly world: World; readonly outcome: Outcome; readonly elapsed: number; readonly errors: readonly unknown[] }

/** 跑一次打开链路：收集未捕获异常；返回后再等一会儿，迟到的写入也记得到。 */
async function run(world: World, api: HostTerminalApi, executorId = 'codex'): Promise<Run> {
  const errors: unknown[] = []
  const onError = (e: unknown): void => { errors.push(e) }
  process.on('unhandledRejection', onError)
  process.on('uncaughtException', onError)
  const started = Date.now()
  try {
    const outcome = await api.openLoginTerminal({ executorId, command: COMMAND, deps: world.deps })
    const elapsed = Date.now() - started
    await sleep(120)
    return { api, world, outcome, elapsed, errors }
  } finally {
    process.off('unhandledRejection', onError)
    process.off('uncaughtException', onError)
    world.stop()
  }
}

function timing(world: World, patch: Record<string, number>): void {
  world.deps.timing = { ...(world.deps.timing as Record<string, number>), ...patch }
}

/** 降级的界面原因（只经 `degradeReasonOf`，不看 `case` 取值）。 */
function reasonOf(r: Run): string {
  assert.equal(r.outcome.kind, 'degraded', `应降级：${JSON.stringify(r.outcome)}；步骤 ${r.world.log.join(' → ')}`)
  const o = r.outcome as Extract<Outcome, { kind: 'degraded' }>
  return r.api.degradeReasonOf(o.case, o.detail)
}

/** 所有降级的共同点：结果不抛、无未捕获异常、一个字也没写进终端；跳转前 / 后各自的表现。 */
function assertDegraded(r: Run, stage: 'before-jump' | 'after-jump', reason: string | RegExp): void {
  const text = reasonOf(r)
  if (typeof reason === 'string') assert.equal(text, reason)
  else assert.match(text, reason)
  assert.ok(text.startsWith('终端不可用：'), 'UX-002：以「终端不可用：」开头')
  assert.equal((r.outcome as { stage?: string }).stage, stage)
  assert.deepEqual(r.world.writes, [], '降级时不写终端')
  assert.deepEqual(r.errors, [], '无未捕获异常')
  if (stage === 'before-jump') {
    assert.equal(count(r.world.log, 'openSession'), 0, '跳转前的失败不跳转')
    assert.equal(count(r.world.log, 'returnToRuntime'), 0, '留在运行时页')
  } else {
    assert.equal(count(r.world.log, 'returnToRuntime'), 1, '跳转后的失败切回运行时页')
    assert.ok(at(r.world.log, 'openSession') < at(r.world.log, 'returnToRuntime'))
    const notice = (r.world.focus.at(-1) as { executorId?: string; notice?: { case: string; detail?: string } } | undefined)
    assert.equal(notice?.executorId, 'codex', '焦点标记指向该执行器 tab')
    assert.equal(typeof notice?.notice, 'object', `焦点标记带降级 notice：${JSON.stringify(notice)}`)
    assert.equal(r.api.degradeReasonOf(notice?.notice?.case ?? '', notice?.notice?.detail), text, '运行时页显示同一原因')
  }
}

const TODO_T004 = {}
const TODO_T005 = {}
const TODO_T021 = {}
const TODO_T905 = {}
const TODO_T027 = {}

// ---------------------------------------------------------------- 主链（T004 / T003）

test('主链：确保专用工作区 → connectWorkspace → 写焦点 {recheck:true} → 解除回选守卫与归档回选 → openSession → 右栏挂载后开新终端 tab → 按右栏推导取视图 → 只写一次命令', TODO_T004, async () => {
  const world = createWorld({ dirs: 'both', registered: true })
  assert.ok(world.dirs.has(DEDICATED) && world.items.some(i => i.path === DEDICATED), '前提：目录在、工作区已登记')
  const r = await run(world, await hostTerminal())
  assert.deepEqual(r.outcome, { kind: 'opened' }, `步骤：${world.log.join(' → ')}`)
  const log = world.log
  assert.ok(at(log, 'connectWorkspace:ws-dedicated') >= 0, '在专用工作区里 connectWorkspace')
  const jump = at(log, 'openSession:')
  assert.equal(log[jump], `openSession:${world.sessionId ?? ''}`, '跳到 connectWorkspace 给出的会话')
  for (const before of ['connectWorkspace:', 'writeFocus:', 'releaseRailGuard', 'cancelArchiveKeeper']) assert.ok(at(log, before) >= 0 && at(log, before) < jump, `${before} 在跳转之前`)
  const mark = world.focus[0] as { executorId?: string; recheck?: unknown; notice?: unknown }
  assert.deepEqual([mark.executorId, mark.recheck, mark.notice], ['codex', true, undefined], '跳转前写 { executorId, recheck: true }')
  assert.ok(at(log, 'openTab:terminal') > at(log, 'mounted:'), '右栏挂载之后才开终端 tab')
  assert.match(log[at(log, 'openTab:terminal')] ?? '', /"preferNewPane":true/u, 'openTab("terminal", { preferNewPane: true })')
  assert.ok(at(log, 'view:') > at(log, 'openTab:terminal'))
  assert.deepEqual(world.writes.map(w => w.data), [COMMAND], '只写一次、内容就是命令')
  assert.doesNotMatch(world.writes[0]?.data ?? '', /[\r\n]/u, '不写回车换行')
  assert.equal(count(log, 'openSession'), 1)
  assert.equal(count(log, 'returnToRuntime'), 0, '成功时不切回')
  assert.equal(world.focus.length, 1, '成功时焦点标记只写一次（跳转前那次）')
  assert.deepEqual(r.errors, [])
})

test('写入时机：可写后等快照之后的 output 帧，最后一帧之后静止 quietMs 才写', TODO_T004, async () => {
  const world = createWorld({ script: SCRIPTS.normal })
  assert.equal(SCRIPTS.normal?.at(-1)?.at, 60, '前提：最后一帧 output 在视图调起后 60 ms')
  const r = await run(world, await hostTerminal())
  assert.deepEqual(r.outcome, { kind: 'opened' })
  const w = world.writes[0]
  assert.ok(w !== undefined && world.viewAt !== undefined && world.lastRevisionAt !== undefined)
  assert.ok(w.at - world.viewAt >= 60, `等到 output 帧之后才写（写于 ${String(w.at - world.viewAt)} ms）`)
  assert.ok(w.at - world.lastRevisionAt >= 35, `最后一帧之后静止约 40 ms 才写（实际 ${String(w.at - world.lastRevisionAt)} ms）`)
})

test('一直没有 output 帧：自可写起等到上限（outputCapMs）即写，不无限等', TODO_T004, async () => {
  const world = createWorld({ script: SCRIPTS.snapshotOnly })
  timing(world, { outputCapMs: 150 })
  assert.equal(SCRIPTS.snapshotOnly?.length, 1, '前提：只有快照帧')
  const r = await run(world, await hostTerminal())
  assert.deepEqual(r.outcome, { kind: 'opened' })
  const w = world.writes[0]
  assert.ok(w !== undefined && world.viewAt !== undefined, '到上限仍写入')
  const sinceWritable = w.at - (world.viewAt + 10)
  assert.ok(sinceWritable >= 130, `快照帧不算 output：等满上限才写（自可写起 ${String(sinceWritable)} ms）`)
  assert.ok(sinceWritable < 600, '到上限即写')
})

// ---------------------------------------------------------------- design §4 目录 × 登记四种状态（T004）

const dirCases: readonly { name: string; o: WorldOptions; created: readonly string[]; registers: boolean }[] = [
  { name: '目录在 · 已登记：直接用该工作区', o: { dirs: 'both', registered: true }, created: [], registers: false },
  { name: '目录不在 · 已登记：逐级重建目录后用原工作区', o: { dirs: 'none', registered: true }, created: [`${PROFILE_DIR}:orkest`, `${PROFILE_DIR}/orkest:host-terminal`], registers: false },
  { name: '目录不在（orkest 在）· 已登记：只补缺的那一级', o: { dirs: 'orkest', registered: true }, created: [`${PROFILE_DIR}/orkest:host-terminal`], registers: false },
  { name: '目录在 · 未登记：workspaces.create({ path })', o: { dirs: 'both', registered: false }, created: [], registers: true },
  { name: '目录不在 · 未登记：逐级建目录，再 workspaces.create', o: { dirs: 'none', registered: false }, created: [`${PROFILE_DIR}:orkest`, `${PROFILE_DIR}/orkest:host-terminal`], registers: true },
]

for (const c of dirCases) {
  test(`目录状态 · ${c.name}`, TODO_T004, async () => {
    const world = createWorld(c.o)
    assert.equal(world.dirs.has(DEDICATED), c.o.dirs === 'both', '前提：目录现状')
    assert.equal(world.items.some(i => i.path === DEDICATED), c.o.registered, '前提：登记现状')
    const r = await run(world, await hostTerminal())
    assert.deepEqual(r.outcome, { kind: 'opened' }, `步骤：${world.log.join(' → ')}`)
    assert.deepEqual(world.log.filter(l => l.startsWith('createDirectory:')).map(l => l.slice('createDirectory:'.length)), c.created, '按条目判断缺哪级、从哪级建（不靠 listDirectory 抛错判断「不在」）')
    assert.deepEqual(world.log.filter(l => l.startsWith('workspaces.create:')), c.registers ? [`workspaces.create:${DEDICATED}`] : [], '只在未登记时登记，路径 = <profileDir>/orkest/host-terminal')
    const connect = at(world.log, 'connectWorkspace:ws-dedicated')
    assert.ok(connect >= 0, '在专用工作区里 connectWorkspace')
    for (const prior of ['createDirectory:', 'workspaces.create:']) assert.ok(at(world.log, prior) < connect, `${prior} 在 connectWorkspace 之前`)
  })
}

// ---------------------------------------------------------------- design §7 降级表九种情形 + interrupted（T005 / T006）

test('降级 · 终端插件未启用（sidebarRight 未注入）：跳转前，原因「dsh 终端插件未启用」，不建任何东西', TODO_T005, async () => {
  const world = createWorld({ omit: ['sidebarRight'] })
  assert.equal(world.deps.sidebarRight, undefined, '前提：sidebarRight 未注入')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'before-jump', '终端不可用：dsh 终端插件未启用')
  for (const side of ['connectWorkspace', 'workspaces.create', 'createDirectory', 'writeFocus']) assert.equal(count(world.log, side), 0, `缺服务先判定，不做 ${side}`)
})

test('降级 · 终端插件未启用（webTerminals 未注入）：同一原因', TODO_T005, async () => {
  const world = createWorld({ omit: ['webTerminals'] })
  assert.equal(world.deps.webTerminals, undefined, '前提：webTerminals 未注入')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'before-jump', '终端不可用：dsh 终端插件未启用')
  assert.equal(count(world.log, 'connectWorkspace'), 0)
})

for (const missing of ['uiWorkspace', 'workspaces'] as const) {
  test(`降级 · 工作区服务不可用（${missing} 未注入）：跳转前，原因「dsh 工作区服务不可用」`, TODO_T005, async () => {
    const world = createWorld({ omit: [missing] })
    assert.equal(world.deps[missing], undefined, `前提：${missing} 未注入`)
    const r = await run(world, await hostTerminal())
    assertDegraded(r, 'before-jump', '终端不可用：dsh 工作区服务不可用')
    for (const side of ['connectWorkspace', 'workspaces.create', 'createDirectory']) assert.equal(count(world.log, side), 0)
  })
}

test('降级 · profile 目录读不到（coreFacts.profileDir 缺失）：跳转前，不建目录', TODO_T005, async () => {
  const world = createWorld({ profileDir: null })
  assert.equal(world.deps.profileDir, undefined, '前提：profileDir 缺失')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'before-jump', '终端不可用：读不到 Orkest 的 profile 目录')
  for (const side of ['connectWorkspace', 'workspaces.create', 'createDirectory', 'listDirectory']) assert.equal(count(world.log, side), 0)
})

// BUG-20261127001（排查 BUG-20261125002 时发现）：e2e 偶发「建不了专用工作区（directory-picker/exists … already exists）」——列目录说不在、建时别处已先建出
for (const name of ['orkest', 'host-terminal'] as const) {
  test(`目录状态 · 建 ${name} 时报「已存在」（别处刚建出）：再列一次确认在，照常打开，不降级（BUG-20261127001）`, async () => {
    const world = createWorld({ dirs: 'none', registered: false, raceCreate: name })
    const r = await run(world, await hostTerminal())
    assert.deepEqual(r.outcome, { kind: 'opened' }, `步骤：${world.log.join(' → ')}`)
    assert.ok(world.dirs.has(DEDICATED), '专用目录在')
    assert.equal(count(world.log, 'connectWorkspace:ws-dedicated'), 1)
  })
}

const workspaceFailures: readonly { name: string; o: WorldOptions; token: string }[] = [
  { name: 'listDirectory 抛错', o: { dirs: 'both', registered: true, fail: { listDirectory: 'directory-unreadable: EACCES probe-list' } }, token: 'probe-list' },
  { name: 'createDirectory 抛错', o: { dirs: 'none', registered: false, fail: { createDirectory: 'directory/create-failed: EACCES probe-mkdir' } }, token: 'probe-mkdir' },
  { name: 'workspaces.create 抛错', o: { dirs: 'both', registered: false, fail: { create: 'workspace/invalid-path: probe-create' } }, token: 'probe-create' },
]

for (const c of workspaceFailures) {
  test(`降级 · 建不了专用工作区（${c.name}）：跳转前，原因带 dsh 错误摘要`, TODO_T005, async () => {
    const world = createWorld(c.o)
    assert.ok(c.o.fail !== undefined, '前提：替身按设定抛错')
    const r = await run(world, await hostTerminal())
    assertDegraded(r, 'before-jump', new RegExp(`^终端不可用：建不了专用工作区（.*${c.token}.*）$`, 'u'))
    assert.equal(count(world.log, 'connectWorkspace'), 0)
  })
}

test('降级 · 建不了终端会话（connectWorkspace 抛错）：跳转前，原因带 dsh 错误摘要', TODO_T005, async () => {
  const world = createWorld({ fail: { connect: 'session/create-refused: probe-connect' } })
  assert.ok(world.dirs.has(DEDICATED), '前提：目录在')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'before-jump', /^终端不可用：建不了终端会话（.*probe-connect.*）$/u)
})

test('降级 · 终端会话页没有打开（openSession 后右栏一直没挂到该会话）：跳转后，切回运行时页', TODO_T005, async () => {
  const world = createWorld({ mount: 'never' })
  assert.equal((world.deps.sidebarRight as { mounted: { getSnapshot(): unknown } }).mounted.getSnapshot(), undefined, '前提：右栏未挂载')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'after-jump', '终端不可用：终端会话页没有打开')
  assert.ok(r.elapsed >= 130, `等满挂载上限（mountTimeoutMs = 150）才判定，实际 ${String(r.elapsed)} ms`)
  assert.equal(count(world.log, 'openTab'), 0)
})

test('降级 · 终端数达上限（issue = terminalLimit）：跳转后，即刻降级不等超时', TODO_T005, async () => {
  const world = createWorld({ script: SCRIPTS.limit })
  timing(world, { writableTimeoutMs: 2000 })
  assert.equal(SCRIPTS.limit?.[0]?.patch.issue, 'terminalLimit', '前提：视图报 terminalLimit')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'after-jump', '终端不可用：主机终端会话已开满 8 个终端，请在该会话页的右栏关闭不用的终端后重试')
  assert.ok(r.elapsed < 1000, `看到 issue 即刻降级（实际 ${String(r.elapsed)} ms，上限 2000）`)
})

test('降级 · 终端起不来（issue = missingTerminal）：跳转后，原因带 issue，即刻降级', TODO_T005, async () => {
  const world = createWorld({ script: SCRIPTS.missing })
  timing(world, { writableTimeoutMs: 2000 })
  assert.equal(SCRIPTS.missing?.[0]?.patch.issue, 'missingTerminal', '前提：视图报 missingTerminal')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'after-jump', '终端不可用：终端起不来（missingTerminal）')
  assert.ok(r.elapsed < 1000)
})

test('降级 · 终端起不来（phase = failed、没有 issue）：跳转后，即刻降级', TODO_T005, async () => {
  const world = createWorld({ script: SCRIPTS.failedNoIssue })
  timing(world, { writableTimeoutMs: 2000 })
  assert.equal(SCRIPTS.failedNoIssue?.[0]?.patch.issue, undefined, '前提：只有 phase = failed')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'after-jump', /^终端不可用：终端起不来/u)
  assert.ok(r.elapsed < 1000)
})

test('降级 · 终端没有就绪（上限内一直不可写）：跳转后，原因「终端 10 秒内没有就绪」', TODO_T005, async () => {
  const world = createWorld({ script: SCRIPTS.neverWritable })
  assert.equal(SCRIPTS.neverWritable?.[0]?.patch.writable, false, '前提：视图一直不可写')
  const r = await run(world, await hostTerminal())
  assertDegraded(r, 'after-jump', '终端不可用：终端 10 秒内没有就绪')
  assert.ok(r.elapsed >= 230, `等满可写上限（writableTimeoutMs = 250）才判定，实际 ${String(r.elapsed)} ms`)
})

for (const to of ['other', 'orkest'] as const) {
  test(`中断 · 等待期间用户自行切走（${to === 'other' ? '切到别的会话' : '选回 Orkest 面板'}）：放弃预填、不拉回，标记 interrupted`, TODO_T005, async () => {
    const world = createWorld({ script: SCRIPTS.neverWritable, away: { at: 20, to } })
    timing(world, { writableTimeoutMs: 1000 })
    assert.ok(world.items.some(i => i.sessionIds.includes('ses-user')), '前提：另有一个用户会话可切')
    const r = await run(world, await hostTerminal())
    assert.deepEqual(r.outcome, { kind: 'interrupted' }, `步骤：${world.log.join(' → ')}`)
    assert.ok(r.elapsed < 800, `切走即放弃，不等可写上限（实际 ${String(r.elapsed)} ms）`)
    assert.deepEqual(world.writes, [], '不预填')
    assert.equal(count(world.log, 'returnToRuntime'), 0, '不把用户拉回')
    assert.equal(count(world.log, 'openSession'), 1, '不再跳回会话页')
    assert.equal((world.focus.at(-1) as { notice?: unknown } | undefined)?.notice, 'interrupted', '焦点标记 notice = interrupted（下次进运行时页提示一次）')
    assert.deepEqual(r.errors, [])
  })
}

// ---------------------------------------------------------------- 运行时焦点标记（T021）

test('runtime-focus：写入即覆盖、取出即清除、只在内存', TODO_T021, async () => {
  const focus = await load<RuntimeFocusApi>('runtime-focus.ts', 'T021', ['writeRuntimeFocus', 'takeRuntimeFocus'])
  focus.takeRuntimeFocus()
  assert.equal(focus.takeRuntimeFocus(), undefined, '前提：清空后没有标记')
  focus.writeRuntimeFocus({ executorId: 'codex', recheck: true })
  focus.writeRuntimeFocus({ executorId: 'claude-code', recheck: true, notice: 'interrupted' })
  assert.deepEqual(focus.takeRuntimeFocus(), { executorId: 'claude-code', recheck: true, notice: 'interrupted' }, '后写覆盖先写')
  assert.equal(focus.takeRuntimeFocus(), undefined, '取出即清除：再进运行时页不重复检查')
  const source = readFileSync(join(SRC, 'runtime-focus.ts'), 'utf8')
  assert.doesNotMatch(stripComments(source), /localStorage|sessionStorage|indexedDB/u, '只在内存：刷新页面即丢失（FR-004）')
})

// ---------------------------------------------------------------- 结构断言段（T905：AC-007 / AC-008）

/** 去掉注释（行注释与块注释；只为扫描用，不求严格）。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1')
}

function sourceOf(file: string, task: string): string {
  const path = join(SRC, file)
  assert.ok(existsSync(path), `${file} 尚未提供（${task}）`)
  return readFileSync(path, 'utf8')
}

/** core-ui 客户端里渲染登录入口的源文件（含任一登录锚点的 .tsx：兜底路径 `data-login-terminal*`、改版的「登录」与弹窗）。 */
function loginUiFiles(): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[]).map(String).filter(f => f.endsWith('.tsx'))
    .filter(f => /data-login-(?:terminal|start|dialog|use-terminal|relogin-|code-input)/u.test(readFileSync(join(SRC, f), 'utf8')))
}

const ALLOWED_READS = new Set(['state.writable', 'state.phase', 'state.issue', 'state.render', 'render.revision', 'render.frame', 'frame.type'])

test('AC-007 运行期：终端视图只读五个状态字段、不读帧数据；只调 view / write；视图实参与右栏同一推导；只写一次命令', TODO_T905, async () => {
  const world = createWorld()
  const r = await run(world, await hostTerminal())
  assert.deepEqual(r.outcome, { kind: 'opened' }, `前提：打开成功（步骤 ${world.log.join(' → ')}）`)
  assert.ok(world.reads.size > 0, '前提：读过视图状态')
  assert.deepEqual([...world.reads].filter(k => !ALLOWED_READS.has(k)), [], '只读 writable / phase / issue / render.revision / render.frame.type')
  assert.deepEqual([...world.touched].filter(k => k.startsWith('view.') && k !== 'view.state' && k !== 'view.write'), [], '视图上只用 state 与 write')
  assert.deepEqual([...world.touched].filter(k => k.startsWith('webTerminals.') && k !== 'webTerminals.view'), [], 'webTerminals 只用 view（不 close / retainTabs）')
  const e = world.expected
  assert.ok(e !== undefined && world.viewCalls.length > 0)
  for (const call of world.viewCalls) assert.deepEqual(call, [world.sessionId, e.tabId, e.address, e.terminalId, e.shellPath], '不另建视图：(sessionId, tab.id, navigation.address, params.terminalId, params.shellPath)')
  assert.deepEqual(world.writes.map(w => w.data), [COMMAND])
})

test('AC-007 / AC-008 静态：打开链路不引用 Remote 门面与 Remote terminal.*、不碰凭据路径与子进程、不读帧数据、不写回车换行', TODO_T905, () => {
  for (const file of ['host-terminal.ts', 'host-terminal-workspace.ts', 'runtime-focus.ts']) {
    const code = stripComments(sourceOf(file, 'T004 / T007 / T021'))
    assert.doesNotMatch(code, /\bctx\s*\.\s*remote\b|@Remote\b|\bremote\s*\.\s*\w+\s*\(/u, `${file}：不引用 ctx.remote / @Remote（AC-008）`)
    assert.doesNotMatch(code, /['"`]terminal\/|\bterminal\s*\.\s*(follow|write|create|close)\b/u, `${file}：不调 Remote terminal.*`)
    assert.doesNotMatch(code, /child_process|node:fs|['"`]fs['"`]/u, `${file}：不拉进程、不读写文件`)
    assert.doesNotMatch(code, /\.codex\b|\.claude\b|auth\.json|credentials/iu, `${file}：不引用 CLI 凭据路径`)
    assert.doesNotMatch(code, /\.frame\b(?!\s*\??\.\s*type\b)/u, `${file}：只读 frame.type，不读帧数据`)
    assert.doesNotMatch(code, /\.write\([^)]*(\\r|\\n|\\u000[ad]|\\x0[ad])/iu, `${file}：写入不含回车换行`)
  }
})

test('UX-003 / AC-008 / AC-011：登录入口界面只有授权码输入框（data-login-code-input，autocomplete="off"、关拼写检查），没有其它输入框，也不引用 Remote 门面', TODO_T027, () => {
  const files = loginUiFiles()
  assert.ok(files.some(f => readFileSync(join(SRC, f), 'utf8').includes('data-login-dialog')), '登录弹窗尚未提供（T027：含 data-login-dialog 锚点的 .tsx）')
  const inputs: string[] = []
  for (const f of files) {
    const code = stripComments(readFileSync(join(SRC, f), 'utf8'))
    inputs.push(...(code.match(/<input\b[\s\S]*?\/>/gu) ?? []))
    assert.doesNotMatch(code, /<textarea\b|contentEditable/u, `${f}：没有多行 / 可编辑区域`)
    assert.doesNotMatch(code, /\bctx\s*\.\s*remote\b|@Remote\b/u, `${f}：不引用 Remote 门面`)
  }
  assert.equal(inputs.length, 1, `恰一个输入框（Claude Code 的授权码）：${inputs.join(' | ')}`)
  const input = inputs[0] ?? ''
  assert.match(input, /data-login-code-input/u, '唯一的输入框是授权码输入框')
  assert.match(input, /auto[cC]omplete=(?:["']off["']|\{\s*["']off["']\s*\})/u, 'autocomplete="off"')
  assert.match(input, /spell[cC]heck=(?:\{\s*false\s*\}|["']false["'])/u, '关闭拼写检查')
})

test('F046-CODE-006：openSession 同步抛错（跳转前降级）时清掉已写的焦点标记，下次进运行时面不误切 tab、不误检查', async () => {
  const world = createWorld({ fail: { openSession: 'navigation/refused: probe-open' } })
  const r = await run(world, await hostTerminal())
  assert.match(reasonOf(r), /^终端不可用：建不了终端会话（.*probe-open.*）$/u)
  assert.equal((r.outcome as { stage?: string }).stage, 'before-jump', 'openSession 没成功 = 没跳走')
  assert.deepEqual(world.writes, [])
  assert.equal(count(world.log, 'returnToRuntime'), 0)
  assert.ok(at(world.log, 'clearFocus') > at(world.log, 'writeFocus:'), '写过的焦点标记在降级时清掉')
  assert.equal(world.focus.at(-1), undefined, '最后状态：没有焦点标记')
})
