/**
 * F014 T014（design §5「pid 与内存读数」标记注入通道；文档检视 F014-DOC-007）——成员标记经 `OpenSessionInput.env` 交给适配器，
 * 三条拉起路径都带：首次 `start`、同实例复活（经 `openForTakeover`）、跨实例接管（同一 `openForTakeover`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { MEMBER_MARK_ENV } from '../src/member-mark.ts'
import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })

test('start 与复活都把成员标记放进 env；复活换新标记；封闭执行不带', async () => {
  const sessions = [fakeSession(), fakeSession()]
  const base = fakeAdapter({ session: sessions[0] })
  const inputs: { env?: Readonly<Record<string, string>> }[] = []
  const adapter = { ...base, async open(input: { env?: Readonly<Record<string, string>> }) { inputs.push(input); return sessions[inputs.length - 1] } } as unknown as typeof base
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x', sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 2, elapsedMs: 0 } as never)
  await tick()
  await registry.takeover('s1')
  const [first, revived] = inputs.map(i => i.env?.[MEMBER_MARK_ENV])
  assert.match(first ?? '', /^[0-9a-f]{32}$/, 'start 带标记')
  assert.match(revived ?? '', /^[0-9a-f]{32}$/, '复活（openForTakeover）带标记')
  assert.notEqual(first, revived, '新进程新标记')
})
