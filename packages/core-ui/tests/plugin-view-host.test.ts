/**
 * F009 T021 / FR-006 / UX-002 / AC-006 — 插件视图宿主模型：验收 / 资源 tab 按已知能力目录取 availability，
 * 缺失态（形态 A：一句原因 + 一个动作，不调用 renderSlot）与降级角标（形态 B）按 design §6 文案表；页面规则（view_missing /
 * render_failed）复用 core-domain 的 applyPageRules；不再使用「暂未开放」（那是未开放语义，ADR-0010 决策 6）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { capabilityOfTab, pageFactsOf, pluginViewOf, taskViewOwnerOf } from '../src/client/views/task/plugin-view-model.ts'

const NOW = '2026-09-26T08:00:00.000Z'
const avail = (state: string, reason?: string, detail?: string) => ({ capability_id: 'evidence', state, ...(reason === undefined ? {} : { reason_code: reason }), ...(detail === undefined ? {} : { detail }), observed_at: NOW }) as never
const ok = { viewRegistered: true }
const ready = (a: unknown) => ({ status: 'ready', list: [a] }) as never
const cap = capabilityOfTab('acceptance')

test('tab → 能力：验收 = Evidence（viewKey acceptance），资源 = Artifact（viewKey resources）', () => {
  assert.deepEqual([cap.id, cap.viewKey, capabilityOfTab('resources').id, capabilityOfTab('resources').viewKey], ['evidence', 'acceptance', 'artifact', 'resources'])
})

test('服务未就绪 / 未读到：说明态，不是空白', () => {
  assert.equal(pluginViewOf(cap, { status: 'loading' }, ok, false).form, 'service_unavailable')
  assert.equal(pluginViewOf(cap, { status: 'loading' }, ok, true).form, 'loading')
})

test('design §6 文案表：每种缺失态一句原因 + 一个动作', () => {
  const table: [string, string | undefined, string | undefined, RegExp, string][] = [
    ['absent', 'not_installed', undefined, /验收视图由 Evidence 提供，当前未安装/u, 'open_plugins'],
    ['blocked', 'disabled', undefined, /Evidence 已在当前配置中停用/u, 'open_plugins'],
    ['blocked', 'waiting_dependency', 'orkestCoreStorage', /Evidence 在等待依赖：orkestCoreStorage/u, 'retry'],
    ['blocked', 'transitioning', undefined, /Evidence 正在加载或卸载/u, 'retry'],
    ['blocked', 'not_registered', undefined, /Evidence 已加载但没有提供该视图/u, 'retry'],
    ['blocked', 'required_contribution_failed', 'facet（注册被拒）', /Evidence 的必需功能未就绪：facet（注册被拒）/u, 'retry'],
    ['blocked', 'duplicate_entry', undefined, /Evidence 在当前配置中出现多次/u, 'open_plugins'],
    ['failed', 'load_failed', undefined, /Evidence 加载失败，原因见 dsh 日志/u, 'open_plugins'],
    ['incompatible', 'contract_mismatch', '需要契约 v1，插件为 v2', /Evidence 与当前 Orkest 不兼容：需要契约 v1，插件为 v2/u, 'open_plugins'],
  ]
  for (const [state, reason, detail, text, action] of table) {
    const v = pluginViewOf(cap, ready(avail(state, reason, detail)), ok, true)
    assert.equal(v.form, 'A', `${state}/${reason}`)
    if (v.form !== 'A') continue
    assert.match(v.text, text, `${state}/${reason}`)
    assert.equal(v.action.kind, action, `${state}/${reason}`)
    assert.doesNotMatch(v.text, /暂未开放/u)
  }
})

test('页面规则：available 但 slot 里没有该 key → blocked(view_missing)；渲染崩溃 → failed(render_failed) 带错误消息与「恢复」', () => {
  const missing = pluginViewOf(cap, ready(avail('available')), { viewRegistered: false }, true)
  assert.deepEqual(missing.form === 'A' ? [missing.reason, missing.action.kind] : [], ['view_missing', 'retry'])
  const crashed = pluginViewOf(cap, ready(avail('available')), { viewRegistered: true, renderError: 'TypeError: x is undefined' }, true)
  assert.deepEqual(crashed.form === 'A' ? [crashed.reason, crashed.action.kind] : [], ['render_failed', 'recover'])
  assert.match(crashed.form === 'A' ? crashed.text : '', /Evidence 渲染时崩溃：TypeError: x is undefined/u)
})

test('available → 形态 B 无角标；degraded → 形态 B + 角标写明哪个贡献不可用', () => {
  assert.deepEqual(pluginViewOf(cap, ready(avail('available')), ok, true), { form: 'B' })
  assert.deepEqual(pluginViewOf(cap, ready(avail('degraded', 'optional_contribution_failed', 'outline（渲染器缺失）')), ok, true), { form: 'B', badge: 'outline（渲染器缺失） 不可用' })
})

test('渲染错误只记 task.view（按 key）、只在页面内；卸载后退订上游', async () => {
  const { createRenderErrors } = await import('../src/client/plugin-host.ts')
  let listener: ((slot: string, reg: { options: { key?: string } }, error: unknown) => void) | undefined
  let unsubscribed = false
  const errors = createRenderErrors({ onEntryError: fn => { listener = fn; return () => { unsubscribed = true } } })
  let notified = 0
  errors.subscribe(() => { notified++ })
  listener?.('conversation.view', { options: { key: 'x' } }, new Error('别的座位'))
  listener?.('task.view', { options: { key: 'acceptance' } }, new TypeError('x is undefined'))
  assert.deepEqual(errors.get(), { acceptance: 'TypeError: x is undefined' })
  assert.equal(notified, 1)
  errors.dispose()
  assert.equal(unsubscribed, true)
})

test('F009-CODE-001：崩溃的 keyed 条目被上游永久退位（entries 有、entriesOfSlot 无）→ failed(render_failed)，不会回到空白格；恢复 = 重新加载页面', () => {
  const entry = { options: { key: 'acceptance' } }
  // 退位且本页记到了错误消息
  assert.deepEqual(pageFactsOf('acceptance', [entry], [], { acceptance: 'TypeError: boom' }), { viewRegistered: true, renderError: 'TypeError: boom' })
  // 退位但本页没记到消息（例如崩溃发生在本页订阅之前）：仍是 render_failed，不是 available
  const retired = pageFactsOf('acceptance', [entry], [], {})
  assert.equal(retired.viewRegistered, true)
  assert.ok(retired.renderError !== undefined && retired.renderError.length > 0)
  // 同 key 另一个条目接替（上游 shadowing）：渲染接替者，不沿用旧错误
  assert.deepEqual(pageFactsOf('acceptance', [entry, { options: { key: 'acceptance' } }], [{ options: { key: 'acceptance' } }], { acceptance: 'TypeError: boom' }), { viewRegistered: true })
  assert.deepEqual(pageFactsOf('acceptance', [], [], {}), { viewRegistered: false })
  const v = pluginViewOf(cap, ready(avail('available')), pageFactsOf('acceptance', [entry], [], { acceptance: 'TypeError: boom' }), true)
  assert.deepEqual(v.form === 'A' ? [v.state, v.reason, v.action.kind] : [v.form], ['failed', 'render_failed', 'recover'])
  assert.match(v.form === 'A' ? v.text : '', /重新加载页面/u)
})

test('F009-CODE-006：读取 availability 失败 → 说明原因 + 重试；返回列表缺该能力 → 兜底 blocked + 重试，不永久「正在读取」', () => {
  const failed = pluginViewOf(cap, { status: 'error', message: 'socket closed' }, ok, true)
  assert.deepEqual(failed.form === 'A' ? [failed.reason, failed.action.kind] : [failed.form], ['query_failed', 'retry'])
  assert.match(failed.form === 'A' ? failed.text : '', /socket closed/u)
  const missing = pluginViewOf(cap, { status: 'ready', list: [] }, ok, true)
  assert.deepEqual(missing.form === 'A' ? [missing.state, missing.reason, missing.action.kind] : [missing.form], ['blocked', 'not_listed', 'retry'])
})

test('F033 T011 / AC-004：task.view 缺失态矩阵——契约派生的每一态与查询失败态都显式渲染（不落上游 fallback，静默失效清单 #3）', () => {
  // 门禁 tools/check-keyed-slots.mjs 按「以状态值为实参的断言」核对本用例：契约 PLUGIN_CAPABILITY_STATES 去掉 available，再加查询失败。
  const formA = (v: ReturnType<typeof pluginViewOf>) => (v.form === 'A' ? { state: v.state, reason: v.reason, hasText: v.text.length > 0 } : { form: v.form })
  assert.deepEqual(formA(pluginViewOf(cap, ready(avail('absent', 'not_installed')), ok, true)), { state: 'absent', reason: 'not_installed', hasText: true })
  assert.deepEqual(formA(pluginViewOf(cap, ready(avail('blocked', 'disabled')), ok, true)), { state: 'blocked', reason: 'disabled', hasText: true })
  assert.deepEqual(formA(pluginViewOf(cap, ready(avail('failed', 'load_failed')), ok, true)), { state: 'failed', reason: 'load_failed', hasText: true })
  assert.deepEqual(formA(pluginViewOf(cap, ready(avail('incompatible', 'contract_mismatch', 'v1 ≠ v2')), ok, true)), { state: 'incompatible', reason: 'contract_mismatch', hasText: true })
  assert.deepEqual(formA(pluginViewOf(cap, { status: 'error', message: 'socket closed' }, ok, true)), { state: 'unknown', reason: 'query_failed', hasText: true })
  // degraded 是形态 B + 角标（视图照常渲染，角标说明哪个贡献不可用），不是空白。
  const degraded = pluginViewOf(cap, ready(avail('degraded', 'optional_contribution_failed', 'outline')), ok, true)
  assert.deepEqual([degraded.form, degraded.form === 'B' ? degraded.badge : undefined], ['B', 'outline 不可用'], 'degraded')
})

test('F015 T014（关闭 ADR-0010 Q-001）：owner props 只有 taskId 与可选 focus；不带 focus 时与旧调用形状完全一致', () => {
  assert.deepEqual(taskViewOwnerOf('tsk_1', undefined), { taskId: 'tsk_1' })
  assert.deepEqual(Object.keys(taskViewOwnerOf('tsk_1', undefined)), ['taskId'], '旧插件看到的 owner 不多任何键')
  assert.deepEqual(taskViewOwnerOf('tsk_1', { kind: 'output', outputRefId: 'out_1' }), { taskId: 'tsk_1', focus: { kind: 'output', outputRefId: 'out_1' } })
  assert.deepEqual(taskViewOwnerOf('tsk_1', { kind: 'dispatch', dispatchId: 'dsp_1' }), { taskId: 'tsk_1', focus: { kind: 'dispatch', dispatchId: 'dsp_1' } })
})

test('F015-CODE-014：产出「打开」带的焦点只用于那一次进入资源页签——离开资源页签即清空，此后手动进入不再重放旧定位', async () => {
  const model = await import('../src/client/views/task/plugin-view-model.ts') as Record<string, unknown>
  const focusAfterTab = model['focusAfterTab'] as ((focus: unknown, tab: string) => unknown) | undefined
  assert.equal(typeof focusAfterTab, 'function', 'plugin-view-model 导出 focusAfterTab')
  // F016 T009：焦点按所属页签记（{ tab, focus }），资源 / 验收各自的定位互不串。
  const focus = { tab: 'resources', focus: { kind: 'output', outputRefId: 'out_1' } }
  assert.equal(focusAfterTab!(focus, 'resources'), focus, '停在资源页签：焦点保留')
  assert.equal(focusAfterTab!(focus, 'room'), undefined, '离开：清空')
  assert.equal(focusAfterTab!(undefined, 'resources'), undefined)
  const src = readFileSync(new URL('../src/client/workbench.tsx', import.meta.url), 'utf8')
  assert.match(src, /setPluginFocus\(f => focusAfterTab\(f, tab\)\)/u, '工作面按页签变化经 focusAfterTab 清空焦点')
})
