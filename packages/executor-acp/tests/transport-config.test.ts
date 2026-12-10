/**
 * F041 T008 —— 协议层为「自有协议族、线上是 ACP」的 agent 留的两个参数（以参数注入差异、不复制协议层，design §1）：
 *
 * - `acpTransport`：描述符协议族不是 `acp` 时，档案声明它才被 `AcpAdapter` 接受（协议层只认这一位，不认 agent 名）；
 * - `toConfigValue`：按轮的模型 / 深度先经档案翻译成 agent 广告里的原值再下发；翻译不出 = 广告里没有 → 结构化 `unsupported`；
 * - 分组的 select（`{ group, options: [...] }`）展平后参与「不在清单里即拒绝」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { capabilityBits } from '@qiaozhi/orkest-contracts'

import { AcpAdapter, configOptionOf } from '../src/index.ts'
import type { AcpAgentProfile } from '../src/index.ts'
import { FakeAcpProcess, waitFor } from './support/fake-agent.ts'
import { openRunning } from './support/harness.ts'

const GROUPED = [
  { id: 'model', category: 'model', type: 'select', currentValue: '["a","m"]', options: [{ group: 'a', name: 'A', options: [{ value: '["a","m"]', name: 'M' }] }, { group: 'b', name: 'B', options: [{ value: '["b","m"]', name: 'M' }] }] },
  { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: '', options: [{ value: '', name: 'default' }, { value: 'high', name: 'High' }] },
]

function profileOf(family: 'acp' | 'dsh_native', transport: boolean): AcpAgentProfile {
  return {
    descriptor: { id: 'x', ownerPackage: 'x', protocolFamily: family, capabilities: capabilityBits() },
    ...(transport ? { acpTransport: true as const } : {}),
    displayName: 'X', requiresRecordedWorkspace: true, persistentApprovalUnavailable: 'x',
    probe: async () => { throw new Error('unused') }, runtimeInfo: async () => { throw new Error('unused') },
    prepareLaunch: async () => ({ argv: ['x'], env: {}, redact: [] }),
  }
}

test('acpTransport：协议族不是 acp 的档案不声明即被拒；声明即接受，描述符原样', () => {
  const spawn = () => new FakeAcpProcess()
  assert.throws(() => new AcpAdapter({ profile: profileOf('dsh_native', false), spawn }), /只接受 protocolFamily = acp（或声明 acpTransport）/u)
  assert.equal(new AcpAdapter({ profile: profileOf('dsh_native', true), spawn }).descriptor.protocolFamily, 'dsh_native')
  assert.equal(new AcpAdapter({ profile: profileOf('acp', false), spawn }).descriptor.protocolFamily, 'acp')
})

test('分组 select 展平：configOptionOf 读出全部叶子值', () => {
  assert.deepEqual(configOptionOf(GROUPED, 'model')?.values, ['["a","m"]', '["b","m"]'])
  assert.deepEqual(configOptionOf(GROUPED, 'thought_level')?.values, ['high'])
})

test('toConfigValue：按轮覆盖先翻译成广告原值再下发；翻译不出即 unsupported、不发；没给翻译时原值照旧校验（展平后不在清单即拒）', async () => {
  const translate = (category: 'model' | 'thought_level', value: string): string | undefined => (category === 'model' ? (value === 'b/m' ? '["b","m"]' : undefined) : value)
  const configure = (proc: FakeAcpProcess) => {
    proc.handlers.set('session/new', () => ({ sessionId: 's', configOptions: GROUPED }))
    proc.handlers.set('session/set_config_option', () => ({ configOptions: GROUPED }))
  }
  const h = await openRunning({ configure, toConfigValue: translate })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  await h.session.continue('next', { model: 'b/m', effort: 'high' })
  await waitFor(() => h.proc.requests('session/prompt').length === 2)
  assert.deepEqual(h.proc.requests('session/set_config_option').map(r => [r.params?.['configId'], r.params?.['value']]), [['model', '["b","m"]'], ['reasoning_effort', 'high']])
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => h.events.filter(e => e.kind === 'turn_completed').length === 2)
  await assert.rejects(h.session.continue('again', { model: 'c/m' }), (e: unknown) => (e as { code?: string }).code === 'unsupported')
  const raw = await openRunning({ configure })
  raw.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await raw.until(e => e.kind === 'turn_completed')
  await assert.rejects(raw.session.continue('x', { model: 'b/m' }), (e: unknown) => (e as { code?: string }).code === 'unsupported', '没有翻译：原值不在展平后的清单里即拒')
  assert.equal(raw.proc.requests('session/set_config_option').length, 0)
})
