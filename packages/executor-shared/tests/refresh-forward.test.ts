/**
 * F040 T010 / IR-001 —— 执行器服务把「重新读取深度」转给对应适配器；未注册 / 不维护深度目录 / 抛错 → failed 带原因、不抛。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'

import { ExecutorServiceFacade } from '../src/facades.ts'
import { fakeAdapter, makeRegistry } from './support/registry-harness.ts'

function facadeOf(adapter: ReturnType<typeof fakeAdapter>): ExecutorServiceFacade {
  return new ExecutorServiceFacade(new Context(), makeRegistry(adapter).registry)
}

test('F040 T010：转给适配器（带模型）并原样返回结论', async () => {
  const seen: (string | undefined)[] = []
  const adapter = Object.assign(fakeAdapter(), { refreshModelEfforts: async (model?: string) => { seen.push(model); return { status: 'done' as const, read: 3, failed: 0 } } })
  assert.deepEqual(await facadeOf(adapter).refreshModelEfforts('codex', 'm'), { status: 'done', read: 3, failed: 0 })
  assert.deepEqual(seen, ['m'])
})

test('F040 T010：未注册 / 不维护深度目录 / 适配器抛错 → failed 带原因', async () => {
  const plain = facadeOf(fakeAdapter())
  assert.match((await plain.refreshModelEfforts('nope')).reason ?? '', /未注册的执行器：nope/u)
  assert.match((await plain.refreshModelEfforts('codex')).reason ?? '', /不维护深度目录/u)
  const throwing = facadeOf(Object.assign(fakeAdapter(), { refreshModelEfforts: async () => { throw new Error('探测进程起不来') } }))
  assert.deepEqual(await throwing.refreshModelEfforts('codex'), { status: 'failed', read: 0, failed: 0, reason: '探测进程起不来' })
})
