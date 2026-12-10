/**
 * F020 T017（FR-008；design §10 DQ-001）：插件配置 `Config`（Schemastery，由 profile 承载、dsh 配置编辑器编辑，ADR-0010）。
 *
 * 缺省值与 `DEFAULT_SETTINGS` 一致（两个渠道、四类全开、桌面正文最简）；坏值当场被拒；设置说明写清每一项，并带两句
 * 必须在的话：dsh-notifier 的分工（DQ-001）与「附标题」会把未命名任务 / 会话的首条消息首行带上锁屏（FR-007）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Config, DSH_NOTIFIER_NOTE, TITLE_DETAIL_NOTE, settingsOf } from '../src/config.ts'
import { DEFAULT_SETTINGS, NOTIFY_KINDS } from '../src/types.ts'

interface SchemaLike {
  readonly meta: { readonly description?: unknown; readonly default?: unknown }
  readonly dict?: Record<string, SchemaLike>
  readonly list?: readonly SchemaLike[]
  readonly inner?: SchemaLike
  readonly value?: unknown
}

/** 一个 schema 及其全部子 schema 的说明文字。 */
function descriptions(schema: SchemaLike): string[] {
  const own = typeof schema.meta.description === 'string' ? [schema.meta.description] : Object.values((schema.meta.description ?? {}) as Record<string, string>)
  const children = [...Object.values(schema.dict ?? {}), ...(schema.list ?? []), ...(schema.inner === undefined ? [] : [schema.inner])]
  return [...own, ...children.flatMap(descriptions)]
}

test('缺省值与 DEFAULT_SETTINGS 一致', () => {
  assert.deepEqual(settingsOf(Config({})), DEFAULT_SETTINGS)
  assert.deepEqual(settingsOf(Config(undefined as never)), DEFAULT_SETTINGS)
  assert.deepEqual(settingsOf(Config({ kinds: {} } as never)), DEFAULT_SETTINGS, '只写了 kinds 的空对象也按缺省全开')
})

test('取值：渠道、四类与桌面详略逐项生效；坏值当场被拒', () => {
  const s = settingsOf(Config({ inApp: false, desktop: true, kinds: { verify: false }, desktopDetail: 'title' } as never))
  assert.deepEqual(s, { inApp: false, desktop: true, kinds: { approval: true, decide: true, verify: false, problem: true }, desktopDetail: 'title' })
  assert.throws(() => Config({ inApp: 'yes' } as never))
  assert.throws(() => Config({ desktopDetail: 'full' } as never))
  assert.throws(() => Config({ kinds: { approval: 1 } } as never))
})

test('设置说明：每一项都有说明；带 dsh-notifier 的分工与「附标题」的锁屏提示', () => {
  const schema = Config as unknown as SchemaLike
  const all = descriptions(schema).join('\n')
  assert.ok(DSH_NOTIFIER_NOTE.includes('dsh-notifier 只提醒 dsh 自己的会话，Orkest 成员与协调的提醒由本插件负责'))
  assert.ok(all.includes(DSH_NOTIFIER_NOTE), '插件说明里有 dsh-notifier 那句（DQ-001）')
  assert.ok(TITLE_DETAIL_NOTE.includes('未命名的任务 / 会话会显示首条消息的首行，可能出现在锁屏上'))
  const detail = schema.dict?.desktopDetail
  assert.ok(detail !== undefined)
  assert.ok(descriptions(detail).join('\n').includes(TITLE_DETAIL_NOTE), "desktopDetail 的 'title' 选项说明里写明锁屏风险（FR-007）")
  for (const key of ['inApp', 'desktop', 'kinds', 'desktopDetail']) {
    const field = schema.dict?.[key]
    assert.ok(field !== undefined && typeof field.meta.description === 'string' && field.meta.description.length > 0, `${key} 有说明`)
  }
  for (const kind of NOTIFY_KINDS) {
    const field = schema.dict?.kinds?.dict?.[kind]
    assert.ok(field !== undefined && typeof field.meta.description === 'string' && field.meta.description.length > 0, `kinds.${kind} 有说明`)
  }
})
