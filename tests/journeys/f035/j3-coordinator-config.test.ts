/**
 * T103 / US-003 / AC-004；承接 T013。
 * 推荐经 Core 公开服务；配置使用上游 Loader / ConfigEditor 写真实 profile patch，不 mock
 * settings 或 Core 读取函数。合法值热生效、重启保持、空值回原生；非法值拒写且文件 / 即时值不变。
 * 0.1.6 基线验组合配置与原生推荐；todo 先验公开 Config 的写入校验，再走 0.2.1 完整配置旅程。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { Config } from '@qiaozhi/orkest-core-service'
import type { ConfigEditor } from './config-profile.ts'
import { prepareConfigProfile, skipWithoutDshOnCi } from './config-profile.ts'
import { accepted, CLAUDE, CODEX, createHarness } from './harness.ts'
import type { Harness } from './harness.ts'

async function ask(h: Harness, roomId: string, key: string) {
  const call = accepted(await h.services.coordinator.askCoordinator({ roomId, reason: 'user_asked', idempotencyKey: key }))
  assert.equal(call.outcome, 'no_next_step', '实际载体执行了推荐工具并正常结算')
  return call.carrier_combo_ref
}

test('J3 基线：原生缺省推荐可用，组合配置指定的载体实际执行推荐', async () => {
  const native = await createHarness()
  try {
    const profile = await prepareConfigProfile(native.home)
    assert.equal(await readFile(profile.patchPath, 'utf8'), '[]\n', 'profile 夹具可在隔离 DSH_HOME 创建')
    const { room } = await native.room('原生载体')
    assert.match(await ask(native, room.room_id, 'native'), /^dsh-native\//u)
    assert.equal(native.nativeCalls.length, 1)
  } finally { await native.close() }
  const configured = await createHarness({ coordinator: { defaultCarrier: CODEX } })
  try {
    const { room } = await configured.room('组合载体')
    assert.equal(await ask(configured, room.room_id, 'codex'), CODEX)
    assert.deepEqual(configured.sealedCalls, ['codex'])
    assert.equal(configured.nativeCalls.length, 0)
  } finally { await configured.close() }
})

test('J3 profile 配置：合法值热改 / 重启 / 清空，非法组合拒写且文件与即时值不变', { skip: skipWithoutDshOnCi() }, async () => {
  // 与 ConfigEditor.edit 使用同一公开 Config 校验入口；旧版仍接受非法值，是 T013 的真实红灯。
  assert.throws(() => Config({ coordinator: { defaultCarrier: '非法组合' } } as never), '非法组合标识必须在配置写入前被拒')
  const h = await createHarness({}, undefined, true)
  try {
    const { room } = await h.room('热配置')
    const roomId = room.room_id
    const edit = async (value: string) => {
      const editor = h.ctx.get('configEditor') as ConfigEditor
      const entry = editor.entries().find(e => e.options.id === 'orkest-core-service')
      assert.ok(entry)
      await editor.edit(entry, current => ({ ...current, coordinator: { defaultCarrier: value } }))
    }
    assert.match(await ask(h, roomId, 'initial'), /^dsh-native\//u)
    await edit(CODEX)
    assert.equal(await ask(h, roomId, 'hot-codex'), CODEX)
    await edit(CLAUDE)
    assert.equal(await ask(h, roomId, 'hot-claude'), CLAUDE, '下一次推荐读取新值，不重启宿主')
    assert.deepEqual(h.sealedCalls, ['codex', 'claude-code'], '实际执行载体随设置改变')
    await h.restart()
    assert.equal(await ask(h, roomId, 'restart'), CLAUDE, '真实 profile 重启后保持')
    const editor = h.ctx.get('configEditor') as ConfigEditor
    const before = await readFile(editor.documentPath)
    // F035-CODE-002：形如组合引用、但百分号转义解不开（非法 UTF-8）的值同样在写入前被拒。
    for (const bad of ['非法组合', 'codex//%FF/']) {
      await assert.rejects(edit(bad), bad)
      assert.deepEqual(await readFile(editor.documentPath), before, `${bad}：非法值未改写 profile 文件`)
      assert.equal(await ask(h, roomId, `after-rejected-${bad}`), CLAUDE, `${bad}：非法值未改变即时载体`)
    }
    await edit('')
    assert.match(await ask(h, roomId, 'empty'), /^dsh-native\//u, '留空恢复原生缺省')
    await h.restart()
    assert.match(await ask(h, roomId, 'empty-restart'), /^dsh-native\//u, '清空值重启后仍为原生缺省')
  } finally { await h.close() }
})
