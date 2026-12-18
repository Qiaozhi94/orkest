/** F056 独立宿主的 CLI 探测样本。复用替身适配器，走正常注册、聚合和推送链路。 */
import type { AdapterProbe, AdapterRuntimeInfo, ExecutorDescriptor } from '@qiaozhi/orkest-contracts'
import type { adapterOf } from './index.ts'

type Report = Pick<AdapterRuntimeInfo, 'cliVersion' | 'auth' | 'subscriptionTier' | 'rateLimits' | 'rateLimitsUnavailable'>
type Sample = {
  id: string
  displayName: string
  protocolFamily?: ExecutorDescriptor['protocolFamily']
  catalog?: Record<string, number>
  report?: Report
  offline?: string
  pending?: boolean
}

const login = (state: 'signed_in' | 'signed_out' | 'unknown') => ({ mode: 'cli_login', state } as const)
const codex = { 'gpt-5.6': 5, 'gpt-5.6-codex': 4, 'gpt-5.6-mini': 4, 'gpt-5.5': 5, 'gpt-5.5-codex': 4, 'gpt-5.4': 3, 'gpt-5.4-mini': 3, 'o4-mini': 3, 'o3-pro': 3 }
const agy = { 'gemini-3-pro': 3, 'gemini-3-flash': 3 }
// 原稿报告剩余百分比，执行器契约接收已用百分比。
const quota = (label: string, remaining: number, reset: string) => ({ label, usedPercent: 100 - remaining, resetsAt: Date.parse(reset + '+08:00') })
const samples: Sample[] = [
  { id: 'codex', displayName: 'gpt-plus', protocolFamily: 'codex_app_server', catalog: codex,
    report: { cliVersion: '0.162.0', auth: login('signed_in'), subscriptionTier: 'ChatGPT Plus',
      rateLimits: [quota('5h', 72, '2026-12-15T17:20'), quota('7d', 39, '2026-12-20T09:00')] } },
  { id: 'codex-gpt-5x', displayName: 'gpt-5x', protocolFamily: 'codex_app_server', catalog: codex,
    report: { cliVersion: '0.162.0', auth: login('signed_out') } },
  { id: 'claude-code', displayName: 'Claude Code', protocolFamily: 'claude_stream_json',
    catalog: { 'claude-opus-4-6': 4, 'claude-sonnet-4-6': 4, 'claude-haiku-4-5': 3 },
    report: { cliVersion: '2.1.287', auth: login('signed_in'),
      rateLimits: [quota('5h', 0, '2026-12-15T16:40'), quota('7d', 56, '2026-12-18T10:00')] } },
  { id: 'agy-personal', displayName: 'personal', catalog: agy,
    report: { cliVersion: '1.5.14', auth: login('signed_in'), subscriptionTier: 'Google AI Pro', rateLimitsUnavailable: '执行器不提供额度' } },
  { id: 'agy-work', displayName: 'work', catalog: agy, report: { cliVersion: '1.5.14', auth: login('unknown') } },
  { id: 'pi', displayName: 'Pi Agent', catalog: { 'Qwen3-Coder-30B': 2, 'deepseek-chat': 2 },
    report: { cliVersion: '0.8.3', auth: { mode: 'api_key', state: 'signed_in' } } },
  // 第五个在线家族来自宿主内置 dsh-native。
  { id: 'opencode', displayName: 'OpenCode', offline: 'missing_binary: opencode' },
  { id: 'zcode', displayName: 'zcode', offline: '需要重新登录' },
  { id: 'cursor-cli', displayName: 'Cursor CLI', pending: true },
]

export function runtimeSamples(create: typeof adapterOf) {
  return samples.map(({ id, displayName, protocolFamily = 'acp', catalog = {}, report, offline, pending }) => {
    // 每个模型另有一项 CLI 默认档。
    const modelEfforts = Object.fromEntries(Object.entries(catalog).map(([model, count]) =>
      [model, { efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'].slice(6 - count) }]))
    const base = create({ id, models: Object.keys(catalog), modelEfforts, caps: { rate_limits: report?.rateLimits !== undefined }, reasons: {} })
    return {
      ...base,
      descriptor: { ...base.descriptor, displayName, protocolFamily },
      async probe(): Promise<AdapterProbe> {
        if (pending) throw new Error('等待核验 CLI')
        const result = await base.probe()
        return offline ? { ...result, state: 'offline', offlineReason: offline } : result
      },
      async runtimeInfo(probe: AdapterProbe) { return { ...await base.runtimeInfo(probe), ...report } },
    }
  })
}
