/**
 * F040 T025 / FR-010 / AC-014 —— 2.x 一轮进行中不接受第二个 prompt（「Session already has an active ACP prompt」）：
 * 能力位 steer_followup 在 2.x 为 false 并写明原因（界面据此置灰「运行中追加」）；1.x 照旧为 true。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { resolveCapabilities } from '@qiaozhi/orkest-contracts'

import { OpencodeProfile } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'
import { v2Adapter } from './support/v2-fixture.ts'

test('F040 T025：2.x 探测 steer_followup = false 带原因，生效能力随之为 false', async () => {
  const { handle } = v2Adapter()
  const probe = await handle.adapter.probe()
  assert.equal(probe.capabilities.steer_followup, false)
  assert.match(probe.reasons['steer_followup'] ?? '', /OpenCode 2\.x 一轮进行中不接受第二个 prompt/u)
  assert.equal(resolveCapabilities(handle.adapter.descriptor, probe).bits.steer_followup, false)
})

test('F040 T025：1.x 不变——steer_followup 照声明为 true', async () => {
  const probe = await new OpencodeProfile({ runner: new FakeRunner() }).probe()
  assert.notEqual(probe.capabilities.steer_followup, false)
})
