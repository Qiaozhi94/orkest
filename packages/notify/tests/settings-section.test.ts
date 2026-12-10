/**
 * F013 T022（`FR-007`、`AC-007`；design §2 / §6「通知」）—— 通知插件自己注册「通知」设置页。
 *
 * - 两个渠道开关、四类开关、桌面正文详细度；缺字段按缺省（两个渠道、四类全开、最简）；
 * - 写入路径：`inApp` / `desktop` / `kinds.<类>` / `desktopDetail`（都是 volatile，T011）；
 * - 文案与插件 `Config` 的说明同文（F020 一致）；类型名与 `KIND_LABELS` 同文；
 * - 只在 `orkest-notify` 在服务时注册（order 33），不由 core-ui 代绘（#5）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { Config } from '../src/config.ts'
import { KIND_LABELS } from '../src/kind-map.ts'
import { NOTIFY_KINDS } from '../src/types.ts'
import {
  KIND_SETTING_NOTES, NOTIFY_NS, NOTIFY_ROW_KEY, NOTIFY_SECTION, NOTIFY_SETTINGS_COPY, detailWriteOf, installNotifySettings, notifyValuesOf, switchRowsOf, switchWriteOf,
} from '../src/client/settings-model.ts'
import type { NotifySettingsScope } from '../src/client/settings-model.ts'

type Node = { readonly meta?: { readonly description?: unknown; readonly volatile?: boolean }; readonly dict?: Record<string, Node>; readonly list?: readonly Node[] }
const describe = (n: Node | undefined): string => {
  const d = n?.meta?.description
  return typeof d === 'string' ? d : typeof d === 'object' && d !== null ? String(Object.values(d)[0]) : ''
}

test('生效值：缺字段与坏值按缺省（两个渠道、四类全开、最简）', () => {
  assert.deepEqual(notifyValuesOf(undefined), { inApp: true, desktop: true, kinds: { approval: true, decide: true, verify: true, problem: true }, desktopDetail: 'minimal' })
  assert.deepEqual(notifyValuesOf({ inApp: false, kinds: { problem: false, verify: 'x' }, desktopDetail: 'title' }), { inApp: false, desktop: true, kinds: { approval: true, decide: true, verify: true, problem: false }, desktopDetail: 'title' })
})

test('开关与写入路径：渠道 inApp / desktop，类型 kinds.<类>，详细度 desktopDetail；都是 volatile', () => {
  const rows = switchRowsOf(notifyValuesOf({ desktop: false }))
  assert.deepEqual(rows.channels.map(r => [r.path.join('.'), r.on]), [['inApp', true], ['desktop', false]])
  assert.deepEqual(rows.kinds.map(r => r.path.join('.')), NOTIFY_KINDS.map(k => `kinds.${k}`))
  assert.deepEqual(switchWriteOf(rows.kinds[3]!, false, 4), { ns: NOTIFY_NS, path: ['kinds', 'problem'], value: false, revision: 4 })
  assert.deepEqual(detailWriteOf('title', 4), { ns: NOTIFY_NS, path: ['desktopDetail'], value: 'title', revision: 4 })
  const dict = (Config as unknown as Node).dict ?? {}
  for (const key of ['inApp', 'desktop', 'kinds', 'desktopDetail']) assert.equal(dict[key]?.meta?.volatile, true, `${key} volatile`)
})

test('文案与插件 Config 的说明同文（F020 一致）；类型名与 KIND_LABELS 同文', () => {
  const dict = (Config as unknown as Node).dict ?? {}
  assert.equal(NOTIFY_SETTINGS_COPY.inAppNote, describe(dict['inApp']).replace(/^页内提示：/u, ''))
  assert.equal(NOTIFY_SETTINGS_COPY.desktopNote, describe(dict['desktop']).replace(/^桌面通知：/u, ''))
  const kinds = dict['kinds']?.dict ?? {}
  for (const k of NOTIFY_KINDS) assert.equal(`${KIND_LABELS[k]}：${KIND_SETTING_NOTES[k]}`, describe(kinds[k]), k)
  for (const [i, k] of NOTIFY_KINDS.entries()) assert.equal(switchRowsOf(notifyValuesOf(undefined)).kinds[i]?.label, KIND_LABELS[k])
  const config = readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8')
  assert.ok(config.includes(NOTIFY_SETTINGS_COPY.detailTitle), '附标题的说明同文')
})

test('注册：只在 orkest-notify 在服务时登记「通知」页（order 33）；撤销即注销', () => {
  let watched: readonly string[] = []
  let served: (() => () => void) | undefined
  const registered: string[] = []
  const rows: string[] = []
  const scope: NotifySettingsScope = {
    slots: { inject: (_k, fn) => fn(), register: (o, _c) => { if (o.name !== 'settings.section') { rows.push(o.key ?? ''); return () => undefined } registered.push(`${o.id ?? ''}@${String(o.order)}:${o.label?.() ?? ''}`); return () => { registered.pop() } } },
    configForms: {
      get: () => ({ getSnapshot: () => ({ status: 'loading', value: undefined, revision: undefined, writable: false }), subscribe: () => () => undefined }),
      describe: () => ({ getSnapshot: () => ({}), subscribe: () => () => undefined, ensure: async () => undefined }),
      whileServed: (ns, register) => { watched = ns; served = () => register(new Set(ns)); return () => undefined },
    },
    remote: { settings: { mutate: async () => ({ ok: true, value: {} }) } },
  }
  installNotifySettings(scope, () => 'NotifySection')
  assert.deepEqual(watched, [NOTIFY_NS])
  assert.deepEqual(registered, [])
  const off = served?.()
  assert.deepEqual(registered, [`${NOTIFY_SECTION.id}@33:通知`])
  off?.()
  assert.deepEqual(registered, [])
  assert.deepEqual(rows, [NOTIFY_ROW_KEY], '插件面板通知行的详情配置页常驻登记')
})

test('接线：客户端入口经可选注入装「通知」页；页面写入经 contracts 的 writeSettingsField', () => {
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(index, /host\.inject\(\['slots', 'configForms', 'remote', 'remote\.settings'\], scope => installNotifySettings\(scope as unknown as NotifySettingsScope, notifySectionOf, notifyRowConfigOf\)\)/u)
  const section = readFileSync(new URL('../src/client/settings-section.tsx', import.meta.url), 'utf8')
  assert.match(section, /writeSettingsField\(deps, w\)/u)
})
