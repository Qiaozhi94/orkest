/**
 * T019 / FR-009 / US-005 / AC-008 —— 账号与额度：`account/read` 登录态、`account/rateLimits/read`
 * 额度窗口，两者并入 `runtimeInfo()`；CLI 缺失时该 adapter 离线且**不影响另一个 adapter**。
 *
 * 额度口径（design §9）：codex 有 `account/rateLimits/read`，拿不到就如实降级并写清原因，
 * 不猜（`resetsAt` 是 epoch **秒**，契约要毫秒，换算写在断言里）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  parseAuthState,
  parseAvailableModels,
  parseRateLimits,
  RATE_LIMITS_NOTE,
} from '../src/account.ts'
import { createCodexAdapter } from '../src/index.ts'
import { asRecord, FakeRunner, offlineDetection, onlineDetection, waitUntil } from './support.ts'

test('T019 / FR-009：account/read → 登录态（chatgpt / apiKey / 未登录）', () => {
  assert.deepEqual(parseAuthState({ account: { type: 'chatgpt', email: 'dev@example.com', planType: 'plus' } }), {
    mode: 'cli_login',
    state: 'signed_in',
  })
  assert.deepEqual(parseAuthState({ account: { type: 'apiKey' }, requiresOpenaiAuth: true }), {
    mode: 'api_key',
    state: 'signed_in',
  })
  assert.deepEqual(parseAuthState({ account: null, requiresOpenaiAuth: true }), {
    mode: 'cli_login',
    state: 'signed_out',
  })
  assert.deepEqual(parseAuthState(undefined), { mode: 'cli_login', state: 'unknown' }, '拿不到就 unknown，不猜 signed_in')
  assert.deepEqual(parseAuthState({}), { mode: 'cli_login', state: 'unknown' })
})

test('T019 / FR-009：account/rateLimits/read → 额度窗口（resetsAt 秒 → 毫秒）', () => {
  const windows = parseRateLimits({
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1789832326 },
      secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1790419126 },
    },
  })

  assert.equal(windows.length, 2)
  assert.deepEqual(windows[0], { label: '5h', usedPercent: 1, resetsAt: 1789832326000 })
  assert.deepEqual(windows[1], { label: 'weekly(7d)', usedPercent: 0, resetsAt: 1790419126000 })
  assert.deepEqual(parseRateLimits({ rateLimits: {} }), [], '没有窗口就如实为空数组，不编')
  assert.deepEqual(parseRateLimits(undefined), [], '拿不到额度就为空数组（由 note 说明口径）')
})

test('T019 / FR-009：model/list → 可用模型（取 id，去重保序，不美化）', () => {
  assert.deepEqual(
    parseAvailableModels({ data: [{ id: 'gpt-5.6-sol' }, { id: 'gpt-5.6-terra' }, { id: 'gpt-5.6-sol' }], nextCursor: null }),
    ['gpt-5.6-sol', 'gpt-5.6-terra'],
  )
  assert.equal(parseAvailableModels({ data: [] }), undefined, '空目录写 undefined，不伪造一个模型名')
  assert.equal(parseAvailableModels(undefined), undefined)
})

test('T019 / FR-009 / AC-008：runtimeInfo 并入路径 / 版本 / 登录 / 额度 / 模型', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const probe = await adapter.probe()

  const info = await adapter.runtimeInfo(probe)

  assert.equal(info.executorId, 'codex')
  assert.equal(info.runtimeId, 'local')
  assert.equal(info.state, 'online')
  assert.equal(info.cliPath, '/opt/codex/bin/codex')
  assert.equal(info.cliVersion, '0.154.0')
  assert.equal(info.versionWarning, undefined, '0.154.0 在已验证范围内不得告警')
  assert.deepEqual(info.auth, { mode: 'cli_login', state: 'signed_in' })
  assert.deepEqual(info.rateLimits, [
    { label: '5h', usedPercent: 1, resetsAt: 1789832326000 },
    { label: 'weekly(7d)', usedPercent: 0, resetsAt: 1790419126000 },
  ])
  assert.equal(info.rateLimitsNote, RATE_LIMITS_NOTE)
  assert.match(info.rateLimitsNote ?? '', /account\/rateLimits\/read/u, '额度口径必须写清来源')
  assert.deepEqual(info.availableModels, ['gpt-5.6-sol', 'gpt-5.6-terra'])

  // 账户查询用的是**有界的**一次性 app-server：initialize 后依次问三件事，然后回收进程。
  const server = runner.last
  assert.deepEqual(server.methods(), ['initialize', 'initialized', 'account/read', 'account/rateLimits/read', 'model/list'])
  assert.deepEqual(server.violations, [])
  await waitUntil(() => server.terminated, 2000, '查询进程被回收')
})

test('T019 / FR-009：版本低于已验证范围时 versionWarning 非空（不得静默）', async () => {
  const runner = new FakeRunner(onlineDetection({ version: '0.120.0' }))
  const adapter = createCodexAdapter({ runner })

  const info = await adapter.runtimeInfo(await adapter.probe())

  assert.equal(info.state, 'online')
  assert.equal(info.cliVersion, '0.120.0')
  assert.match(info.versionWarning ?? '', /incompatible_version/u, `版本告警不得静默：${JSON.stringify(info)}`)
  assert.match(info.versionWarning ?? '', /0\.120\.0/u)
})

test('T019 / FR-009 / AC-008：CLI 缺失 → 该 adapter 离线带原因，且不影响另一个 adapter', async () => {
  const codexRunner = new FakeRunner(offlineDetection('missing_binary：codex 的 CLI 不可用（候选：codex）'))
  const codex = createCodexAdapter({ runner: codexRunner })

  const codexProbe = await codex.probe()
  assert.equal(codexProbe.state, 'offline')
  assert.match(codexProbe.offlineReason ?? '', /^missing_binary/u, '离线原因首段必须是失败分类词')
  assert.equal(codexProbe.capabilities.approvals_active, undefined, '离线时未观测到任何位，不假装探测过')

  const codexInfo = await codex.runtimeInfo(codexProbe)
  assert.equal(codexInfo.state, 'offline')
  assert.match(codexInfo.reason ?? '', /codex 的 CLI 不可用/u)

  // 另一个 adapter（不同名字的假适配器）不受影响：各自探测、各自结论。
  const otherRunner = new FakeRunner(onlineDetection({ executorId: 'other-engine', path: '/opt/other/bin/other' }))
  const other = createCodexAdapter({ runner: otherRunner, executorId: 'other-engine' })
  const otherProbe = await other.probe()
  const otherInfo = await other.runtimeInfo(otherProbe)

  assert.notEqual(codex.descriptor.id, other.descriptor.id)
  assert.equal(otherProbe.state, 'online')
  assert.equal(otherInfo.state, 'online')
  assert.equal(otherInfo.cliPath, '/opt/other/bin/other')
  assert.equal(codexProbe.state, 'offline', '另一侧在线不得反过来改变本侧结论')
  assert.equal(codexRunner.servers.length, 0, '离线时不得拉起任何进程')
})

test('T019 / FR-009：账户查询失败如实降级（不因账户问题把 adapter 判离线）', async () => {
  // 让 account/read 回错误帧：适配器必须降级成 unknown + note，而不是抛错或谎报已登录。
  const runner = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('account/read', () => { throw new Error('账号服务不可用') })
  })
  const adapter = createCodexAdapter({ runner })

  const info = await adapter.runtimeInfo(await adapter.probe())

  assert.equal(info.state, 'online', '账户查询失败不等于 CLI 不可用')
  assert.equal(info.cliPath, '/opt/codex/bin/codex')
  assert.deepEqual(info.auth, { mode: 'cli_login', state: 'unknown' })
  assert.match(info.rateLimitsNote ?? '', /账号服务不可用|protocol/u, `失败必须写进 note：${JSON.stringify(info.rateLimitsNote)}`)
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '查询进程被回收')
})

test('T019 / FR-009：额度查询失败不拖掉本地模型目录与登录态（额度要联网，model/list 不要）', async () => {
  // account/rateLimits/read 走网络（实测 1.1–4.6s，15s 超时）；它一失败，此前整段查询进 catch，
  // 模型目录跟着丢——组合列表为空，Room 里无组合可 @（ci:local 冒烟 F009 T031 的失败形态之一）。
  const runner = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('account/rateLimits/read', () => { throw new Error('额度服务超时') })
  })
  const adapter = createCodexAdapter({ runner })

  const info = await adapter.runtimeInfo(await adapter.probe())

  assert.equal(info.state, 'online')
  assert.deepEqual(info.availableModels, ['gpt-5.6-sol', 'gpt-5.6-terra'], '模型目录不得因额度查询失败而丢失')
  assert.deepEqual(info.auth, { mode: 'cli_login', state: 'signed_in' }, '登录态已拿到，不得因额度失败降成 unknown')
  assert.deepEqual(info.rateLimits, [], '额度读不到就如实为空')
  assert.match(info.rateLimitsNote ?? '', /额度服务超时/u, `额度失败必须写进 note：${JSON.stringify(info.rateLimitsNote)}`)
  const server = runner.last
  assert.deepEqual(server.methods(), ['initialize', 'initialized', 'account/read', 'account/rateLimits/read', 'model/list'])
  await waitUntil(() => server.terminated, 2000, '查询进程被回收')
})

test('T019 / FR-009：显式 cliPath 优先，版本告警与不可用分类由适配器自己给出', async () => {
  const old = new FakeRunner(onlineDetection({ version: '0.120.0' }), undefined)
  old.runResult = { code: 0, lines: ['codex-cli 0.120.0'], stderr: '', timedOut: false, truncated: false }
  const oldAdapter = createCodexAdapter({ runner: old, cliPath: '/custom/codex' })

  const oldProbe = await oldAdapter.probe()
  assert.equal(oldProbe.state, 'online')
  const oldInfo = await oldAdapter.runtimeInfo(oldProbe)
  assert.equal(oldInfo.cliPath, '/custom/codex', '显式 cliPath 必须优先于 PATH 探测')
  assert.match(oldInfo.versionWarning ?? '', /incompatible_version/u, '显式路径下的版本告警也不得静默')

  const broken = new FakeRunner(onlineDetection())
  broken.runResult = { code: 127, lines: [], stderr: 'no such file', timedOut: false, truncated: false }
  const brokenAdapter = createCodexAdapter({ runner: broken, cliPath: '/nope/codex' })
  const brokenProbe = await brokenAdapter.probe()
  assert.equal(brokenProbe.state, 'offline')
  assert.match(brokenProbe.offlineReason ?? '', /^missing_binary/u, `显式路径不可用必须落 missing_binary：${String(brokenProbe.offlineReason)}`)
  assert.deepEqual(broken.runSpecs[0]?.argv, ['/nope/codex', '--version'])
})

test('T019 / FR-009：probe 报 rate_limits=true 且原因点明 account/rateLimits/read', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const probe = await adapter.probe()
  assert.equal(probe.capabilities.rate_limits, true)
  assert.match(probe.reasons.rate_limits ?? '', /account\/rateLimits\/read/u)
  assert.equal(asRecord(probe.capabilities).resume, true)
})

test('BUG-20260929003：model/list 的 supportedReasoningEfforts / defaultReasoningEffort → 每模型可选深度（CLI 原值、原顺序）', async () => {
  const { parseModelEfforts } = await import('../src/account.ts')
  const result = { data: [
    { id: 'gpt-6-astra', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'high', description: '' }, { reasoningEffort: 'ultra', description: '' }], defaultReasoningEffort: 'high' },
    { id: 'gpt-plain', supportedReasoningEfforts: [] },
    { id: 'gpt-bad', supportedReasoningEfforts: 'x' },
  ] }
  assert.deepEqual(parseModelEfforts(result), { 'gpt-6-astra': { efforts: ['low', 'high', 'ultra'], defaultEffort: 'high' } })
  assert.equal(parseModelEfforts({ data: [{ id: 'm' }] }), undefined, 'CLI 没给就不报，不猜')
})

// F033 T049 / FR-016 / AC-016：目录读不到 = 在线 + 目录未知（带原因），不再只是省略模型清单；
// 读到了才报 verified（Core 只凭 verified 目录判「确实没有该组合」）。
test('F033 T049：model/list 成功 → catalog.state = verified', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.deepEqual(info.catalog, { state: 'verified' })
  assert.deepEqual(info.availableModels, ['gpt-5.6-sol', 'gpt-5.6-terra'])
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '查询进程被回收')
})

test('F033 T049：model/list 失败 → 在线 + catalog unknown + 原因（不再只写 note）', async () => {
  const runner = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('model/list', () => { throw new Error('目录服务抖动') })
  })
  const adapter = createCodexAdapter({ runner })
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.state, 'online')
  assert.equal(info.availableModels, undefined)
  assert.equal(info.catalog?.state, 'unknown')
  assert.match(info.catalog?.reason ?? '', /model\/list.*目录服务抖动/u, `原因必须写明：${JSON.stringify(info.catalog)}`)
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '查询进程被回收')
})

test('F033 T049：model/list 返回空目录 → catalog unknown（空目录不算已验证，参考 multica MUL-5549）', async () => {
  const runner = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('model/list', () => ({ data: [], nextCursor: null }))
  })
  const adapter = createCodexAdapter({ runner })
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.catalog?.state, 'unknown')
  assert.match(info.catalog?.reason ?? '', /空/u)
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '查询进程被回收')
})

test('F033 T049：整体查询失败（account/read 抛错）→ 在线 + catalog unknown + 原因', async () => {
  const runner = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('account/read', () => { throw new Error('账号服务不可用') })
  })
  const adapter = createCodexAdapter({ runner })
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.state, 'online')
  assert.equal(info.catalog?.state, 'unknown')
  assert.match(info.catalog?.reason ?? '', /账户查询失败/u)
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '查询进程被回收')
})

test('BUG-20261004007：model/list 的 isDefault → CLI 当前默认模型；没有或不止一个就不报（不按名字猜「最新」）', async () => {
  const { parseDefaultModel } = await import('../src/account.ts')
  assert.equal(parseDefaultModel({ data: [{ id: 'gpt-6.1-sol', isDefault: true }, { id: 'gpt-6-sol', isDefault: false }, { id: 'gpt-5.5' }] }), 'gpt-6.1-sol')
  assert.equal(parseDefaultModel({ data: [{ id: 'gpt-6-sol' }, { id: 'gpt-5.5' }] }), undefined)
  assert.equal(parseDefaultModel({ data: [{ id: 'a', isDefault: true }, { id: 'b', isDefault: true }] }), undefined)
  assert.equal(parseDefaultModel({ data: 'x' }), undefined)
})

test('F014 T008：runtimeInfo 报 rateLimitsObservedAt（account/rateLimits/read 返回的时刻）；读不到额度时不报', async () => {
  const before = Date.now()
  const adapter = createCodexAdapter({ runner: new FakeRunner() })
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.ok(info.rateLimitsObservedAt !== undefined && info.rateLimitsObservedAt >= before && info.rateLimitsObservedAt <= Date.now())

  const failing = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('account/rateLimits/read', () => { throw new Error('额度服务超时') })
  })
  const failed = createCodexAdapter({ runner: failing })
  assert.equal((await failed.runtimeInfo(await failed.probe())).rateLimitsObservedAt, undefined)
})
