/**
 * F047 T903 [TEST]（`AC-003`、`AC-008`、`FR-003`、`FR-008`、`UX-003`、`NFR-004`；兼作 T005 的 verify）—— 只读探测：五态、能力形状核验、
 * 订阅等级与额度说明、探测痕迹清理、拉起时服务名核对。验收轨，只依据 spec 与 design §2 / §4 / §7 的公开约定，不读 F047 产品实现。
 *
 * 被测接口（完整表见 `support/agy-api.ts`）：`profile.ts` 的 `agyProfile({ runner, profileDir, userHome }): AgyProfile`，经
 * `AcpAgentProfile` 现有的 `probe(): Promise<AdapterProbe>`、`runtimeInfo(probe): Promise<AdapterRuntimeInfo>`、`prepareLaunch(input)`
 * 测；`probe.ts` 不另定导出。runner 用 `support/fake-agy.ts` 的 `FakeAgyRunner`（`detect` 给 CLI 结论，`spawn` 交出按 agy 报文配置的
 * 假 ACP 进程；`session/new` 在 `--gemini-dir` 下写会话库与 brain）。
 *
 * 五态（FR-003、design §7 失败映射）与本文件的判据：
 * | 态 | 触发 | 断言 |
 * |---|---|---|
 * | 在线 | `session/new` 成功且有 `_meta.antigravity.tier` | `state = online`；`auth.state = signed_in`；运行时信息里有 `Google AI Pro` 与「agy 不提供额度」 |
 * | 未登录 | `session/new` → `-32000 Authentication required` | `offlineReason` 以 `not_signed_in` 开头且含 UX-003「未登录（Orkest 专用的 agy 目录需要单独登录一次）」；`auth.state = signed_out`；没有模型目录 |
 * | 已登录未引导 | 成功但无 `_meta.antigravity.tier` | 离线；原因含「需要完成首次引导（当前只有免费层模型）」；不以 `not_signed_in` 开头；没有模型目录 |
 * | 缺二进制 | runner 探测 `missing_binary` | 离线、原因以 `missing_binary` 开头；不拉起 ACP 进程 |
 * | 能力形状不符 | 缺 `loadSession` / `resume`、`configOptions` 缺 model / thought_level / mode 任一类、`mode` 无 `default` | 离线、原因以 `incompatible_version` 开头，含版本 `1.5.14` 与缺项名 |
 *
 * 验收轨补充假设（实现轨照此实现）：
 * 1. 探测进程与成员**同一套拉起参数**（#42）：`argv` 恰为成员的 `[<agy>, 'acp', '--disable-telemetry', '--gemini-dir', <私有 .gemini>]`。
 * 2. 探测会话的痕迹位置：`<私有 .gemini>/antigravity-cli/conversations/<sessionId>.db` 与 `<私有 .gemini>/antigravity-cli/brain/<sessionId>/`
 *    （design §2 只写了 `conversations/<id>.db` 与 `brain/<id>/`；用户默认目录的会话库在 `~/.gemini/antigravity-cli/conversations`，R-010 第 6 行，
 *    brain 按同一层推定）；`session/close` 之后删除，别的会话的痕迹不动；探测进程结束。
 * 3. 订阅等级与「agy 不提供额度」进运行时信息（字段名由实现轨定；本文件只断言运行时信息里有这两段文字，界面侧由
 *    `core-ui/tests/runtime-agy-tab.test.ts` 断言）。
 * 4. 逐模型深度目录经 `modelEfforts` 报（同 F040 IR-001）；见 `combos.test.ts`。
 * 5. 登录入口与登录命令属 T015 / T022（`core-ui/tests/runtime-login-terminal.test.ts` 的 agy 用例，登录弹窗），不在本文件。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterRuntimeInfo, AgyProfile, ProfileModule } from './support/agy-api.ts'
import { AGY_PATH, FakeAgyRunner, HANG, load, sessionTraces, waitFor } from './support/fake-agy.ts'
import type { AgyAuth, AgyShape } from './support/fake-agy.ts'

const temp = (tag: string): string => mkdtempSync(join(tmpdir(), `f047-${tag}-`))

function privateDir(): { profileDir: string; gemini: string } {
  const profileDir = temp('prof')
  const gemini = join(profileDir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(profileDir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return { profileDir, gemini }
}

async function setup(auth: AgyAuth = 'online', shape: AgyShape = {}): Promise<{ runner: FakeAgyRunner; profile: AgyProfile; gemini: string; userHome: string }> {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'T005', ['agyProfile'])
  const { profileDir, gemini } = privateDir()
  const runner = new FakeAgyRunner()
  runner.auth = auth
  runner.shape = shape
  const userHome = temp('home')
  return { runner, profile: agyProfile({ runner, profileDir, userHome }), gemini, userHome }
}

const text = (info: AdapterRuntimeInfo): string => JSON.stringify(info)

test('FR-003 / BUG-20261217002 在线：有订阅等级与 agy usage 额度；探测进程与成员同一套参数', async () => {
  const { runner, profile, gemini } = await setup('online')
  const probe = await profile.probe()
  assert.equal(probe.state, 'online', probe.offlineReason)
  assert.equal(probe.capabilities.rate_limits, true, 'BUG-20261217002：在线读到 agy usage 额度')
  const info = await profile.runtimeInfo(probe)
  assert.equal(info.state, 'online')
  assert.equal(info.cliPath, AGY_PATH)
  assert.equal(info.cliVersion, '1.5.14')
  assert.deepEqual(info.auth, { mode: 'cli_login', state: 'signed_in' })
  assert.ok(text(info).includes('Google AI Pro'), 'FR-008：订阅等级取自 session/new._meta.antigravity.tier.name')
  assert.equal(info.rateLimitsUnavailable, undefined)
  assert.deepEqual(info.rateLimits?.map(w => [w.label, w.usedPercent]), [
    ['Gemini · 5h', 14],
    ['Gemini · weekly(7d)', 16],
    ['Claude/GPT · 5h', 0],
    ['Claude/GPT · weekly(7d)', 3],
  ])
  assert.equal(info.hostToolChannel, 'text_block', 'FR-009')
  assert.ok(runner.spawns.length >= 1)
  assert.deepEqual([...runner.spawns[0]!.argv], [AGY_PATH, 'acp', '--disable-telemetry', '--gemini-dir', gemini], '#42：探测与成员同一套拉起参数')
})

test('FR-003 / UX-003 未登录：-32000 Authentication required → not_signed_in、文案按 UX-003、没有模型目录', async () => {
  const { profile } = await setup('not_signed_in')
  const probe = await profile.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^not_signed_in\b/u)
  const info = await profile.runtimeInfo(probe)
  assert.equal(info.state, 'offline')
  assert.ok((info.reason ?? '').includes('未登录（Orkest 专用的 agy 目录需要单独登录一次）'), `UX-003：${info.reason ?? ''}`)
  assert.equal(info.auth?.state, 'signed_out')
  assert.equal(info.availableModels, undefined, '组合不可派工：不报模型目录')
})

test('FR-003 / UX-003 已登录未引导：成功但无订阅等级 → 离线「需要完成首次引导（当前只有免费层模型）」、不是 not_signed_in、没有模型目录', async () => {
  const { profile } = await setup('needs_onboarding')
  const probe = await profile.probe()
  assert.equal(probe.state, 'offline')
  assert.doesNotMatch(probe.offlineReason ?? '', /^not_signed_in\b/u)
  const info = await profile.runtimeInfo(probe)
  assert.equal(info.state, 'offline')
  assert.ok((info.reason ?? '').includes('需要完成首次引导（当前只有免费层模型）'), `UX-003：${info.reason ?? ''}`)
  assert.equal(info.availableModels, undefined)
})

test('边界：缺二进制 → missing_binary 离线、不拉起 ACP 探测进程', async () => {
  const { runner, profile } = await setup('online')
  runner.detection = { executorId: 'agy', state: 'offline', reason: 'missing_binary: 在 PATH 上找不到 agy', observedAt: 1 }
  const probe = await profile.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^missing_binary\b/u)
  assert.equal(runner.spawns.length, 0)
})

const SHAPES: readonly [string, AgyShape, RegExp][] = [
  ['缺 loadSession', { noLoadSession: true }, /loadSession|load/u],
  ['缺 resume', { noResume: true }, /resume/u],
  ['configOptions 缺 thought_level', { noThoughtLevel: true }, /thought_level/u],
  ['configOptions 缺 mode', { noMode: true }, /mode/u],
  ['mode 没有 default', { modesWithoutDefault: true }, /default/u],
]

for (const [what, shape, missing] of SHAPES) {
  test(`AC-008 / NFR-004：能力形状不符（${what}）→ 离线 incompatible_version，原因写版本与缺项`, async () => {
    const { profile } = await setup('online', shape)
    const probe = await profile.probe()
    assert.equal(probe.state, 'offline')
    const reason = probe.offlineReason ?? ''
    assert.match(reason, /^incompatible_version\b/u)
    assert.ok(reason.includes('1.5.14'), `写版本：${reason}`)
    assert.match(reason, missing, `写缺项：${reason}`)
    const info = await profile.runtimeInfo(probe)
    assert.equal(info.availableModels, undefined, '不符即不出组合（不静默降级）')
  })
}

test('FR-003 / #42：探测会话 session/close 后删除其会话库与 brain 目录，别的会话不动；探测进程结束；用户家目录不变', async () => {
  const { runner, profile, gemini, userHome } = await setup('online')
  const other = sessionTraces(gemini, 'keep-0000')
  mkdirSync(join(other.db, '..'), { recursive: true })
  writeFileSync(other.db, 'sqlite')
  mkdirSync(other.brain, { recursive: true })
  await profile.probe()
  const proc = runner.spawns[0]!.proc
  assert.ok(runner.sessionIds.length >= 1, '前提：探测建过会话')
  for (const id of runner.sessionIds) {
    assert.ok(proc.requests('session/close').some(r => r.params?.['sessionId'] === id), `session/close ${id}`)
    const t = sessionTraces(gemini, id)
    assert.equal(existsSync(t.db), false, `删 ${t.db}`)
    assert.equal(existsSync(t.brain), false, `删 ${t.brain}`)
  }
  assert.ok(existsSync(other.db) && existsSync(other.brain), '别的会话的痕迹不动')
  await waitFor(() => proc.exited)
  assert.equal(proc.requests('session/prompt').length, 0, '只读探测不发对话')
  assert.deepEqual(readdirSync(userHome), [], '探测不写用户目录')
})

test('NFR-004：拉起时 checkAgentInfo 核对服务名——Antigravity ACP Server 放过，别的名字返回原因', async () => {
  const { profile } = await setup('online')
  const plan = await profile.prepareLaunch({ workspace: temp('ws') })
  assert.equal(typeof plan.checkAgentInfo, 'function')
  assert.equal(plan.checkAgentInfo?.({ name: 'Antigravity ACP Server', version: '1.5.14' }), undefined)
  assert.match(plan.checkAgentInfo?.({ name: 'Gemini CLI', version: '1.5.14' }) ?? '', /Antigravity ACP Server|Gemini CLI/u)
  assert.ok(plan.checkAgentInfo?.(undefined) !== undefined, '没有 agentInfo 也判不符')
})

test('AC-008：服务名不符的 agy 只读探测同样离线 incompatible_version', async () => {
  const { profile } = await setup('online', { serviceName: 'Something Else' })
  const probe = await profile.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^incompatible_version\b/u)
})

// ---------------------------------------------------------------- 代码检视 F047-CODE-015：探测会话账本

test('F047-CODE-015：上次探测途中被杀留下的探测会话（账本里有 id、痕迹还在）→ 下一次探测开始前补删并清出账本；本次探测会话删完后账本不留', async () => {
  const { runner, profile, gemini } = await setup('online')
  const ledger = join(gemini, '..', 'orkest-probe-sessions.json')
  const stale = sessionTraces(gemini, 'stale-1111')
  mkdirSync(join(stale.db, '..'), { recursive: true })
  writeFileSync(stale.db, 'sqlite')
  mkdirSync(stale.brain, { recursive: true })
  const member = sessionTraces(gemini, 'member-2222') // 不在账本里的成员会话：不动
  writeFileSync(member.db, 'sqlite')
  writeFileSync(ledger, JSON.stringify(['stale-1111']))
  await profile.probe()
  assert.equal(existsSync(stale.db), false, '补删上次遗留的会话库')
  assert.equal(existsSync(stale.brain), false, '补删上次遗留的 brain')
  assert.equal(existsSync(member.db), true, '账本之外的会话不动')
  assert.ok(runner.sessionIds.length >= 1, '前提：本次探测建过会话')
  assert.equal(existsSync(ledger), false, '本次探测会话删完、遗留补删完，账本清空（文件删除）')
})

test('F047-CODE-015：探测会话在 session/new 返回即记进账本（探测卡在下一步时账本里已有该 id）；卡住超时后照样删痕迹、出账', async () => {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'T005', ['agyProfile'])
  const { profileDir, gemini } = privateDir()
  const runner = new FakeAgyRunner()
  const profile = agyProfile({ runner, profileDir, userHome: temp('home'), probeStepMs: 300 })
  const ledger = join(gemini, '..', 'orkest-probe-sessions.json')
  // 拉起即设（同步，无竞态窗口）：建出会话后卡在逐模型读深度。原先等 spawns 出现再设，lab 上替身答得快、探测已跑完（ci:local 实测）
  runner.onSpawn = proc => { proc.handlers.set('session/set_config_option', () => HANG) }
  const probing = profile.probe()
  await waitFor(() => existsSync(ledger))
  const recorded = JSON.parse(readFileSync(ledger, 'utf8')) as string[]
  assert.deepEqual(recorded, runner.sessionIds.slice(0, 1), '建出即记：此时探测尚未结束')
  await probing
  assert.equal(existsSync(ledger), false, '超时后照样删痕迹并出账')
  assert.equal(existsSync(sessionTraces(gemini, recorded[0]!).db), false)
})

test('F047-CODE-015：账本在 .gemini 之外（不影响内容核验）；补删对已不在的痕迹与不安全 id 都按删成处理', async () => {
  const { sweepProbeSessions, PROBE_LEDGER } = await import('../src/probe.ts')
  const { gemini } = privateDir()
  assert.equal(PROBE_LEDGER, 'orkest-probe-sessions.json')
  writeFileSync(join(gemini, '..', PROBE_LEDGER), JSON.stringify(['gone-3333', 'bad id/..']))
  assert.equal(await sweepProbeSessions(gemini), 2, '痕迹已不在也算删成（removeSessionTraces 对不安全 id 不动文件）')
  assert.equal(existsSync(join(gemini, '..', PROBE_LEDGER)), false)
})
