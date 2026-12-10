/**
 * F013 T018（`FR-011`、`UX-001`、`UX-002`；design §6「写入」；文档检视 F013-DOC-007）—— 设置字段的写入模型。
 *
 * 上游 `ConfigFormController.mutate` 失败只重读、返回 false，不外露原因；Orkest 的设置页因此**直接调** `settings.mutate`，
 * 按 typert 失败的 `code`（`settings/conflict`、`settings/rejected`）与正文分类，任何失败都重读并显示生效值。
 * 夹具里的拒绝正文取自上游原句（`up:boot/config-editor/src/index.ts:140`、`up:settings/settings/src/index.ts:384,388`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SETTINGS_WRITE_COPY, classifyWriteFailure, fieldStatusText, writeDepsOf, writeSettingsField } from '../src/settings-write.ts'
import type { SettingsMutateLike } from '../src/settings-write.ts'

const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message } })

test('分类：冲突 / 覆盖层固定 / 非 volatile / 插件不在运行 / 其它 rejected 给 schema 原文 / 其它码给原文', () => {
  assert.deepEqual(classifyWriteFailure({ code: 'settings/conflict', message: 'expected revision 3, found 4' }), { kind: 'conflict', text: SETTINGS_WRITE_COPY.conflict })
  assert.deepEqual(classifyWriteFailure({ code: 'settings/rejected', message: 'Configuration for "orkest-core-service" is overridden by a home patch or command-line overlay' }), { kind: 'overlay', text: SETTINGS_WRITE_COPY.overlay, hint: SETTINGS_WRITE_COPY.overlayHint })
  assert.deepEqual(classifyWriteFailure({ code: 'settings/rejected', message: 'Config field "workspace" is not volatile' }), { kind: 'not_volatile', text: SETTINGS_WRITE_COPY.notVolatile })
  assert.deepEqual(classifyWriteFailure({ code: 'settings/rejected', message: 'No configurable plugin entry "orkest-notify"' }), { kind: 'unavailable', text: SETTINGS_WRITE_COPY.unavailable })
  // F013-CODE-006：上游另两句英文原文（up:settings/settings/src/index.ts:386 / 392）也归类，不直接显示。
  assert.deepEqual(classifyWriteFailure({ code: 'settings/rejected', message: 'Plugin entry "orkest-notify" is no longer configurable' }), { kind: 'unavailable', text: SETTINGS_WRITE_COPY.unavailable })
  assert.deepEqual(classifyWriteFailure({ code: 'settings/rejected', message: 'Plugin entry "orkest-notify" has no volatile fields' }), { kind: 'not_volatile', text: SETTINGS_WRITE_COPY.notVolatile })
  assert.deepEqual(classifyWriteFailure({ code: 'settings/rejected', message: 'expected string matching /^[A-Za-z]/ but got "1x"' }), { kind: 'invalid', text: 'expected string matching /^[A-Za-z]/ but got "1x"' })
  assert.deepEqual(classifyWriteFailure({ code: 'gateway/unavailable', message: 'host gone' }), { kind: 'failed', text: 'host gone' })
  assert.deepEqual(classifyWriteFailure({ code: 'settings/rejected', message: '' }), { kind: 'invalid', text: SETTINGS_WRITE_COPY.unknown }, '空正文给兜底文案')
})

test('写入：按命名空间与路径发 set（值为 undefined 发 unset），带读到的修订号；成功不重读', async () => {
  const calls: unknown[] = []
  let reloads = 0
  const settings: SettingsMutateLike = { mutate: async (ns, ops, rev) => { calls.push([ns, ops, rev]); return { ok: true, value: {} } } }
  assert.deepEqual(await writeSettingsField({ settings, reload: async () => { reloads++ } }, { ns: 'orkest-core-service', path: ['tasks', 'keyPrefix'], value: 'WEB', revision: 7 }), { kind: 'saved' })
  assert.deepEqual(await writeSettingsField({ settings, reload: async () => { reloads++ } }, { ns: 'orkest-core-service', path: ['coordinator', 'defaultCarrier'], value: undefined, revision: 8 }), { kind: 'saved' })
  assert.deepEqual(calls, [
    ['orkest-core-service', [{ op: 'set', path: ['tasks', 'keyPrefix'], value: 'WEB' }], 7],
    ['orkest-core-service', [{ op: 'unset', path: ['coordinator', 'defaultCarrier'] }], 8],
  ])
  assert.equal(reloads, 0)
  const accepted: unknown[] = []
  await writeSettingsField({ settings: { mutate: async () => ({ ok: true, value: { ns: 'n', revision: 9 } }) }, reload: async () => undefined, accept: v => { accepted.push(v) } }, { ns: 'n', path: ['a'], value: 1, revision: 8 })
  assert.deepEqual(accepted, [{ ns: 'n', revision: 9 }], '成功回执折回描述镜像')
})

test('失败：分类结果原样返回，并先重读生效值；重读本身失败也不吞掉原因', async () => {
  let reloads = 0
  const settings: SettingsMutateLike = { mutate: async () => fail('settings/conflict', 'stale') }
  assert.equal((await writeSettingsField({ settings, reload: async () => { reloads++ } }, { ns: 'n', path: ['a'], value: 1, revision: 1 })).kind, 'conflict')
  assert.equal(reloads, 1)
  const out = await writeSettingsField({ settings: { mutate: async () => fail('settings/rejected', 'bad value') }, reload: async () => { throw new Error('读不到') } }, { ns: 'n', path: ['a'], value: 1, revision: 1 })
  assert.deepEqual(out, { kind: 'invalid', text: 'bad value' })
})

test('调用本身抛错（装配问题：方法没挂上、参数个数不对）：记为失败并重读，不抛给页面', async () => {
  let reloads = 0
  const out = await writeSettingsField({ settings: { mutate: async () => { throw new Error('settings.mutate is not mounted') } }, reload: async () => { reloads++ } }, { ns: 'n', path: ['a'], value: 1, revision: 1 })
  assert.deepEqual([out, reloads], [{ kind: 'failed', text: 'settings.mutate is not mounted' }, 1])
})

test('字段旁的状态文案：保存中… / 已保存 / 失败：<原因>（覆盖层固定带后一句说明）', () => {
  assert.equal(fieldStatusText({ kind: 'idle' }), undefined)
  assert.equal(fieldStatusText({ kind: 'saving' }), '保存中…')
  assert.equal(fieldStatusText({ kind: 'saved' }), '已保存')
  assert.equal(fieldStatusText({ kind: 'invalid', text: 'bad' }), '失败：bad')
  assert.equal(fieldStatusText({ kind: 'overlay', text: SETTINGS_WRITE_COPY.overlay, hint: SETTINGS_WRITE_COPY.overlayHint }), `失败：${SETTINGS_WRITE_COPY.overlay}。${SETTINGS_WRITE_COPY.overlayHint}`)
  assert.equal(SETTINGS_WRITE_COPY.conflict, '已被别处修改，已刷新')
  assert.equal(SETTINGS_WRITE_COPY.overlay, '被启动命令的覆盖层固定')
})

test('F013-CODE-005 同一页连续改同一命名空间的两个字段（都带改之前读到的修订号）：页内串行，第二笔因自己的第一笔被判冲突时按新修订号重试一次，两笔都保存', async () => {
  let revision = 1
  const committed: string[] = []
  let mirror = 1
  const settings: SettingsMutateLike = {
    async mutate(_ns, ops, expected) {
      await new Promise(r => setTimeout(r, 5))
      if (expected !== undefined && expected !== revision) return fail('settings/conflict', 'conflict')
      revision++
      committed.push(ops[0]!.path.join('.'))
      return { ok: true, value: { revision } }
    },
  }
  const forms = {
    get: () => ({ getSnapshot: () => ({ status: 'ready' as const, value: {}, revision: mirror, writable: true }), subscribe: () => () => {} }),
    describe: () => ({ getSnapshot: () => ({}), subscribe: () => () => {}, ensure: async () => {}, load: async () => { mirror = revision }, acceptView: (v: never) => { mirror = (v as { revision: number }).revision } }),
    whileServed: () => () => {},
  }
  const deps = writeDepsOf(forms, settings)
  const [a, b] = await Promise.all([
    writeSettingsField(deps, { ns: 'orkest-notify', path: ['channels', 'desktop'], value: false, revision: 1 }),
    writeSettingsField(deps, { ns: 'orkest-notify', path: ['channels', 'inbox'], value: false, revision: 1 }),
  ])
  assert.deepEqual([a.kind, b.kind], ['saved', 'saved'])
  assert.deepEqual(committed, ['channels.desktop', 'channels.inbox'])
})

test('F013-CODE-005 别处改过（不是本页自己的写入）仍报冲突，不自动重试', async () => {
  let calls = 0
  const settings: SettingsMutateLike = { async mutate() { calls++; return fail('settings/conflict', 'conflict') } }
  const forms = {
    get: () => ({ getSnapshot: () => ({ status: 'ready' as const, value: {}, revision: 5, writable: true }), subscribe: () => () => {} }),
    describe: () => ({ getSnapshot: () => ({}), subscribe: () => () => {}, ensure: async () => {}, load: async () => {} }),
    whileServed: () => () => {},
  }
  const out = await writeSettingsField(writeDepsOf(forms, settings), { ns: 'orkest-notify', path: ['x'], value: 1, revision: 4 })
  assert.equal(out.kind, 'conflict')
  assert.equal(calls, 1)
})
