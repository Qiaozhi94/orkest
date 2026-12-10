/**
 * F040 T021 / FR-008 / AC-010 —— 2.x 续接由 1.x 创建（或 F040 之前没记版本）的成员会话失败 → 结构化拒绝、写明原因、
 * 不发 `session/new`（不在这里换新会话，静默失效 #19）；记录写着 2.x 的会话续接失败按原因照报，不冒称 1.x。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { createOpencodeAdapter } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'
import { v2Adapter } from './support/v2-fixture.ts'

const RESUME = { executionId: 'takeover-s1', workspace: '/w', prompt: '', resumeSessionId: 'ses_legacy' }

/** 续接请求一律失败（会话不在 2.x 库里）。 */
function failingResume(runner: { onSpawn: (proc: never) => void }): void {
  runner.onSpawn = ((proc: { handlers: Map<string, () => unknown> }) => {
    proc.handlers.set('session/resume', () => ({ __error: { code: -32602, message: 'Session not found: ses_legacy' } }))
    proc.handlers.set('session/load', () => ({ __error: { code: -32602, message: 'Session not found: ses_legacy' } }))
  }) as never
}

for (const [label, recorded] of [['旧记录（没有 launch_major）', undefined], ['记录为 1.x', 1]] as const) {
  test(`F040 T021：2.x 续接${label}的会话失败 → incompatible_version「会话由 OpenCode 1.x 创建，2.x 无法续接」，不建新会话`, async () => {
    const { runner, handle } = v2Adapter()
    failingResume(runner)
    const events = drain((await handle.adapter.open({ ...RESUME, ...(recorded === undefined ? {} : { recordedLaunchMajor: recorded }) })).events)
    await waitFor(() => events.some(e => e.kind === 'error'))
    const error = events.find(e => e.kind === 'error') as { code: string; message: string }
    assert.equal(error.code, 'incompatible_version')
    assert.match(error.message, /会话由 OpenCode 1\.x 创建，2\.x 无法续接（.*Session not found/u)
    assert.equal(runner.spawns[0]!.proc.requests('session/new').length, 0, '不换新会话')
  })
}

test('F040 T021：记录为 2.x 的会话续接失败 → 照报原因（protocol），不冒称 1.x', async () => {
  const { runner, handle } = v2Adapter()
  failingResume(runner)
  const events = drain((await handle.adapter.open({ ...RESUME, recordedLaunchMajor: 2 })).events)
  await waitFor(() => events.some(e => e.kind === 'error'))
  const error = events.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.doesNotMatch(error.message, /1\.x 创建/u)
})

test('F040 T021：适配器会话报出拉起主版本（1.x = 1、2.x = 2），共享层据此写 launch_major', async () => {
  const v1 = await createOpencodeAdapter({ runner: new FakeRunner() }).adapter.open({ executionId: 'e', workspace: '/w', prompt: '' })
  assert.equal(v1.launchMajor, 1)
  const v2 = await v2Adapter().handle.adapter.open({ executionId: 'e', workspace: '/w', prompt: '' })
  assert.equal(v2.launchMajor, 2)
  await Promise.all([v1.dispose(), v2.dispose()])
})
