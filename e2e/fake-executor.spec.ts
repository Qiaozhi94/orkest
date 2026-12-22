/**
 * CODE-004 — E2E 替身的保真：接管时 executor-shared 以空 prompt + resumeSessionId 调 `open`（续接 CLI 会话），
 * 真实 CLI 续接不会自己开轮；替身若在这里跑一轮，会在重启用例里伪造出完成事件。不需要 dsh，默认就跑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { adapterOf, FAKE_SPECS } from './support/fake-executor/index.ts'

async function firstEvent(events: AsyncIterable<unknown>, ms: number): Promise<unknown> {
  const it = events[Symbol.asyncIterator]()
  return Promise.race([it.next().then(r => r.value), new Promise(resolve => setTimeout(() => { resolve('none') }, ms))])
}

test('接管的 open（空 prompt + resumeSessionId）只建会话、不开轮；续接后 continue 才开轮', async () => {
  const adapter = adapterOf(FAKE_SPECS[0]!)
  const session = await adapter.open({ prompt: '', resumeSessionId: 'cli-1' })
  try {
    assert.equal(session.sessionRef.sessionId, 'cli-1')
    assert.equal(await firstEvent(session.events, 300), 'none', '接管不应产生任何事件')
    await session.continue('继续')
    assert.notEqual(await firstEvent(session.events, 1_000), 'none')
  } finally { await session.dispose() }
})

test('普通 open（有 prompt）照常开一轮', async () => {
  const session = await adapterOf(FAKE_SPECS[0]!).open({ prompt: '你好' })
  try { assert.notEqual(await firstEvent(session.events, 1_000), 'none') } finally { await session.dispose() }
})

test('运行事件发出后立即停止，替身也会发出 stopped', async () => {
  const session = await adapterOf(FAKE_SPECS[0]!).open({ prompt: '[hold] 等待停止' })
  try {
    // open 已发出 running，但其启动延时还未装好停止接收器。
    await session.stop()
    assert.partialDeepStrictEqual(await firstEvent(session.events, 1_000), {
      kind: 'status', state: 'running', sessionId: session.sessionRef.sessionId,
    })
    assert.partialDeepStrictEqual(await firstEvent(session.events, 1_000), { kind: 'text', delta: '处理中……' })
    assert.partialDeepStrictEqual(await firstEvent(session.events, 1_000), { kind: 'status', state: 'stopped' })
  } finally { await session.dispose() }
})
