/**
 * F040 深度目录测试夹具：假 ACP 进程按模型回 `thought_level` 可选值（形状同 2.0.32 实录：各档后跟 `default` 哨兵）。
 */
import { INIT_RESULT, SESSION_ID, configOptions } from '../../../executor-acp/tests/support/fake-agent.ts'
import type { FakeAcpProcess } from '../../../executor-acp/tests/support/fake-agent.ts'

/** 模型 → OpenCode 报出的原值（含 `default`）；空数组 = 该模型没有深度。 */
export const EFFORTS: Readonly<Record<string, readonly string[]>> = {
  'opencode-go/deepseek-v4.1-flash': ['none', 'minimal', 'low', 'medium', 'high', 'max', 'default'],
  'opencode-go/glm-5.3': [],
}

/** 某模型为当前值时的 configOptions（含 thought_level，除非该模型没有深度）。 */
export function optionsFor(model: string, mode = 'build'): unknown[] {
  const base = (configOptions(mode, model) as { category?: string }[]).filter(o => o.category !== 'thought_level')
  const efforts = EFFORTS[model] ?? []
  return efforts.length === 0 ? base : [...base, { id: 'effort', name: 'Thought level', category: 'thought_level', type: 'select', currentValue: 'default', options: efforts.map(value => ({ value, name: value })) }]
}

/**
 * 把假进程装成深度探测的对端。
 * @param major - 握手报出的主版本（2 时声明 `sessionCapabilities.delete`）。
 */
export function effortAgent(proc: FakeAcpProcess, major: 1 | 2, options: { readonly delay?: (model: string) => Promise<void> } = {}): void {
  const caps = { ...INIT_RESULT.agentCapabilities, sessionCapabilities: { ...INIT_RESULT.agentCapabilities.sessionCapabilities, ...(major === 2 ? { delete: {} } : {}) } }
  proc.handlers.set('initialize', () => ({ ...INIT_RESULT, agentCapabilities: caps, agentInfo: { name: 'OpenCode', version: major === 2 ? '2.0.32' : '1.18.35' } }))
  proc.handlers.set('session/new', () => ({ sessionId: SESSION_ID, configOptions: optionsFor('opencode-go/deepseek-v4.1-flash') }))
  proc.handlers.set('session/set_config_option', async message => {
    const value = (message.params as { value: string }).value
    await options.delay?.(value)
    return { configOptions: optionsFor(value) }
  })
  proc.handlers.set('session/delete', () => ({}))
}
