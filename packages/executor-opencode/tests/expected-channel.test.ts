/**
 * F040 T031 / FR-011 / AC-015 —— 新建会话的宿主工具通道核对（B）：交付把渲染提示时选定的通道作为 `expectedHostToolChannel` 带到
 * 适配器；拉起计划与之不一致（猜错 / 版本刚变）→ `incompatible_version`、作废检测缓存（后台重测）、不拉起，提示不会带着错的通道发出。
 * 一致或不带期望值（未登记宿主工具 / 旧调用方）→ 照常拉起。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { HostToolSpec } from '@qiaozhi/orkest-contracts'

import { waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { createOpencodeAdapter } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'
import { v2Adapter } from './support/v2-fixture.ts'

const HANDOFF: HostToolSpec = { name: 'handoff', description: 'x', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
const OPEN = { executionId: 'e', workspace: '/w', prompt: 'hi', hostTools: [HANDOFF], onHostToolCall: async () => ({ ok: true as const, text: '' }) }

test('F040 T031：2.x 计划、期望工具通道（提示叫它调用工具）→ incompatible_version、写明原因、不拉起、作废检测缓存', async () => {
  const { runner, handle } = v2Adapter()
  await handle.adapter.probe()
  const detects = runner.detectSpecs.length
  await assert.rejects(handle.adapter.open({ ...OPEN, expectedHostToolChannel: 'tool' }), (error: { code?: string; message?: string }) => {
    assert.equal(error.code, 'incompatible_version')
    assert.match(error.message ?? '', /宿主工具通道已变化.*已重新识别，请重新派工/u)
    return true
  })
  assert.equal(runner.spawns.length, 0, '不拉起')
  await waitFor(() => runner.detectSpecs.length > detects)
})

test('F040 T031：1.x 计划、期望文本通道 → 同样拒绝；一致（2.x + text_block、1.x + tool）或不带期望值 → 照常拉起', async () => {
  const v1 = new FakeRunner()
  const a1 = createOpencodeAdapter({ runner: v1 }).adapter
  await assert.rejects(a1.open({ executionId: 'e', workspace: '/w', prompt: 'hi', expectedHostToolChannel: 'text_block' }), { code: 'incompatible_version' })
  assert.equal(v1.spawns.length, 0)
  await (await a1.open({ executionId: 'e', workspace: '/w', prompt: 'hi', expectedHostToolChannel: 'tool' })).dispose()
  await (await a1.open({ executionId: 'e', workspace: '/w', prompt: 'hi' })).dispose()
  const { runner, handle } = v2Adapter()
  const ok = await handle.adapter.open({ ...OPEN, expectedHostToolChannel: 'text_block' })
  assert.equal(runner.spawns.length, 1)
  await ok.dispose()
})
