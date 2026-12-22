import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from '@deepseek-ai/cordis'

import { ExecutorServiceFacade } from '../src/facades.ts'
import { fakeAdapter, makeRegistry } from './support/registry-harness.ts'

test('F055-CODE-019：回执能力取决于目标适配器是否实现设备登录', () => {
  const plain = new ExecutorServiceFacade(new Context(), makeRegistry(fakeAdapter()).registry)
  assert.equal(typeof plain.codexLogin, 'function')
  assert.equal(plain.supportsManagedAuthReceipt('codex'), false)
  const managed = Object.assign(fakeAdapter(), { codexLogin: async () => ({ kind: 'complete' as const }) })
  const service = new ExecutorServiceFacade(new Context(), makeRegistry(managed).registry)
  assert.equal(service.supportsManagedAuthReceipt('codex'), true)
  assert.equal(service.supportsManagedAuthReceipt('missing'), false)
})
