/**
 * F014 T014（design §5「pid 与内存读数」标记注入通道）——成员标记进 zcode 成员进程 env；隔离项仍最后合并（#16）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { MESSAGE_ENABLED_ENV, SESSION_DB_PATH_ENV } from '../src/isolation.ts'
import { harness, openReady } from './support/harness.ts'

test('成员标记进进程 env；ZCODE_MESSAGE_ENABLED 仍为 0、私有库路径仍是 Orkest 的', async () => {
  const h = harness()
  const a = await openReady(h, { env: { ORKEST_MEMBER_MARK: 'm1', [MESSAGE_ENABLED_ENV]: '1' } })
  const env = h.runner.spawns.find(s => s.env?.[SESSION_DB_PATH_ENV] !== undefined)?.env ?? {}
  assert.equal(env['ORKEST_MEMBER_MARK'], 'm1')
  assert.equal(env[MESSAGE_ENABLED_ENV], '0', '隔离项最后合并')
  assert.ok(env[SESSION_DB_PATH_ENV]?.startsWith(h.root))
  await a.session.dispose()
})
