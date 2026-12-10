/**
 * F009-CODE-026 — 接线层回归锁：CODE-001 / 009 的修复分别锁在模型函数上，但「工作面把哪个条目列表传进去」「执行器用不用那张
 * 长寿命的键表」不经测试——改回去 High 原样复活而全仓仍绿。这里对接线函数做行为测试（真实 SlotCore），再用结构断言锁住
 * 工作面 / 客户端入口确实经由它们接线（node 测试不加载 JSX / 客户端入口，同 CODE-004 做法）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { pluginPageFactsOf, slotHostOf } from '../src/client/plugin-host.ts'
import { createActionRunners } from '../src/client/views/task/action-model.ts'

const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')

test('slotHostOf：liveEntriesOf 走 entriesOfSlot（退位条目不在其中），entriesOf 走原始登记；subscribeSlot 收到退位通知', async () => {
  const { SlotCore } = await import('@deepseek-ai/dsh-client-ui-slots') as unknown as { SlotCore: new () => Parameters<typeof slotHostOf>[0] & {
    register(options: object, component: unknown): () => void
    reportEntryError(key: string, entry: unknown, error: unknown, info: { abdicate: boolean }): void
  } }
  const core = new SlotCore()
  const Comp = () => null
  core.register({ name: 'root', children: { 'task.view': { kind: 'keyed', scope: 'root' } } }, Comp)
  core.register({ name: 'task.view', key: 'acceptance' }, Comp)
  const host = slotHostOf(core)
  let changed = 0
  host.subscribeSlot('task.view', () => { changed++ })
  core.reportEntryError('task.view', host.entriesOf('task.view')[0], new Error('boom'), { abdicate: true })
  await new Promise<void>(r => { queueMicrotask(r) })
  assert.deepEqual([host.entriesOf('task.view').length, host.liveEntriesOf('task.view').length], [1, 0])
  assert.ok(changed > 0)
  assert.deepEqual(pluginPageFactsOf(host, 'acceptance', { acceptance: 'Error: boom' }), { viewRegistered: true, renderError: 'Error: boom' }, '退位 → render_failed，不是 available')
  assert.deepEqual(pluginPageFactsOf(undefined, 'acceptance', {}), { viewRegistered: false })
})

test('createActionRunners：同一工厂造出的执行器共用一张键表——协调命名空间重注入后重试沿用原键', async () => {
  let n = 0
  const runnerOf = createActionRunners(() => `k${++n}`)
  const keys: string[] = []
  let fail = true
  const api = (tag: string) => ({
    confirm: async (_id: string, input: { idempotencyKey: string }) => { keys.push(`${tag}:${input.idempotencyKey}`); if (fail) { fail = false; throw new Error('网关断开') } return {} },
  }) as never
  await runnerOf(api('a')).run('card:R', { kind: 'confirm', dispatchId: 'R' })
  await runnerOf(api('b')).run('card:R', { kind: 'confirm', dispatchId: 'R' })
  assert.deepEqual(keys, ['a:k1', 'b:k1'])
})

test('接线（结构）：工作面经 pluginPageFactsOf 取页面事实、经 surface.runnerOf 造执行器，工厂建在组件外；客户端入口经 slotHostOf 接 ctx.slots', () => {
  const wb = read('workbench.tsx')
  assert.match(wb, /pluginPageFactsOf\(surface\.host, cap\.viewKey, renderErrors\)/u, '页面事实必须经 pluginPageFactsOf（它用 liveEntriesOf 判已注册）')
  assert.doesNotMatch(wb, /pageFactsOf\(cap\.viewKey/u, '工作面不得绕过 pluginPageFactsOf 自己挑条目列表')
  assert.match(wb, /surface\.runnerOf\(coordinator\)/u)
  assert.doesNotMatch(wb, /createActionRunner\(/u, '工作面不得直接 createActionRunner（会丢掉长寿命键表）')
  // 工厂在 workbenchOf 体内、组件函数之前**建一次**（`const runnerOf = createActionRunners()`），不得包成每次调用都新建。
  assert.match(wb, /export function workbenchOf\([^\n]*\{\n\s*const runnerOf = createActionRunners\(\)\n\s*return function Workbench\(/u, '执行器工厂（键表）在 workbenchOf 里建一次、组件函数外')
  const entry = read('index.ts')
  assert.match(entry, /\.\.\.slotHostOf\(slots\)/u, '客户端入口的座位接线经 slotHostOf')
  assert.doesNotMatch(entry, /liveEntriesOf:/u, '不在入口里手写 liveEntriesOf')
})

test('F033-CODE-032 接线（结构）：客户端入口把 locale 中继交给竖栏、经可选子作用域接上真实 locale，不在 apply 时 get 一次、不进硬依赖', () => {
  const entry = read('index.ts')
  assert.match(entry, /const localeRelay = createLocaleRelay\(\)/u)
  assert.match(entry, /installOrkestUi\(\{[^\n]*locale: localeRelay\.locale[^\n]*\}/u, '竖栏拿中继的订阅面')
  assert.match(entry, /injectOptionalLocale\(ctx as unknown as OptionalInjector, localeRelay\)/u, '真实 locale 经 ctx.inject 可选子作用域接上')
  assert.doesNotMatch(entry, /\.get\('locale'\)/u, 'apply 时 get 一次：宿主晚提供 locale 就永远订阅不上')
  assert.match(entry, /export const inject = \['slots', 'layout'\] as const/u, 'locale 不进顶层硬依赖')
})
