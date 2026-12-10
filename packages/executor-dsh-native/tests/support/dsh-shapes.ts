/**
 * dsh 0.2.1 ACP 报文形状（取自 `spikes/dsh-native-member-probe/evidence/run1-summary.json` 与 `round2-*`，脚本化 provider、无 key）。
 */

/** 真实的 `initialize` 回执（`agentInfo.version` 是 ACP 应用自己的版本，不是 dsh 版本）。 */
export const DSH_INIT_RESULT = {
  protocolVersion: 1,
  agentInfo: { name: 'deepseek-harness-acp', version: '0.0.1' },
  agentCapabilities: { mcpCapabilities: { http: true }, promptCapabilities: { image: false, audio: false, embeddedContext: false }, sessionCapabilities: { close: {}, list: {}, resume: {} } },
  authMethods: [],
}

export const DSH_SESSION_ID = '5258d211-0878-430b-9521-f6e44e5e087d'

export interface ProviderShape {
  readonly provider: string
  readonly name: string
  readonly models: readonly { readonly id: string; readonly name: string }[]
}

export const FAKE_PROVIDERS: readonly ProviderShape[] = [
  { provider: 'fake-probe', name: 'Fake Probe', models: [{ id: 'fake-model', name: 'Fake Model' }] },
  { provider: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek-V41-Flash' }, { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' }] },
]

const value = (provider: string, model: string): string => JSON.stringify([provider, model])

/**
 * `session/new` / `set_config_option` 回执里的 `configOptions`（run1 形状：model 按 provider 分组，reasoning_effort 随当前模型）。
 * @param input - provider 列表、当前模型与当前模型的深度可选值（含 `""` 即 provider 缺省）。
 */
export function dshConfigOptions(input: { readonly providers?: readonly ProviderShape[]; readonly current?: readonly [string, string]; readonly efforts?: readonly string[]; readonly effort?: string } = {}): unknown[] {
  const providers = input.providers ?? FAKE_PROVIDERS
  const [p, m] = input.current ?? ['fake-probe', 'fake-model']
  const efforts = input.efforts ?? ['', 'low', 'high']
  return [
    {
      id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: value(p, m),
      options: providers.map(g => ({ group: g.provider, name: g.name, options: g.models.map(x => ({ value: value(g.provider, x.id), name: x.name })) })),
    },
    {
      id: 'reasoning_effort', name: 'Reasoning effort', category: 'thought_level', type: 'select', currentValue: input.effort ?? '',
      options: efforts.map(e => ({ value: e, name: e === '' ? 'Provider default' : e })),
    },
  ]
}

/** dsh ACP 的权限请求选项（`packages/acp/acp/src/index.ts:164-165`：只有允许一次 / 拒绝，没有持久授权）。 */
export const DSH_PERMISSION_OPTIONS = [
  { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
]
