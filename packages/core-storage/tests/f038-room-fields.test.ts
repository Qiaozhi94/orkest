/**
 * F038 T002（`DR-002` / `DR-004`、`NFR-002`；design §3；静默失效 #2 / #11）——
 * Room 新增两个 **optional** 字段：`pinned`（会话置顶，DR-002）与 `approval_tier`（只用于独立会话，DR-004）。
 *
 * 锁三件事：旧 Room 记录（无这两字段）原样读回、不进备份跳过、不回填；两字段可写、重启后原样读回；
 * `approval_tier` 只收词表内值、`pinned` 只收布尔（非法值当场拒，不静默剥离）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Room } from '@qiaozhi/orkest-core-domain'

import { createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-10-12T10:00:00.000Z'
const LEGACY_ROOM = { room_id: 'rom_legacy', task_id: 'tsk_1', title: '主会话', state: 'active', created_at: AT } as const satisfies Room

test('Room 的 F038 可选字段：旧记录通过；带 pinned / approval_tier 的记录通过且字段被识别（不被静默剥离）', () => {
  assert.ok(recordSchemas.rooms.safeParse(LEGACY_ROOM).success, '旧 Room（无 pinned / approval_tier）必须通过')
  const pinned = recordSchemas.rooms.safeParse({ ...LEGACY_ROOM, pinned: true })
  assert.ok(pinned.success, '带 pinned 的 Room 必须通过')
  assert.equal(pinned.success && pinned.data.pinned, true, 'pinned 必须被识别为字段')
  const tier = recordSchemas.rooms.safeParse({ ...LEGACY_ROOM, approval_tier: 'strict', pinned: false })
  assert.ok(tier.success, '带 approval_tier 的 Room 必须通过')
  assert.equal(tier.success && tier.data.approval_tier, 'strict', 'approval_tier 必须被识别为字段')
})

test('approval_tier 只收词表内值；pinned 只收布尔', () => {
  assert.equal(recordSchemas.rooms.safeParse({ ...LEGACY_ROOM, approval_tier: 'loose' }).success, false, 'approval_tier 词表外的值必须被拒')
  assert.equal(recordSchemas.rooms.safeParse({ ...LEGACY_ROOM, pinned: 'yes' }).success, false, 'pinned 非布尔必须被拒')
})

test('两字段可写、重启后原样读回；旧记录不回填', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    await s1.put('rooms', LEGACY_ROOM)
    await s1.put('rooms', { ...LEGACY_ROOM, room_id: 'rom_pin', pinned: true })
    await s1.put('rooms', { ...LEGACY_ROOM, room_id: 'rom_tier', pinned: false, approval_tier: 'auto' })
    await s1.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    await s2.open()
    const legacy = s2.get('rooms', 'rom_legacy')
    assert.equal(legacy?.pinned, undefined, '旧记录不回填 pinned')
    assert.equal(legacy?.approval_tier, undefined, '旧记录不回填 approval_tier')
    assert.equal(s2.get('rooms', 'rom_pin')?.pinned, true)
    assert.equal(s2.get('rooms', 'rom_tier')?.approval_tier, 'auto')
    await s2.close()
    await b.dispose()
  } finally { await tmp.cleanup() }
})
