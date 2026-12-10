/**
 * F013 T019（`FR-001`、`FR-002`、`AC-001`、`AC-002`；design §2 / §6「任务与协作」）——「任务与协作」设置页。
 *
 * - 读投影里的生效值，缺字段按 schema 缺省；前缀失焦校验（与 core-domain / core-service 同一条规则）；
 * - 默认档三选一、协调载体选「dsh 原生缺省模型」即清除字段；当前载体不在清单里照样列出并注明；
 * - 页面只在 `orkest-core-service` 在服务时注册（whileServed），排在 dsh 自带页之后（order 30），撤下即注销。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { TASK_KEY_PREFIX_PATTERN } from '@qiaozhi/orkest-core-domain'
import type { ComboOption } from '@qiaozhi/orkest-core-service/types'

import { COLLAB_COPY, COLLAB_NS, COLLAB_SECTION, KEY_PREFIX_RULE, carrierOptionsOf, carrierWriteOf, collabValuesOf, prefixWriteOf, tierOptionsOf, tierWriteOf } from '../src/client/settings/collab-model.ts'
import { installSettingsSections } from '../src/client/settings/install-settings.ts'
import type { SettingsScope } from '../src/client/settings/install-settings.ts'

test('生效值：读投影，缺字段与坏值按 schema 缺省（ATL / 标准 / 原生载体）', () => {
  assert.deepEqual(collabValuesOf(undefined), { keyPrefix: 'ATL', defaultTier: 'standard', carrier: '' })
  assert.deepEqual(collabValuesOf({ tasks: { keyPrefix: 'WEB' }, approval: { defaultTier: 'strict' }, coordinator: { defaultCarrier: 'codex/gpt-5' } }), { keyPrefix: 'WEB', defaultTier: 'strict', carrier: 'codex/gpt-5' })
  assert.deepEqual(collabValuesOf({ tasks: { keyPrefix: '1x' }, approval: { defaultTier: 'loose' } }), { keyPrefix: 'ATL', defaultTier: 'standard', carrier: '' })
})

test('前缀规则与 core-domain / core-service 一致', () => {
  assert.equal(KEY_PREFIX_RULE.source, TASK_KEY_PREFIX_PATTERN.source)
  const config = readFileSync(new URL('../../core-service/src/config.ts', import.meta.url), 'utf8')
  assert.ok(config.includes(`KEY_PREFIX_PATTERN = /${KEY_PREFIX_RULE.source}/u`), 'core-service Config 的 pattern')
})

test('前缀失焦：不变不写；非法写明规则不写；合法写 tasks.keyPrefix（去首尾空白、带修订号）', () => {
  const current = collabValuesOf({ tasks: { keyPrefix: 'ATL' } })
  assert.deepEqual(prefixWriteOf(' ATL ', current, 3), { kind: 'none' })
  for (const bad of ['', '1AB', 'A-B', 'ABCDEFGHIJK', '中文']) assert.deepEqual(prefixWriteOf(bad, current, 3), { kind: 'invalid', text: COLLAB_COPY.prefixRule }, bad)
  assert.deepEqual(prefixWriteOf(' web ', current, 3), { kind: 'write', write: { ns: COLLAB_NS, path: ['tasks', 'keyPrefix'], value: 'web', revision: 3 } })
})

test('默认档三选一写 approval.defaultTier；载体选原生缺省 = 清除字段（unset），选组合写 coordinator.defaultCarrier', () => {
  assert.deepEqual(tierOptionsOf().map(o => o.value), ['strict', 'standard', 'auto'])
  assert.deepEqual(tierWriteOf('auto', 5), { ns: COLLAB_NS, path: ['approval', 'defaultTier'], value: 'auto', revision: 5 })
  assert.deepEqual(carrierWriteOf('', 5), { ns: COLLAB_NS, path: ['coordinator', 'defaultCarrier'], value: undefined, revision: 5 })
  assert.deepEqual(carrierWriteOf('codex/gpt-5', 5), { ns: COLLAB_NS, path: ['coordinator', 'defaultCarrier'], value: 'codex/gpt-5', revision: 5 })
})

test('载体选项：原生缺省在最前；当前值不在协调载体清单里照样列出并注明', () => {
  const combos = [] as readonly ComboOption[]
  const out = carrierOptionsOf(['codex/gpt-5'], combos, 'claude-code/opus')
  assert.equal(out[0]?.value, '')
  assert.equal(out[0]?.label, COLLAB_COPY.carrierNative)
  assert.deepEqual(out.map(o => o.value), ['', 'codex/gpt-5', 'claude-code/opus'])
  assert.ok(out[2]?.label.endsWith(COLLAB_COPY.carrierMissing))
  assert.deepEqual(carrierOptionsOf(['codex/gpt-5'], combos, '').map(o => o.value), ['', 'codex/gpt-5'])
})

test('注册：只在 orkest-core-service 在服务时登记 settings.section（id / order 30 / 标签）；不在服务即注销；卸载全部注销', () => {
  const registered: { id: string; order: number; label: string }[] = []
  let served: ((s: ReadonlySet<string>) => () => void) | undefined
  let watched: readonly string[] = []
  const scope: SettingsScope = {
    slots: {
      inject: (_key: string, cb: () => unknown) => cb() as () => void,
      register: (opts: never) => { const o = opts as { name: string; id: string; order: number; label?: () => string }; if (o.name !== 'settings.section') return () => undefined; const row = { id: o.id, order: o.order, label: o.label?.() ?? '' }; registered.push(row); return () => { registered.splice(registered.indexOf(row), 1) } },
    } as never,
    configForms: {
      get: () => ({ getSnapshot: () => ({ status: 'loading', value: undefined, revision: undefined, writable: false }), subscribe: () => () => undefined }),
      describe: () => ({ getSnapshot: () => ({}), subscribe: () => () => undefined, ensure: async () => undefined }),
      whileServed: (ns, register) => { if (ns.includes(COLLAB_NS)) { watched = ns; served = register; return () => { offServed?.() } } return () => undefined },
    },
    remote: { settings: { mutate: async () => ({ ok: true, value: {} }) } },
  }
  let offServed: (() => void) | undefined
  const dispose = installSettingsSections(scope, { connection: { get: () => undefined, subscribe: () => () => undefined } as never, sections: { collab: () => 'CollabSection', executors: () => 'ExecutorsSection', repos: () => 'ReposSection', about: () => 'About', rowConfig: () => 'Row' }, openPluginBundle: () => true, selectOrkest: () => undefined })
  assert.deepEqual(watched, [COLLAB_NS])
  assert.deepEqual(registered, [], '还没在服务：不出现')
  offServed = served?.(new Set([COLLAB_NS]))
  assert.deepEqual(registered, [{ id: COLLAB_SECTION.id, order: 30, label: '任务与协作' }])
  offServed?.()
  offServed = undefined
  assert.deepEqual(registered, [], '不在服务：注销')
  offServed = served?.(new Set([COLLAB_NS]))
  dispose()
  assert.deepEqual(registered, [], '卸载：注销')
})

test('接线：客户端入口经可选注入装设置页；页面写入经 writeSettingsField、页底带「权限预设」说明（DOC-018）', () => {
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(index, /installSettings\(ctx as unknown as SettingsInjector, \{ connection, sections: \{ collab: collabSectionOf, executors: executorsSectionOf, repos: reposSectionOf, about: aboutItemOf, rowConfig: \(deps, row\) => rowConfigOf\(deps, row, collabSectionOf\(deps\)\) \}, openPluginBundle, selectOrkest: /u)
  const install = readFileSync(new URL('../src/client/settings/install-settings.ts', import.meta.url), 'utf8')
  assert.match(install, /\['slots', 'configForms', 'remote', 'remote\.settings'\]/u)
  const row = readFileSync(new URL('../src/client/settings/field-row.tsx', import.meta.url), 'utf8')
  assert.match(row, /writeSettingsField\(deps, write\)/u)
  const section = readFileSync(new URL('../src/client/settings/collab-section.tsx', import.meta.url), 'utf8')
  assert.match(section, /COLLAB_COPY\.presetNote/u)
  assert.match(section, /onBlur=\{onPrefixBlur\}/u, '前缀失焦才写')
})
