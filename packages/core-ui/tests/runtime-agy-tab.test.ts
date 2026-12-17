/**
 * F047 T905 [TEST]（`AC-007`、`FR-008`；兼测 `UX-002`、`UX-003`、`UX-004`；兼作 T008 的 verify）—— 运行时页 agy tab：订阅等级行、额度行写
 * 「agy 不提供额度」、引导 / 排队置灰原因、未登录 / 未引导状态文案、严格档成员卡例外。验收轨，只依据 spec FR-008 / UX-002–004 与 design §6
 * 的公开约定，不读 F047 产品实现。
 *
 * 为什么一半是结构断言：core-ui 的单测跑在 node 上，没有 DOM 渲染设施（同 `runtime-login-terminal.test.ts` 文件头）。因此：
 * - **数据链路**用真实纯函数从头走一遍：executor-agy 档案（`agyProfile`，替身 runner `executor-agy/tests/support/fake-agy.ts`）的
 *   `probe()` / `runtimeInfo()` → contracts `resolveCapabilities` → core-domain `runtimeViewOf` → core-ui 的 `quotaOf` / `statusOf` /
 *   `tierExceptionOf`（运行时页、派工弹窗与成员卡共用的同一份事实，F014 FR-005「逐字一致」）；
 * - **订阅等级行**对界面源码做结构断言：adapter 页（或它渲染的 .tsx）有一行标签「订阅等级」、锚点 `data-subscription-tier`。
 *
 * 被测接口：executor-agy `profile.ts` 的 `agyProfile({ runner, profileDir, userHome })`（见 `executor-agy/tests/support/agy-api.ts`）；
 * core-domain `runtimeViewOf`、contracts `resolveCapabilities`、core-ui `copy.ts` 的 `quotaOf`、`runtime-basics.ts` 的 `statusOf`、
 * `approval-policy-model.ts` 的 `tierExceptionOf`（均为现有公开导出）。
 *
 * 验收轨补充假设（实现轨照此实现）：
 * 1. 订阅等级与「agy 不提供额度」从运行时信息经运行时视图到界面（字段名由实现轨定）：视图里 agy 那一项含 `Google AI Pro`；
 *    `quotaOf(视图项).text` 恰为「agy 不提供额度」（额度行与组合菜单的额度同出一处）。
 * 2. 订阅等级行的锚点 `data-subscription-tier`、标签「订阅等级」（design §6「订阅等级（替代额度行）」与 FR-008「额度一行写 agy 不提供额度」
 *    并存：本文件按两行都在断言，已在汇报里列出两处说法的差异）。
 * 3. 状态行原因经 `statusOf`（`publicReason` 之后）仍含 UX-003 原文。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveCapabilities } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo } from '@qiaozhi/orkest-contracts'
import { runtimeViewOf } from '@qiaozhi/orkest-core-domain'

import { tierExceptionOf } from '../src/client/approval-policy-model.ts'
import { quotaOf } from '../src/client/copy.ts'
import { statusOf } from '../src/client/views/runtime/runtime-basics.ts'
import type { AgyProfile, ProfileModule } from '../../executor-agy/tests/support/agy-api.ts'
import { FakeAgyRunner, load } from '../../executor-agy/tests/support/fake-agy.ts'
import type { AgyAuth } from '../../executor-agy/tests/support/fake-agy.ts'

const UX002 = 'agy 运行中只排队，不能插入当前这一轮'
const UX003_SIGNED_OUT = '未登录（Orkest 专用的 agy 目录需要单独登录一次）'
const UX003_ONBOARDING = '需要完成首次引导（当前只有免费层模型）'
const UX004 = 'agy 在临时目录（/tmp）写文件与网页搜索不会来问'

const temp = (tag: string): string => mkdtempSync(join(tmpdir(), `f047-${tag}-`))
function profileDir(): string {
  const dir = temp('prof')
  const gemini = join(dir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(dir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return dir
}

/** 档案 → 运行时视图里 agy 那一项（真实纯函数链路）。 */
async function agyView(auth: AgyAuth = 'online') {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'T005', ['agyProfile'])
  const runner = new FakeAgyRunner()
  runner.auth = auth
  const profile: AgyProfile = agyProfile({ runner, profileDir: profileDir(), userHome: temp('home') })
  const probe: AdapterProbe = await profile.probe()
  const info: AdapterRuntimeInfo = await profile.runtimeInfo(probe)
  const view = runtimeViewOf({
    runtime: { runtimeId: 'local', hostname: 'lab', kind: 'local', state: 'online', observedAt: 1, adapters: [info] },
    listings: [{ descriptor: profile.descriptor, capabilities: resolveCapabilities(profile.descriptor, probe) }],
    displayNameOf: () => 'agy',
    combos: [], tiers: [], rooms: [], dispatches: [], executions: [],
    native: { available: false, routes: [], unlisted: [] },
    snapshotStore: { root: '/s' },
    probing: false,
  })
  const e = view.executors.find(x => x.executorId === 'agy')
  assert.ok(e !== undefined, '运行时视图里有 agy')
  return e
}

test('AC-007 / BUG-20261217002：在线时运行时视图带订阅等级（Google AI Pro）与 agy usage 分组额度窗口', async () => {
  const e = await agyView('online')
  assert.equal(e.online, true, e.reason)
  assert.ok(JSON.stringify(e).includes('Google AI Pro'), '订阅等级随运行时视图到界面')
  const q = quotaOf(e, Date.parse('2026-12-16T10:00:00Z'))
  assert.equal(q.state, 'readable')
  assert.match(q.text, /Gemini 5H:14%/u)
  assert.match(q.text, /Gemini 7D:16%/u)
  assert.match(q.text, /Claude\/GPT 5H:0%/u)
  assert.match(q.text, /Claude\/GPT 7D:3%/u)
})

test('AC-007：adapter 页有「订阅等级」一行（data-subscription-tier），额度行仍在', () => {
  const SRC = fileURLToPath(new URL('../src/client/', import.meta.url))
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1')
  const files = (readdirSync(SRC, { recursive: true }) as string[]).map(String).filter(f => f.endsWith('.tsx'))
  const hits = files.filter(f => /data-subscription-tier/u.test(strip(readFileSync(join(SRC, f), 'utf8'))))
  assert.ok(hits.length > 0, '订阅等级行尚未提供（T008：含 data-subscription-tier 锚点的 .tsx）')
  const code = hits.map(f => strip(readFileSync(join(SRC, f), 'utf8'))).join('\n')
  assert.ok(code.includes('订阅等级'), '标签「订阅等级」')
  const page = strip(readFileSync(join(SRC, 'views/runtime/adapter-page.tsx'), 'utf8'))
  assert.ok(hits.includes('views/runtime/adapter-page.tsx') || hits.some(f => page.includes(f.split('/').at(-1)?.replace(/\.tsx$/u, '') ?? '\0')), 'adapter 页渲染该行')
  assert.match(page, /label="额度"/u, '额度行仍在（写「agy 不提供额度」）')
})

test('UX-002：能力位表里引导、排队为不可用，原因写「agy 运行中只排队，不能插入当前这一轮」', async () => {
  const e = await agyView('online')
  for (const id of ['steer_followup', 'queue_followup'] as const) {
    const row = e.capabilityTable.find(c => c.id === id)
    assert.equal(row?.value, false, id)
    assert.ok(row?.reason?.includes(UX002), `${id}：${row?.reason ?? ''}`)
  }
})

test('UX-003：未登录时状态行离线、写「未登录（Orkest 专用的 agy 目录需要单独登录一次）」，没有可派工的组合', async () => {
  const e = await agyView('not_signed_in')
  const s = statusOf(e)
  assert.equal(s.kind, 'offline')
  assert.ok((s.why ?? '').includes(UX003_SIGNED_OUT), s.why)
  assert.deepEqual(e.combos, [])
})

test('UX-003：已登录未引导时状态行离线、写「需要完成首次引导（当前只有免费层模型）」', async () => {
  const e = await agyView('needs_onboarding')
  const s = statusOf(e)
  assert.equal(s.kind, 'offline')
  assert.ok((s.why ?? '').includes(UX003_ONBOARDING), s.why)
})

test('UX-004：严格档成员卡写明「agy 在临时目录（/tmp）写文件与网页搜索不会来问」', async () => {
  const e = await agyView('online')
  const note = tierExceptionOf(e, 'strict') ?? ''
  assert.ok(note.includes(UX004), note)
})
