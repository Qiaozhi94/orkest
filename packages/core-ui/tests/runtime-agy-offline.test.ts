/**
 * F047 T908 [TEST]（`AC-003`、`AC-007`；兼测 `US-002`、`FR-008`、`UX-003`；兼作 T023 的 verify）—— agy 离线时运行时页仍有登录态、版本与
 * 「agy 不提供额度」，且**经真实聚合层**（executor-shared `RuntimeInfoProvider.local()`），不绕过。
 *
 * 缘起（lab 日用实例实测 2026-11-23）：私有目录未登录时 agy tab「登录态」显示「—」、状态行没有版本、额度行写离线原因——
 * `RuntimeInfoProvider.adapterInfo` 在探测 `offline` 时只回 `reason`、不调 `runtimeInfo`，档案准备的离线 `auth` 等全丢；
 * T905 `runtime-agy-tab.test.ts` 直接 `profile.runtimeInfo()` → `runtimeViewOf`，绕过了聚合层，没抓到。
 *
 * 依据：spec US-002 独立测试与 AC-003（未登录态显示「CLI 登录 · 未登录」与「登录」）、AC-007 / FR-008（额度行写「agy 不提供额度」）、
 * UX-003；基线稿 `ui-reference/orkest-baseline/browser-check.json` 的 `runtime-agy-login-terminal`（?agy=signed-out：页面含
 * 「离线 · 1.5.14」「未登录（…）」「CLI 登录 · 未登录」「agy 不提供额度」、没有订阅等级行）。验收轨，不读 T023 产品实现。
 *
 * 链路：executor-agy `createAgyAdapter`（真实档案 + ACP 适配器，替身 runner `executor-agy/tests/support/fake-agy.ts`）
 * → executor-shared `RuntimeInfoProvider.local()`（探测源为本文件的最小 `RuntimeProbeSource`：`probeBounded` 直接给 settled 探测）
 * → core-domain `runtimeViewOf` → core-ui `quotaOf` / `statusOf` / `authTextOf`。
 *
 * 验收轨补充假设（实现轨照此实现；有异议在检视里提）：
 * 1. contracts `AdapterProbe` 追加可选字段 `offlineDetail?: { auth?, cliVersion?, cliPath?, rateLimitsUnavailable? }`（字段语义同
 *    `AdapterRuntimeInfo` 同名字段）：探测判离线时适配器可在探测结果里带上「离线也可信」的详情；
 * 2. 聚合层（`adapterInfo` 的 `probe.state === 'offline'` 分支）把 `offlineDetail` **原样并入**离线的 `AdapterRuntimeInfo`，
 *    `state` / `reason` / `executorId` 仍以探测为准；**不**为离线适配器调用 `runtimeInfo`（不对离线 CLI 再拉进程）；
 * 3. agy 档案只在「未登录」「需要完成首次引导」两态带 `offlineDetail`（登录态、版本、路径、「agy 不提供额度」）；缺二进制等
 *    没有可信登录态的离线不带（与现状一致）；
 * 4. 运行时页 adapter 页额度行（`adapterQuotaOf`）：带 `rateLimitsUnavailable` 时在线离线都写该句（基线稿）；共享的 `quotaOf` 离线仍写「离线 · 原因」
 *    （输入框额度位 / 推荐卡 / 组合菜单靠它示警——代码检视 F047-CODE-014 更正了原假设「quotaOf 离线也写该句」）。
 *
 * 红灯期（2026-11-23）新用例挂 `todo`；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveCapabilities } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, RuntimeInfo } from '@qiaozhi/orkest-contracts'
import { runtimeViewOf } from '@qiaozhi/orkest-core-domain'

import { quotaOf } from '../src/client/copy.ts'
import { adapterQuotaOf, authTextOf } from '../src/client/views/runtime/runtime-model.ts'
import { statusOf } from '../src/client/views/runtime/runtime-basics.ts'
import { RuntimeInfoProvider } from '../../executor-shared/src/runtime.ts'
import type { RuntimeProbeSource } from '../../executor-shared/src/runtime.ts'
import type { ExecutorAdapter } from '../../executor-shared/src/types.ts'
import { descriptor, fakeAdapter } from '../../executor-shared/tests/support/registry-harness.ts'
import type { IndexModule } from '../../executor-agy/tests/support/agy-api.ts'
import { AGY_PATH, AGY_VERSION, FakeAgyRunner, load } from '../../executor-agy/tests/support/fake-agy.ts'
import type { AgyAuth } from '../../executor-agy/tests/support/fake-agy.ts'

const AT = 1_700_000_000_000
const UX003_SIGNED_OUT = '未登录（Orkest 专用的 agy 目录需要单独登录一次）'
const NO_QUOTA = 'agy 不提供额度'

const temp = (tag: string): string => mkdtempSync(join(tmpdir(), `f047-t908-${tag}-`))
function profileDir(): string {
  const dir = temp('prof')
  const gemini = join(dir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(dir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return dir
}

/** 最小探测源：探测直接给 settled；`runtimeInfo` 经 Proxy 计数后原样转给真实适配器（不改 this）。 */
function sourceOf(adapters: readonly ExecutorAdapter[]): { source: RuntimeProbeSource; infoCalls: Map<string, number> } {
  const infoCalls = new Map<string, number>()
  const byId = new Map(adapters.map(a => {
    const id = a.descriptor.id
    const spied = new Proxy(a, {
      get(target, p) {
        const v = Reflect.get(target, p, target) as unknown
        if (p === 'runtimeInfo' && typeof v === 'function') {
          return (probe: AdapterProbe) => { infoCalls.set(id, (infoCalls.get(id) ?? 0) + 1); return (v as (x: AdapterProbe) => Promise<AdapterRuntimeInfo>).call(target, probe) }
        }
        return typeof v === 'function' ? (v as (...args: unknown[]) => unknown).bind(target) : v
      },
    })
    return [id, spied] as const
  }))
  return {
    infoCalls,
    source: {
      adapterIds: () => [...byId.keys()],
      adapter: id => byId.get(id),
      probeBounded: async id => { const a = byId.get(id); return a === undefined ? undefined : { kind: 'settled', probe: await a.probe() } },
    },
  }
}

const providerOf = (source: RuntimeProbeSource): RuntimeInfoProvider => new RuntimeInfoProvider({ runtimeId: 'local', hostname: 'lab', executors: source, now: () => AT })

/** agy 适配器（真实档案）经聚合层 → 运行时信息与视图里 agy 那一项。 */
async function agyThroughAggregator(setup: (runner: FakeAgyRunner) => void) {
  const { createAgyAdapter } = await load<IndexModule>('index.ts', 'T007', ['createAgyAdapter'])
  const runner = new FakeAgyRunner()
  setup(runner)
  const handle = createAgyAdapter({ runner, profileDir: profileDir(), userHome: temp('home') })
  const { source, infoCalls } = sourceOf([handle.adapter as unknown as ExecutorAdapter])
  const runtime: RuntimeInfo = await providerOf(source).local()
  const info = runtime.adapters.find(a => a.executorId === 'agy')
  assert.ok(info !== undefined, '聚合结果里有 agy')
  const probe = await handle.adapter.probe()
  const view = runtimeViewOf({
    runtime,
    listings: [{ descriptor: handle.profile.descriptor, capabilities: resolveCapabilities(handle.profile.descriptor, probe) }],
    displayNameOf: () => 'agy',
    combos: [], tiers: [], rooms: [], dispatches: [], executions: [],
    native: { available: false, routes: [], unlisted: [] },
    snapshotStore: { root: '/s' },
    probing: false,
  })
  const e = view.executors.find(x => x.executorId === 'agy')
  assert.ok(e !== undefined, '运行时视图里有 agy')
  await runner.disposeAll()
  return { info, e, infoCalls }
}

const withAuth = (auth: AgyAuth) => (runner: FakeAgyRunner): void => { runner.auth = auth }

test('AC-003 / US-002：未登录——经聚合层仍带登录态「CLI 登录 · 未登录」、探测到的版本与路径、离线原因，额度行「agy 不提供额度」', async () => {
  const { info, e, infoCalls } = await agyThroughAggregator(withAuth('not_signed_in'))
  assert.equal(info.state, 'offline')
  assert.match(info.reason ?? '', /not_signed_in/u, '离线原因保留')
  assert.deepEqual(info.auth, { mode: 'cli_login', state: 'signed_out' })
  assert.equal(info.cliVersion, AGY_VERSION)
  assert.equal(info.cliPath, AGY_PATH)
  assert.equal(info.rateLimitsUnavailable, NO_QUOTA)
  assert.equal(e.online, false)
  assert.deepEqual(e.auth, { mode: 'cli_login', state: 'signed_out' })
  assert.equal(e.version, AGY_VERSION, '状态行「离线 · <版本>」的版本')
  assert.equal(e.cliPath, AGY_PATH, '「改用终端」命令用探测路径')
  assert.equal(authTextOf(e), 'CLI 登录 · 未登录')
  assert.equal(adapterQuotaOf(e).text, NO_QUOTA, '运行时页额度行离线时仍写「agy 不提供额度」，不写离线原因（原因在状态行）')
  assert.equal(adapterQuotaOf(e).state, 'unavailable')
  // F047-CODE-014：共享的 quotaOf 离线照样写离线与原因——输入框额度位、推荐卡、组合菜单靠它示警
  assert.equal(quotaOf(e).state, 'offline')
  assert.match(quotaOf(e).text, /^离线 · /u)
  const s = statusOf(e)
  assert.equal(s.kind, 'offline')
  assert.ok((s.why ?? '').includes(UX003_SIGNED_OUT), s.why)
  assert.equal(e.subscriptionTier, undefined, '离线没有订阅等级行')
  assert.equal(infoCalls.get('agy') ?? 0, 0, '聚合层不为离线适配器调用 runtimeInfo（详情随探测结果到达）')
})

test('AC-003 / UX-003：需要完成首次引导——经聚合层登录态为已登录、版本在、额度行「agy 不提供额度」，仍离线', async () => {
  const { info, e, infoCalls } = await agyThroughAggregator(withAuth('needs_onboarding'))
  assert.equal(info.state, 'offline')
  assert.equal(info.auth?.state, 'signed_in')
  assert.equal(info.cliVersion, AGY_VERSION)
  assert.equal(e.online, false)
  assert.equal(e.auth?.state, 'signed_in')
  assert.equal(e.version, AGY_VERSION)
  assert.equal(authTextOf(e), 'CLI 登录 · 已登录')
  assert.equal(adapterQuotaOf(e).text, NO_QUOTA)
  assert.equal(quotaOf(e).state, 'offline', 'F047-CODE-014：共享额度离线示警')
  assert.equal(statusOf(e).kind, 'offline')
  assert.equal(infoCalls.get('agy') ?? 0, 0)
})

test('边界：缺二进制（missing_binary）——不带登录态与版本等详情（没有可信登录态），与现状一致', async () => {
  const { info, e, infoCalls } = await agyThroughAggregator(runner => {
    runner.detection = { executorId: 'agy', state: 'offline', reason: 'missing_binary: 在 PATH 上找不到 agy', observedAt: 1 }
  })
  assert.equal(info.state, 'offline')
  assert.match(info.reason ?? '', /^missing_binary\b/u)
  for (const k of ['auth', 'cliVersion', 'cliPath', 'rateLimitsUnavailable', 'subscriptionTier'] as const) assert.equal(info[k], undefined, `不带 ${k}`)
  assert.equal(e.auth, undefined)
  assert.equal(authTextOf(e), '—')
  assert.equal(infoCalls.get('agy') ?? 0, 0)
})

// ---------------------------------------------------------------- 聚合层对别的执行器不变

function offlineFake(id: string, extra: Record<string, unknown> = {}): ExecutorAdapter {
  const probe = { executorId: id, state: 'offline', offlineReason: `not_signed_in：${id} 未登录`, capabilities: {}, reasons: {}, observedAt: AT, ...extra } as AdapterProbe
  return fakeAdapter({ descriptor: { ...descriptor(), id }, probe })
}

test('别的执行器不受影响：离线且没有离线详情的适配器，聚合结果与现状完全相同（只有原因），且不为它调用 runtimeInfo', async () => {
  const { source, infoCalls } = sourceOf([offlineFake('codex')])
  const runtime = await providerOf(source).local()
  assert.deepEqual(runtime.adapters, [{ executorId: 'codex', runtimeId: 'local', state: 'offline', reason: 'not_signed_in：codex 未登录', observedAt: AT }])
  assert.equal(infoCalls.get('codex') ?? 0, 0, '离线适配器不调 runtimeInfo（不对离线 CLI 再拉进程）')
})

test('聚合层把探测的 offlineDetail 原样并入离线信息；state / reason / executorId 仍以探测为准', async () => {
  const detail = { auth: { mode: 'cli_login', state: 'signed_out' }, cliVersion: '9.9.9', cliPath: '/opt/x/codex', rateLimitsUnavailable: '不提供额度' }
  const { source, infoCalls } = sourceOf([offlineFake('codex', { offlineDetail: { ...detail, state: 'online', reason: '覆盖', executorId: 'other' } })])
  const runtime = await providerOf(source).local()
  const info = runtime.adapters[0]
  assert.ok(info !== undefined)
  assert.equal(info.executorId, 'codex')
  assert.equal(info.state, 'offline')
  assert.equal(info.reason, 'not_signed_in：codex 未登录')
  assert.deepEqual(info.auth, detail.auth)
  assert.equal(info.cliVersion, detail.cliVersion)
  assert.equal(info.cliPath, detail.cliPath)
  assert.equal(info.rateLimitsUnavailable, detail.rateLimitsUnavailable)
  assert.equal(infoCalls.get('codex') ?? 0, 0)
})

// 代码检视 F047-CODE-023：adapter 页额度行的接线（改回 quotaOf 则离线 agy 显示离线原因而不是「agy 不提供额度」，上面的纯函数用例照绿）
test('F047-CODE-023：运行时页 adapter 页的「额度」行由 AccountQuota 呈现（不是共享的 quotaOf）', () => {
  const page = readFileSync(new URL('../src/client/views/runtime/adapter-page.tsx', import.meta.url), 'utf8')
  const line = page.split('\n').find(l => l.includes('label="额度"'))
  assert.ok(line !== undefined, 'adapter 页有「额度」行')
  assert.match(line, /<AccountQuota\b/u)
  assert.doesNotMatch(line, /\bquotaOf\(/u, '不直接用共享的 quotaOf')
})
