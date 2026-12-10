/**
 * F013 T023（`FR-008`、`AC-008`；design §2 / §6「Orkest 行」）—— dsh 设置常规页的「Orkest」一行。
 *
 * - 版本与提交、数据目录取 `coreFacts()`；Core 未就绪读不到时写「Core 未就绪，暂时读不到」；
 * - Core 状态取 readiness：就绪 / 等待依赖（列出也在等的依赖行）/ 不可用（诊断条目）/ 检查中；
 * - 「复制」的全文含以上各项；常驻注册（`settings.general.item`，order 101），不随命名空间增减。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { CoreFacts } from '@qiaozhi/orkest-core-service/types'

import { ABOUT_COPY, ABOUT_ITEM, aboutOf, coreStatusOf } from '../src/client/settings/about-model.ts'
import { installSettingsSections } from '../src/client/settings/install-settings.ts'
import type { SettingsScope } from '../src/client/settings/install-settings.ts'

const FACTS: CoreFacts = { defaultApprovalTier: 'standard', keyPrefix: 'ATL', workspace: '/w', dataRoot: '/d/storages', lockPath: '/d/orkest.lock', build: { version: '0.1.0', commit: 'abcdef12' } }

test('就绪：版本（提交）、Core 就绪、数据目录；复制全文含实例锁', () => {
  const v = aboutOf({ status: 'ready', facts: FACTS }, { status: 'ready' })
  assert.equal(v.version, 'Orkest 0.1.0（abcdef12）')
  assert.deepEqual(v.core, { state: 'ready', text: '就绪', details: [] })
  assert.equal(v.dataRoot, '/d/storages')
  assert.equal(v.copyText, 'Orkest 0.1.0（abcdef12）\nCore 状态：就绪\n数据目录：/d/storages\n实例锁：/d/orkest.lock')
})

test('Core 未就绪读不到：版本与数据目录写「Core 未就绪，暂时读不到」；数据位置缺省写「读不到」', () => {
  const v = aboutOf({ status: 'error' }, { status: 'checking' })
  assert.equal(v.version, `Orkest（${ABOUT_COPY.notReady}）`)
  assert.equal(v.dataRoot, ABOUT_COPY.notReady)
  assert.equal(v.core.state, 'checking')
  const { dataRoot: _d, lockPath: _l, ...noData } = FACTS
  assert.equal(aboutOf({ status: 'ready', facts: noData }, { status: 'ready' }).dataRoot, ABOUT_COPY.unknownDir)
})

test('Core 状态：等待依赖列出也在等的依赖行；其它不可用给诊断条目', () => {
  const waiting = coreStatusOf({ status: 'unavailable', diagnosis: { inventoryKnown: true, core: 'pending', missing: [{ moduleName: '@qiaozhi/orkest-executor-shared', services: ['orkestExecutors'], problem: 'pending' }, { moduleName: '@qiaozhi/orkest-core-storage', services: ['orkestCoreStorage'], problem: 'disabled' }] } })
  assert.deepEqual([waiting.state, waiting.text, waiting.details], ['waiting', '等待依赖', ['@qiaozhi/orkest-executor-shared']])
  const disabled = coreStatusOf({ status: 'unavailable', diagnosis: { inventoryKnown: true, core: 'disabled', missing: [] } })
  assert.equal(disabled.state, 'unavailable')
  assert.ok(disabled.details.length > 0, '写明原因')
  const v = aboutOf({ status: 'error' }, { status: 'unavailable', diagnosis: { inventoryKnown: true, core: 'disabled', missing: [] } })
  assert.match(v.copyText, /Core 状态：不可用（/u)
})

test('注册：常规页「Orkest」一行常驻（settings.general.item，order 101），与命名空间无关', () => {
  const items: string[] = []
  const scope: SettingsScope = {
    slots: { inject: (_k: string, cb: () => unknown) => cb() as () => void, register: (o: never) => { const r = o as { name: string; id: string; order: number }; if (r.name === 'settings.general.item') items.push(`${r.id}@${String(r.order)}`); return () => { items.pop() } } } as never,
    configForms: { get: () => ({ getSnapshot: () => ({ status: 'loading', value: undefined, revision: undefined, writable: false }), subscribe: () => () => undefined }), describe: () => ({ getSnapshot: () => ({}), subscribe: () => () => undefined, ensure: async () => undefined }), whileServed: () => () => undefined },
    remote: { settings: { mutate: async () => ({ ok: true, value: {} }) } },
  }
  const dispose = installSettingsSections(scope, { connection: { get: () => undefined, subscribe: () => () => undefined } as never, sections: { collab: () => 'C', executors: () => 'E', repos: () => 'R', about: () => 'A', rowConfig: () => 'Row' }, openPluginBundle: () => true, selectOrkest: () => undefined })
  assert.deepEqual(items, [`${ABOUT_ITEM.id}@101`], '没有任何命名空间在服务也出现')
  dispose()
  assert.deepEqual(items, [])
})

test('接线：readiness 变化时重读 coreFacts；复制按钮写剪贴板全文', () => {
  const src = readFileSync(new URL('../src/client/settings/about-item.tsx', import.meta.url), 'utf8')
  assert.match(src, /\}, \[session, readiness\.status\]\)/u)
  assert.match(src, /clipboard\?\.writeText\(view\.copyText\)/u)
})
