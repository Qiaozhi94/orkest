/**
 * T023 / FR-009 / US-005 —— 登录态与额度口径。
 *
 * 三条断言口径：
 * 1. 登录态**只**来自 CLI 自身命令（`claude auth status`）的输出，不读凭据文件；
 * 2. 额度拿不到就 `unknown` + 写明口径，**不猜**（claude 没有 codex `account/rateLimits/read`
 *    的对等方法，design §9）；
 * 3. CLI 缺失 → 该 adapter 离线且不影响另一个 adapter。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { makeAdapter, makeRunner, startSession } from './support/harness.ts'

test('登录态来自 CLI 命令输出（claude auth status），不来自凭据文件', async () => {
  const runner = makeRunner()
  runner.replies.length = 0
  runner.replies.push({
    argvHas: ['auth', 'status'],
    lines: [JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' })],
  })
  const adapter = makeAdapter(runner)

  const probe = await adapter.probe()
  assert.equal(probe.state, 'online')
  const info = await adapter.runtimeInfo(probe)

  assert.equal(info.auth?.state, 'signed_in')
  assert.equal(info.auth?.mode, 'cli_login')
  assert.ok(
    runner.runSpecs.some(spec => spec.argv.join(' ') === '/usr/local/bin/claude auth status'),
    `登录态必须由 CLI 自身命令读出，实际调用：${runner.runSpecs.map(spec => spec.argv.join(' ')).join(' | ')}`,
  )
})

test('未登录 → adapter 离线（not_signed_in）且原因可读', async () => {
  const runner = makeRunner()
  runner.replies.length = 0
  runner.replies.push({ argvHas: ['auth', 'status'], lines: [JSON.stringify({ loggedIn: false })] })
  const adapter = makeAdapter(runner)

  const probe = await adapter.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /not_signed_in/)

  const info = await adapter.runtimeInfo(probe)
  assert.equal(info.state, 'offline')
  assert.match(info.reason ?? '', /not_signed_in/)
})

test('登录态读不出来 → auth=unknown（不假装已登录），CLI 本身仍在线', async () => {
  const runner = makeRunner()
  runner.replies.length = 0
  runner.replies.push({ argvHas: ['auth', 'status'], code: 1, stderr: 'auth status unavailable' })
  const adapter = makeAdapter(runner)

  const probe = await adapter.probe()
  assert.equal(probe.state, 'online', 'auth status 失败不等于 CLI 不可用')
  const info = await adapter.runtimeInfo(probe)
  assert.equal(info.auth?.state, 'unknown')
})

test('未注入额度读取器 → rate_limits=false + 口径说明，绝不猜（测试缺省即此形态，不碰真实凭据）', async () => {
  const h = await startSession({ prompt: 'x' })
  const probe = await h.adapter.probe()

  assert.equal(probe.capabilities.rate_limits, false)
  assert.match(probe.reasons.rate_limits ?? '', /未启用额度读取/)

  const info = await h.adapter.runtimeInfo(probe)
  assert.equal(info.rateLimits, undefined, '拿不到就不得填任何数字')
  assert.match(info.rateLimitsNote ?? '', /拿不到|unknown/)
  assert.equal(info.availableModels, undefined, 'CLI 没有枚举模型的命令，不得凭猜列出模型')
})

test('F014：读到额度 → rate_limits 探测为 true，运行时信息带 5H / 7D 窗口、读取时刻与口径', async () => {
  const windows = [{ label: '5H', usedPercent: 7, resetsAt: 1_761_917_400_000 }, { label: '7D', usedPercent: 33, resetsAt: 1_761_919_200_000 }]
  let reads = 0
  const adapter = makeAdapter(makeRunner(), { quota: { read: async () => { reads += 1; return { ok: true, windows, observedAt: 42 } } } })
  const probe = await adapter.probe()
  assert.equal(probe.capabilities.rate_limits, true)
  assert.match(probe.reasons.rate_limits ?? '', /只读接口/)
  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info.rateLimits, windows)
  assert.equal(info.rateLimitsObservedAt, 42, '报实际读取的时刻（缓存那次），不是探测时刻')
  assert.match(info.rateLimitsNote ?? '', /只读接口/)
  assert.equal(reads, 1, 'runtimeInfo 复用探测快照，不再读一次')
  assert.equal(adapter.descriptor.capabilities.rate_limits, true, '声明改为 true（F014-DOC-015）')
})

test('F014：额度读不出 → rate_limits 探测为 false，原因与口径都写读取器给的原因，不填数字', async () => {
  const adapter = makeAdapter(makeRunner(), { quota: { read: async () => ({ ok: false, failure: 'network_rejected', reason: '额度端点不可达（检查 dsh 的代理设置：HTTPS_PROXY 或 $DSH_HOME/.env）', observedAt: 42 }) } })
  const probe = await adapter.probe()
  assert.equal(probe.capabilities.rate_limits, false)
  assert.match(probe.reasons.rate_limits ?? '', /额度读不出：额度端点不可达/)
  const info = await adapter.runtimeInfo(probe)
  assert.equal(info.rateLimits, undefined)
  assert.equal(info.rateLimitsObservedAt, undefined)
  assert.match(info.rateLimitsNote ?? '', /^额度端点不可达/, '口径只给原因，前缀由展示处加一次')
})

test('F014：离线时不读额度', async () => {
  let reads = 0
  const adapter = makeAdapter(makeRunner({ state: 'offline', reason: 'missing_binary：找不到 claude' }), { quota: { read: async () => { reads += 1; return { ok: false, failure: 'timeout', reason: 'x', observedAt: 1 } } } })
  await adapter.probe()
  assert.equal(reads, 0)
})

test('CLI 缺失 → 该 adapter 离线且不影响另一个 adapter', async () => {
  const missing = makeRunner({
    state: 'offline',
    reason: 'missing_binary：claude 的 CLI 不可用（候选：claude）',
    path: undefined,
    version: undefined,
  })
  const broken = makeAdapter(missing, { cliPath: '/nope/claude' })
  const brokenProbe = await broken.probe()
  assert.equal(brokenProbe.state, 'offline')
  assert.match(brokenProbe.offlineReason ?? '', /missing_binary/)
  const brokenInfo = await broken.runtimeInfo(brokenProbe)
  assert.equal(brokenInfo.state, 'offline')
  assert.match(brokenInfo.reason ?? '', /missing_binary/)

  // 离线时 open() 必须在启动之前结构化失败（不挂起、不吞错、不起半个进程）。
  await assert.rejects(
    broken.open({ executionId: 'exec-offline', workspace: '/tmp', prompt: 'x' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'missing_binary')
      return true
    },
  )
  assert.equal(missing.spawnSpecs.length, 0, '离线时不得拉起进程')

  const healthy = makeRunner()
  const healthyProbe = await makeAdapter(healthy).probe()
  assert.equal(healthyProbe.state, 'online', '另一个 adapter 的结论不得被拖下水')
})

test('未分类异常落 protocol 且保留原文（TR-003：不得吞）', async () => {
  const runner = makeRunner()
  const adapter = makeAdapter(runner)
  runner.spawn = () => {
    throw new Error('seam exploded: spawn 通道不可用')
  }
  await assert.rejects(
    adapter.open({ executionId: 'exec-boom', workspace: '/tmp', prompt: 'x' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'protocol')
      assert.match(error.message, /seam exploded: spawn 通道不可用/)
      return true
    },
  )

  const dead = makeRunner()
  dead.detect = () => Promise.reject(new Error('检测通道炸了'))
  await assert.rejects(
    makeAdapter(dead).open({ executionId: 'exec-boom-2', workspace: '/tmp', prompt: 'x' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'protocol')
      assert.match(error.message, /检测通道炸了/)
      return true
    },
  )
})

test('版本不在已验证范围 → versionWarning 显式告警（NFR-005），不静默', async () => {
  const outdated = makeRunner({ version: '2.0.9' })
  const adapter = makeAdapter(outdated, { verifiedRange: '>=2.1.0 <2.2.0' })
  const probe = await adapter.probe()
  const info = await adapter.runtimeInfo(probe)

  assert.equal(outdated.detectSpecs[0]?.verifiedRange, '>=2.1.0 <2.2.0')
  assert.match(info.versionWarning ?? '', /incompatible_version/)
  assert.match(info.versionWarning ?? '', /2\.0\.9/)
  assert.equal(info.state, 'online', '版本告警不等于拒绝运行（不自动降级协议）')

  const current = makeRunner()
  const currentAdapter = makeAdapter(current, { verifiedRange: '>=2.1.0 <2.2.0' })
  const currentInfo = await currentAdapter.runtimeInfo(await currentAdapter.probe())
  assert.equal(currentInfo.versionWarning, undefined)
  assert.equal(currentInfo.cliVersion, '2.1.274')
  assert.equal(currentInfo.cliPath, '/usr/local/bin/claude')
})

// F003 T030 实测发现（2026-09-24）：runtimeInfo 不给可用模型时，Core 的可 @ 组合里没有 claude，
// 界面根本派不了工给它。模型列表由 CLI 自己给（`/model` 的程序化等价物：stream-json 控制协议 `initialize`
// 应答的 `models`，claude 2.1.280 实测），不凭猜：CLI 没给就仍是 undefined（见上一条）。
const INIT_REPLY = JSON.stringify({
  type: 'control_response',
  response: { subtype: 'success', request_id: 'orkest-models', response: { models: [
    { value: 'default', displayName: 'Default (recommended)' }, { value: 'opus' }, { value: 'claude-fable-5-1[1m]' }, { value: 'sonnet' }, { value: 'haiku' },
  ] } },
})

test('可用模型取自 CLI 的 initialize 应答（等价 /model）：去掉非具体型号的 default；探测不跑用户 hook、不落会话', async () => {
  const runner = makeRunner()
  runner.replies.push({ argvHas: ['--input-format', 'stream-json'], lines: ['{"type":"system","subtype":"init"}', INIT_REPLY] })
  const adapter = makeAdapter(runner)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.deepEqual(info.availableModels, ['opus', 'claude-fable-5-1[1m]', 'sonnet', 'haiku'])
  const spec = runner.runSpecs.find(s => s.argv.includes('stream-json'))
  assert.ok(spec !== undefined)
  for (const flag of ['-p', '--safe-mode', '--no-session-persistence']) assert.ok(spec.argv.includes(flag), `缺 ${flag}`)
  assert.equal(JSON.parse(spec.stdinLines?.[0] ?? '{}').request?.subtype, 'initialize')
  assert.ok((spec.timeoutMs ?? 0) > 0 && (spec.timeoutMs ?? 0) <= 30_000, '模型查询有自己的超时')
})

test('未登录时不查模型（离线不报可用模型）', async () => {
  const runner = makeRunner()
  runner.replies.length = 0
  runner.replies.push({ argvHas: ['auth', 'status'], lines: [JSON.stringify({ loggedIn: false })] })
  runner.replies.push({ argvHas: ['--input-format', 'stream-json'], lines: [INIT_REPLY] })
  const adapter = makeAdapter(runner)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.availableModels, undefined)
  assert.equal(runner.runSpecs.some(s => s.argv.includes('stream-json')), false)
})

test('模型列表按 CLI 路径 + 版本缓存：连续探测只问一次 CLI（探测每次都跑，不能每次多 3 秒）', async () => {
  const runner = makeRunner()
  runner.replies.push({ argvHas: ['--input-format', 'stream-json'], lines: [INIT_REPLY] })
  const adapter = makeAdapter(runner)
  for (let i = 0; i < 3; i++) await adapter.runtimeInfo(await adapter.probe())
  assert.equal(runner.runSpecs.filter(s => s.argv.includes('stream-json')).length, 1)
  runner.detection = { ...runner.detection, version: '9.9.9' }
  await adapter.probe()
  assert.equal(runner.runSpecs.filter(s => s.argv.includes('stream-json')).length, 2, 'CLI 升级后重新问')
})

test('BUG-20260929003：initialize 应答里 supportsEffort 的模型带出可选深度（CLI 原值、原顺序）；不支持的不报', async () => {
  const reply = JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', request_id: 'orkest-models', response: { models: [
      { value: 'default' }, { value: 'opus', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }, { value: 'haiku', supportsEffort: false },
    ] } },
  })
  const runner = makeRunner()
  runner.replies.push({ argvHas: ['--input-format', 'stream-json'], lines: [reply] })
  const adapter = makeAdapter(runner)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.deepEqual(info.availableModels, ['opus', 'haiku'])
  assert.deepEqual(info.modelEfforts, { opus: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } })
})

test('F014 T019：probe({force}) 把 force 交给额度读取器（「重新检查」穿透 60 秒缓存）；普通探测不带', async () => {
  const seen: ({ force?: boolean } | undefined)[] = []
  const quota = { read: async (options?: { force?: boolean }) => { seen.push(options); return { ok: false as const, category: 'token_missing' as const, reason: '没有凭据', observedAt: 1 } } }
  const adapter = makeAdapter(makeRunner(), { quota } as never)
  await adapter.probe()
  await adapter.probe({ force: true })
  assert.deepEqual(seen, [undefined, { force: true }])
})

test('F014-CODE-013：API key 登录不读 OAuth 凭据，额度显示空窗口（界面 ∞）', async () => {
  let reads = 0
  const runner = makeRunner()
  runner.replies.length = 0
  runner.replies.push({ argvHas: ['auth', 'status'], lines: [JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' })] })
  const adapter = makeAdapter(runner, { quota: { read: async () => { reads += 1; return { ok: false, failure: 'token_missing', reason: 'x', observedAt: 1 } } } })
  const probe = await adapter.probe()
  const info = await adapter.runtimeInfo(probe)
  assert.equal(reads, 0, '不读 OAuth')
  assert.deepEqual(info.rateLimits, [])
  assert.match(info.rateLimitsNote ?? '', /按量计费/u)
  assert.equal(probe.capabilities.rate_limits, true)
})
