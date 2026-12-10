/**
 * F047 T901 [TEST]（`AC-001`、`FR-001`、`US-004`；兼作 T007 的 verify）—— agy 执行器作为可选 bundle 的登记，与启用 / 停用后的运行时 tab。
 * 验收轨，只依据 spec FR-001 / AC-001 与 design §1 影响面表、§6 的公开约定，不读 F047 产品实现。
 *
 * 被测接口（见 `support/agy-api.ts`）：`index.ts` 的 `name` / `inject` / `Config` / `apply`；已有登记点（只读其现有公开导出）：
 * `bundle/optional-bundles.json`、contracts `EXECUTOR_PLUGIN_CATALOG`、core-ui `ORKEST_BUNDLES` / `executorBundleOf` / `PLUGIN_ROWS`、
 * core-ui settings `EXECUTOR_GROUPS` / `servedGroupsOf`、`row-config-model.ts` 的行说明、core-domain `tabsOf`（运行时 tab 三态）。
 *
 * 验收轨补充假设（实现轨照此实现）：
 * 1. 包名 `@qiaozhi/orkest-executor-agy`、目录 `packages/executor-agy`、唯一一行 id `orkest-executor-agy`；执行器 id 与显示名都是 `agy`；
 *    `ORKEST_BUNDLES` 的键名为 `agy`。
 * 2. 设置「执行器」页 agy 一组：命名空间 = 行 id，至少一个 `cliPath` 字段（CLI 路径），只读项里有一项标签含「私有」（私有目录，design §6）。
 * 3. 「停用后消失」按现有运行时 tab 三态口径（F014 FR-002）解读：停用 → tab 保留、状态 `disabled`、写明「agy 执行器已停用」且组合不可派工；
 *    未安装（插件清单里没有）→ 没有 agy tab；两种情况下其它执行器的 tab 不变。spec 字面「消失」与 F014 的「停用保留 tab」不一致，已在汇报里列出。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

import type { IndexModule } from './support/agy-api.ts'
import { load } from './support/fake-agy.ts'

const ROOT = new URL('../../../', import.meta.url)
const PKG = '@qiaozhi/orkest-executor-agy'
const ROW = 'orkest-executor-agy'

const readJson = <T>(rel: string): T => JSON.parse(readFileSync(new URL(rel, ROOT), 'utf8')) as T

test('AC-001：可选 bundle 清单登记 agy 一行（包名、目录、行 id），包本身声明 dsh bundle 补丁', () => {
  const manifest = readJson<{ bundles: { package: string; dir: string; rows: { id: string; name: string }[] }[] }>('bundle/optional-bundles.json')
  const entry = manifest.bundles.find(b => b.package === PKG)
  assert.ok(entry !== undefined, 'bundle/optional-bundles.json 尚未登记 @qiaozhi/orkest-executor-agy（T007）')
  assert.equal(entry.dir, 'packages/executor-agy')
  assert.deepEqual(entry.rows, [{ id: ROW, name: PKG }])
  assert.ok(existsSync(new URL('packages/executor-agy/package.json', ROOT)), 'packages/executor-agy/package.json（T007）')
  const pkg = readJson<{ name: string; dsh?: { bundle?: { patch?: string } } }>('packages/executor-agy/package.json')
  assert.equal(pkg.name, PKG)
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(existsSync(new URL('packages/executor-agy/cordis.patch.yml', ROOT)))
})

test('AC-001：插件行入口 name = 包名，inject 含 orkestRunner 与 orkestExecutors，导出 apply 与 Config', async () => {
  const mod = await load<IndexModule>('index.ts', 'T007', ['name', 'inject', 'apply', 'Config', 'createAgyAdapter'])
  assert.equal(mod.name, PKG)
  for (const service of ['orkestRunner', 'orkestExecutors']) assert.ok(mod.inject.includes(service), `inject 含 ${service}`)
  assert.equal(typeof mod.apply, 'function')
  assert.equal(mod.Config.dict['binary']?.meta?.volatile, true, 'CLI 路径覆盖 binary 为 volatile（设置页可改、下一次探测 / 拉起生效）')
})

test('AC-001：已知执行器插件目录有 agy（运行时页据此合成 tab；不是 Core 内置）', async () => {
  const { EXECUTOR_PLUGIN_CATALOG } = await import('@qiaozhi/orkest-contracts')
  const agy = EXECUTOR_PLUGIN_CATALOG.find(e => e.executorId === 'agy')
  assert.ok(agy !== undefined, 'EXECUTOR_PLUGIN_CATALOG 尚未登记 agy（T007）')
  assert.equal(agy.moduleName, PKG)
  assert.equal(agy.displayName, 'agy')
  assert.equal(agy.coreBuiltin, undefined, 'agy 是可选插件，不随 Core 装载')
})

test('AC-001：插件面板——core-ui 的 bundle 表、执行器 → bundle 映射与配置页行登记 agy', async () => {
  const bundles = await import('../../core-ui/src/client/plugin-bundles.ts') as unknown as {
    ORKEST_BUNDLES: Record<string, string>; executorBundleOf(id: string): string | undefined; PLUGIN_ROWS: readonly { bundle: string; rowId: string; kind: string }[]
  }
  assert.equal(bundles.ORKEST_BUNDLES['agy'], PKG, 'ORKEST_BUNDLES.agy（T007）')
  assert.equal(bundles.executorBundleOf('agy'), PKG)
  assert.deepEqual(bundles.PLUGIN_ROWS.filter(r => r.rowId === ROW), [{ bundle: PKG, rowId: ROW, kind: 'executor' }])
  const rowCopy = readFileSync(new URL('packages/core-ui/src/client/settings/row-config-model.ts', ROOT), 'utf8')
  assert.match(rowCopy, /'orkest-executor-agy':\s*'[^']*agy[^']*'/u, '行详情的一句话说明（row-config-model.ts）')
})

test('AC-001：设置「执行器」页有 agy 一组（CLI 路径可写、私有目录只读），仅在其命名空间在服务时出现', async () => {
  const model = await import('../../core-ui/src/client/settings/executors-model.ts')
  const group = model.EXECUTOR_GROUPS.find(g => g.ns === ROW)
  assert.ok(group !== undefined, 'EXECUTOR_GROUPS 尚未有 agy 组（T007）')
  assert.equal(group.executorId, 'agy')
  assert.equal(group.title, 'agy')
  assert.ok(group.fields.some(f => f.cliPath === true), 'CLI 路径字段（旁边并列 runner 的 cliPaths.agy）')
  assert.ok(group.readonly.some(r => /私有/u.test(r.label)), '私有目录只读显示')
  assert.ok(model.servedGroupsOf(new Set([ROW])).some(g => g.ns === ROW), '在服务时出现')
  assert.equal(model.servedGroupsOf(new Set(['orkest-executor-codex'])).some(g => g.ns === ROW), false, '停用（不在服务）时不出现')
})

test('AC-001：运行时 tab——启用且已加载出 agy tab；停用 → tab 标已停用、组合不可派工；未安装 → 没有 agy tab；其它执行器不受影响', async () => {
  const { tabsOf } = await import('@qiaozhi/orkest-core-domain')
  const { EXECUTOR_PLUGIN_CATALOG } = await import('@qiaozhi/orkest-contracts')
  assert.ok(EXECUTOR_PLUGIN_CATALOG.some(e => e.executorId === 'agy'), '前提：目录登记 agy（T007）')
  const CODEX = '@qiaozhi/orkest-executor-codex'
  const row = (moduleName: string, enabled: boolean, fiberPhase: 'active' | null) => ({ moduleName, enabled, fiberPhase })
  const loaded = (...ids: string[]) => ids.map(executorId => ({ executorId, displayName: executorId }))

  const on = tabsOf(loaded('codex', 'agy'), [row(CODEX, true, 'active'), row(PKG, true, 'active')])
  assert.equal(on.find(t => t.key === 'agy')?.state, 'enabled')

  const off = tabsOf(loaded('codex'), [row(CODEX, true, 'active'), row(PKG, false, null)])
  const agy = off.find(t => t.key === 'agy')
  assert.equal(agy?.state, 'disabled')
  assert.match(agy?.reason ?? '', /^agy 执行器已停用/u)
  assert.equal(off.find(t => t.key === 'codex')?.state, 'enabled', '其它执行器不受影响')

  const absent = tabsOf(loaded('codex'), [row(CODEX, true, 'active')])
  assert.equal(absent.some(t => t.key === 'agy'), false, '未安装：没有 agy tab')
  assert.deepEqual(absent.map(t => t.key), ['overview', 'dsh-native', 'codex'])
})
