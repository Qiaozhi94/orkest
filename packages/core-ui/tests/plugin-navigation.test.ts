/**
 * F013 T024（`FR-010`、`FR-012`、`AC-010`；design §2 / §6「去启用 / 去配置」「插件详情配置页」；文档检视 F013-DOC-017）。
 *
 * - `ORKEST_BUNDLES` 的包名与各包 `package.json`、`bundle/optional-bundles.json` 一致；`PLUGIN_ROWS` 的行 id 在对应 bundle 补丁里；
 * - 打开插件面板：有 `pluginNavigation` 先 `beforeOpen` 再 `openBundle`；没有退回 `selectPanel('plugins')`；都不行返回 false；
 * - 运行时页与插件视图的「去启用 / 去配置」改走它（按执行器 / 能力的包）；
 * - 插件面板行详情配置页：core-ui 为 Core 三行、本机运行时、共享层与四个执行器常驻登记，键 `<包名>#<行 id>`；Core 三行带「不要单独停用」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { ORKEST_BUNDLES, PLUGIN_ROWS, executorBundleOf, openPluginBundleOf, rowConfigKey } from '../src/client/plugin-bundles.ts'
import { installSettingsSections } from '../src/client/settings/install-settings.ts'
import type { SettingsScope } from '../src/client/settings/install-settings.ts'
import { ROW_CONFIG_COPY, rowSummaryOf } from '../src/client/settings/row-config-model.ts'
import { capabilityOfTab, pluginViewOf } from '../src/client/views/task/plugin-view-model.ts'

const REPO = new URL('../../../', import.meta.url)
const read = (rel: string): string => readFileSync(new URL(rel, REPO), 'utf8')
const nameOf = (dir: string): string => (JSON.parse(read(`${dir}/package.json`)) as { name: string }).name
const optional = (JSON.parse(read('bundle/optional-bundles.json')) as { bundles: { package: string; dir: string; rows: { id: string }[] }[] }).bundles

test('ORKEST_BUNDLES 的包名与各包 package.json、optional-bundles.json 一致；Core 是 bundle/', () => {
  assert.equal(ORKEST_BUNDLES.core, nameOf('bundle'))
  const values = Object.values(ORKEST_BUNDLES).filter(n => n !== ORKEST_BUNDLES.core).sort()
  assert.deepEqual(values, optional.map(b => b.package).sort(), '可选 bundle 一个不多一个不少')
  for (const b of optional) assert.equal(nameOf(b.dir), b.package, b.dir)
})

test('PLUGIN_ROWS 的行 id 都在对应 bundle 的补丁里；通知行由 notify 自己登记，不在此列', () => {
  for (const row of PLUGIN_ROWS) {
    const patch = row.bundle === ORKEST_BUNDLES.core ? read('bundle/cordis.patch.yml') : read(`${optional.find(b => b.package === row.bundle)?.dir ?? '?'}/cordis.patch.yml`)
    assert.match(patch, new RegExp(`- id: ${row.rowId}\\b`, 'u'), `${row.bundle}#${row.rowId}`)
    assert.notEqual(rowSummaryOf(row.rowId), row.rowId, `${row.rowId} 有摘要`)
  }
  assert.equal(PLUGIN_ROWS.some(r => r.rowId === 'orkest-notify'), false)
  // F041：执行器共享层的两行与 dsh 原生成员执行器并入 Core 的包（配置页仍按执行器类）。
  assert.deepEqual(PLUGIN_ROWS.filter(r => r.bundle === ORKEST_BUNDLES.core).map(r => [r.rowId, r.kind]), [['orkest-core-storage', 'core'], ['orkest-core-service', 'core-service'], ['orkest-core-ui', 'core'], ['orkest-runner-local', 'executor'], ['orkest-executor-shared', 'executor'], ['orkest-executor-dsh-native', 'executor']])
})

test('执行器 → bundle；dsh 原生归 Core；不认识的（替身）没有包（打开插件列表），不退回已并入 Core 的执行器共享层', () => {
  assert.equal(executorBundleOf('codex'), ORKEST_BUNDLES.codex)
  assert.equal(executorBundleOf('claude-code'), ORKEST_BUNDLES.claudeCode)
  assert.equal(executorBundleOf('zcode'), ORKEST_BUNDLES.zcode)
  assert.equal(executorBundleOf('dsh-native'), ORKEST_BUNDLES.core)
  assert.equal(executorBundleOf('e2e-full'), undefined)
  assert.equal(Object.values(ORKEST_BUNDLES).includes('@qiaozhi/orkest-executor-shared' as never), false, '执行器共享层不再是一个包')
})

test('打开插件面板：有 pluginNavigation 先 beforeOpen 再 openBundle；没有退回 selectPanel(plugins)；都不行返回 false', () => {
  const calls: string[] = []
  let nav: { openBundle(p: string): void } | undefined = { openBundle: p => { calls.push(`open:${p}`) } }
  let panelMissing = false
  const open = openPluginBundleOf({ navigation: () => nav, selectPanel: key => { if (panelMissing) throw new Error('no panel'); calls.push(`select:${key}`) } })
  assert.equal(open(ORKEST_BUNDLES.notify, () => { calls.push('close') }), true)
  assert.deepEqual(calls, ['close', `open:${ORKEST_BUNDLES.notify}`])
  calls.length = 0
  nav = undefined
  assert.equal(open(ORKEST_BUNDLES.codex), true)
  assert.deepEqual(calls, ['select:plugins'])
  panelMissing = true
  assert.equal(open(ORKEST_BUNDLES.codex), false)
})

test('F013-CODE-004 退回分支：插件面板不在（selectPanel 抛错）时不调 beforeOpen——设置弹窗不关，「没有找到」写得出来；面板在时先选面板再关弹窗', () => {
  const calls: string[] = []
  let panelMissing = true
  const open = openPluginBundleOf({ navigation: () => undefined, selectPanel: key => { if (panelMissing) throw new Error('no panel'); calls.push(`select:${key}`) } })
  assert.equal(open(ORKEST_BUNDLES.codex, () => { calls.push('close') }), false)
  assert.equal(calls.length, 0, '弹窗没被关')
  panelMissing = false
  assert.equal(open(ORKEST_BUNDLES.codex, () => { calls.push('close') }), true)
  assert.deepEqual(calls, ['select:plugins', 'close'])
})

test('插件视图缺失态的动作带能力的包；运行时页按执行器的包打开；工作面经 openPluginBundle', () => {
  const view = pluginViewOf(capabilityOfTab('acceptance'), { status: 'ready', list: [{ capability_id: 'evidence', state: 'absent', reason_code: 'not_installed' }] } as never, { viewRegistered: false } as never, true)
  assert.equal(view.form, 'A')
  assert.deepEqual(view.form === 'A' ? [view.action.kind, view.action.package] : [], ['open_plugins', ORKEST_BUNDLES.evidence])
  const surface = read('packages/core-ui/src/client/views/runtime/runtime-surface.tsx')
  assert.match(surface, /openPlugins\(executorBundleOf\(shown\.key\)\)/u)
  assert.match(surface, /openPlugins\(executorBundleOf\(executor\.executorId\)\)/u)
  assert.match(surface, /openPlugins\(undefined\)/u, '概览「去插件面板」装执行器：打开插件列表')
  const workbench = read('packages/core-ui/src/client/workbench.tsx')
  assert.match(workbench, /openPluginsOf\(surface\.host, a\.package\)/u)
  const index = read('packages/core-ui/src/client/index.ts')
  assert.match(index, /workbenchHost\.openPluginBundle = openPluginBundle/u)
})

test('行详情配置页：core-ui 为 PLUGIN_ROWS 常驻登记 plugins.row.config（键 <包名>#<行 id>）；Core 三行带「不要单独停用」', () => {
  const keys: string[] = []
  const scope: SettingsScope = {
    slots: { inject: (_k: string, cb: () => unknown) => cb() as () => void, register: (o: never) => { const r = o as { name: string; key?: string }; if (r.name === 'plugins.row.config') keys.push(r.key ?? ''); return () => undefined } } as never,
    configForms: { get: () => ({ getSnapshot: () => ({ status: 'loading', value: undefined, revision: undefined, writable: false }), subscribe: () => () => undefined }), describe: () => ({ getSnapshot: () => ({}), subscribe: () => () => undefined, ensure: async () => undefined }), whileServed: () => () => undefined },
    remote: { settings: { mutate: async () => ({ ok: true, value: {} }) } },
  }
  installSettingsSections(scope, { connection: { get: () => undefined, subscribe: () => () => undefined } as never, sections: { collab: () => 'C', executors: () => 'E', repos: () => 'R', about: () => 'A', rowConfig: () => 'Row' }, openPluginBundle: () => true, selectOrkest: () => undefined })
  assert.deepEqual(keys, PLUGIN_ROWS.map(r => rowConfigKey(r.bundle, r.rowId)))
  assert.match(ROW_CONFIG_COPY.coreHint, /不要单独停用/u)
  const row = read('packages/core-ui/src/client/settings/row-config.tsx')
  assert.match(row, /row\.kind !== 'executor' && <p data-row-config-core-hint/u)
})
