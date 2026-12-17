/**
 * F047 验收轨（T901–T906）的离线替身：agy ACP 报文 + runner 替身。验收轨按 spec / design §2 §4 §7 与探针证据写，不读产品实现。
 *
 * 报文形状的来源：
 * - `initialize` 回执：`docs/research/data/R-010-agy-acp-evidence.json` 的 `initialize`（Antigravity ACP Server 1.5.14，原样）；
 * - `session/new`：同文件 `session_new`（23 个带深度后缀的模型 id、`modes`、`configOptionIds = [model, thought_level, mode]`、
 *   `_meta.antigravity.tier = Google AI Pro`）；未登录 = `-32000 Authentication required`（同文件 `gdir`）；
 * - `session/resume` 回执只有 `sessionId` / `_meta`、没有 `configOptions`；`session/load` 带 `configOptions`
 *   （`spikes/agy-acp-probe/evidence/F047-T001-evidence.json` 的 `dq003_resume_vs_load`）；
 * - `session/request_permission` 的两个选项 `allow`（allow_once）/ `deny`（reject_once）与工具调用帧：R-010 `perm.request`；
 *   编辑类首帧 `kind: edit` + `locations: [{ path: <绝对路径> }]`：T020 `tool_call_shape`；子代理 / 定时任务的标题 `Run <工具名>`、
 *   `kind: other`：T014 `round1_no_rules`。
 *
 * `configOptions` 形状按 lab 真实回执（`spikes/agy-acp-probe/evidence/F047-QA006-config-options.json`，代码检视 F047-QA-006 补录；
 * 此前为按 FR-004 推定）：`model` 项的值不带深度后缀（`gpt-oss-120b-medium` 的 `-medium` 是模型名一部分），`thought_level` 的可选值
 * 随当前模型而变、默认不一定是第一个；两个 orchestrator 与 `gpt-oss-120b-medium` 没有 `thought_level` 项。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CliDetection, CliSpec, LocalRunner, ManagedProcess, RunResult, RunSpec, SpawnSpec } from '@qiaozhi/orkest-runner-local'

import { FakeAcpProcess } from '../../../executor-acp/tests/support/fake-agent.ts'
import type { Written } from '../../../executor-acp/tests/support/fake-agent.ts'

export { FakeAcpProcess, HANG, collectUntil, drain, tick, waitFor } from '../../../executor-acp/tests/support/fake-agent.ts'

export const AGY_PATH = '/home/u/.local/bin/agy'
export const AGY_VERSION = '1.5.14'
export const AGY_SESSION_ID = 'f2ab5cc8-3b02-4b4a-83e7-67ecf3ce6be4'

/** R-010 证据的 `initialize` 回执（原样）。 */
export function agyInit(): Record<string, unknown> {
  const caps = { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {} }
  return {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true, load_session: true,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      sessionCapabilities: { ...caps }, session_capabilities: { ...caps },
      auth: { logout: {} },
      _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
    },
    agentInfo: { name: 'Antigravity ACP Server', version: AGY_VERSION },
    authMethods: [
      { id: 'oauth-personal', name: 'Log in with Google', description: 'Log in with your Google account' },
      { id: 'oauth-business', name: 'Log in with Gemini Enterprise', description: 'Log in with your Gemini Enterprise account' },
      { id: 'gemini-api-key', name: 'Gemini API key', description: 'Use an API key with Gemini Developer API' },
      { id: 'agent-platform', name: 'Gemini Enterprise Agent Platform', description: 'Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials' },
    ],
  }
}

/** 模型目录（见文件头「补充假设」）：值、显示名、该模型可选的深度（证据里的后缀，按证据出现顺序）。 */
export const AGY_MODELS: readonly { readonly value: string; readonly name: string; readonly efforts: readonly string[]; readonly defaultEffort?: string }[] = [
  { value: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' },
  { value: 'gemini-4-argon', name: 'Gemini 4 Argon', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
  { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' },
  { value: 'gemini-pro-orchestrator-neon', name: 'Gemini Pro Orchestrator Neon', efforts: [] },
  { value: 'gemini-pro-orchestrator-g1-pro', name: 'Gemini Pro Orchestrator G1 Pro', efforts: [] },
  { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { value: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)', efforts: [] },
]

export const AGY_MODES = ['default', 'accept-edits', 'auto', 'plan'] as const

export interface AgyConfigState { model: string; effort?: string; mode: string }

/** 某一状态下的 `configOptions`（选项随模型而变；没有深度的模型不出 `thought_level` 项）。 */
export function agyConfigOptions(state: AgyConfigState, shape: AgyShape = {}): unknown[] {
  const model = AGY_MODELS.find(m => m.value === state.model)
  const efforts = model?.efforts ?? []
  const out: unknown[] = [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: state.model, options: AGY_MODELS.map(m => ({ value: m.value, name: m.name })) }]
  if (efforts.length > 0 && shape.noThoughtLevel !== true) {
    out.push({ id: 'thought_level', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: state.effort !== undefined && efforts.includes(state.effort) ? state.effort : (model?.defaultEffort ?? efforts[0]), options: efforts.map(value => ({ value, name: value })) })
  }
  if (shape.noMode !== true) {
    const modes = shape.modesWithoutDefault === true ? AGY_MODES.filter(m => m !== 'default') : AGY_MODES
    out.push({ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: modes.includes(state.mode as never) ? state.mode : modes[0], options: modes.map(value => ({ value, name: value })) })
  }
  return out
}

/** 能力形状的变体（AC-008：缺项即 `incompatible_version`）。 */
export interface AgyShape {
  readonly noLoadSession?: boolean
  readonly noResume?: boolean
  readonly noThoughtLevel?: boolean
  readonly noMode?: boolean
  readonly modesWithoutDefault?: boolean
  /** `agentInfo.name` 改写（服务名不符）。 */
  readonly serviceName?: string
}

/** 登录态：在线（有订阅等级）/ 未登录（-32000）/ 已登录未引导（成功但无 `_meta.antigravity.tier`，只有免费层模型）。 */
export type AgyAuth = 'online' | 'not_signed_in' | 'needs_onboarding'

export const TIER_META = { antigravity: { tier: { name: 'Google AI Pro', id: 'g1-pro-tier', upgradeUri: 'https://antigravity.google/g1-upgrade' } } }

/** 每个会话在私有目录里留下的痕迹（探测会话用后要删，FR-003）。验收轨假设的位置见 probe.test.ts 文件头。 */
export function sessionTraces(geminiDir: string, sessionId: string): { readonly db: string; readonly brain: string } {
  return { db: join(geminiDir, 'antigravity-cli', 'conversations', `${sessionId}.db`), brain: join(geminiDir, 'antigravity-cli', 'brain', sessionId) }
}

/**
 * 按 agy 的报文形状配置一个假 ACP 进程。`geminiDir` 给了（取 argv 里 `--gemini-dir` 的值）时，`session/new` 像真实 agy 一样在其下
 * 写会话库与 brain 目录（探测清理用例据此断言）。
 */
export function configureAgy(proc: FakeAcpProcess, options: { readonly auth?: AgyAuth; readonly shape?: AgyShape; readonly geminiDir?: string; readonly sessionIds?: string[] } = {}): { readonly state: AgyConfigState } {
  const auth = options.auth ?? 'online'
  const shape = options.shape ?? {}
  const state: AgyConfigState = { model: 'gemini-4-neon', effort: 'high', mode: 'default' }
  let counter = 0
  proc.handlers.set('initialize', () => {
    const init = agyInit() as { agentCapabilities: Record<string, unknown>; agentInfo: Record<string, unknown> }
    if (shape.noLoadSession === true) {
      delete init.agentCapabilities['loadSession']
      delete init.agentCapabilities['load_session']
      for (const k of ['sessionCapabilities', 'session_capabilities']) delete (init.agentCapabilities[k] as Record<string, unknown>)['load']
    }
    if (shape.noResume === true) for (const k of ['sessionCapabilities', 'session_capabilities']) delete (init.agentCapabilities[k] as Record<string, unknown>)['resume']
    if (shape.serviceName !== undefined) init.agentInfo['name'] = shape.serviceName
    return init
  })
  proc.handlers.set('session/new', () => {
    if (auth === 'not_signed_in') return { __error: { code: -32000, message: 'Authentication required' } }
    const sessionId = counter === 0 ? AGY_SESSION_ID : `${AGY_SESSION_ID.slice(0, -2)}${String(counter).padStart(2, '0')}`
    counter += 1
    options.sessionIds?.push(sessionId)
    if (options.geminiDir !== undefined) {
      const t = sessionTraces(options.geminiDir, sessionId)
      mkdirSync(join(t.db, '..'), { recursive: true })
      writeFileSync(t.db, 'sqlite')
      mkdirSync(t.brain, { recursive: true })
      writeFileSync(join(t.brain, 'task.md'), '# brain')
    }
    const free = auth === 'needs_onboarding'
    const models = free ? ['gemini-3.8-flash-low', 'gemini-3.8-flash-medium'] : AGY_MODELS.flatMap(m => (m.efforts.length === 0 ? [m.value] : m.efforts.map(e => `${m.value}-${e}`)))
    return {
      sessionId,
      models: { currentModelId: models[0], availableModels: models.map(modelId => ({ modelId, name: modelId })) },
      modes: { currentModeId: 'default', availableModes: AGY_MODES.map(id => ({ id, name: id })) },
      configOptions: agyConfigOptions(state, shape),
      ...(free ? {} : { _meta: TIER_META }),
    }
  })
  proc.handlers.set('session/resume', () => ({ sessionId: AGY_SESSION_ID, _meta: TIER_META }))
  proc.handlers.set('session/load', () => ({ sessionId: AGY_SESSION_ID, configOptions: agyConfigOptions(state, shape), _meta: TIER_META }))
  proc.handlers.set('session/close', () => ({}))
  proc.handlers.set('session/set_config_option', (message: Written) => {
    const p = message.params as { configId: string; value: string }
    const model = AGY_MODELS.find(m => m.value === state.model)
    if (p.configId === 'model') {
      if (!AGY_MODELS.some(m => m.value === p.value)) return { __error: { code: -32602, message: `unknown model ${p.value}` } }
      state.model = p.value
    } else if (p.configId === 'thought_level') {
      if (!(model?.efforts ?? []).includes(p.value)) return { __error: { code: -32602, message: `unknown thought_level ${p.value}` } }
      state.effort = p.value
    } else if (p.configId === 'mode') {
      if (!AGY_MODES.includes(p.value as never)) return { __error: { code: -32602, message: `unknown mode ${p.value}` } }
      state.mode = p.value
    } else return { __error: { code: -32602, message: `unknown config ${p.configId}` } }
    return { configOptions: agyConfigOptions(state, shape) }
  })
  return { state }
}

/** agy 的审批选项（R-010 `perm.request.options`，原样）。 */
export const AGY_PERMISSION_OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
]

/** R-010 的删除命令首帧（`kind: execute`）。 */
export const RM_CALL = { sessionUpdate: 'tool_call', toolCallId: 'call_6979915506838291579', title: 'rm -f important.txt', kind: 'execute', status: 'pending', rawInput: { CommandLine: 'rm -f important.txt', WaitMsBeforeAsync: 5000, toolSummary: 'Delete important.txt' } }

export interface RunCall { readonly argv: readonly string[]; readonly cwd: string; readonly env?: Readonly<Record<string, string>> }

export const AGY_USAGE_JSON = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.84, reset_time: '2026-12-22T04:36:58Z' },
            { id: 'gemini-5h', window: '5h', remaining_fraction: 0.86, reset_time: '2026-12-16T18:08:47Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.97, reset_time: '2026-12-22T15:39:04Z' },
            { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
          ],
        },
      ],
    },
  },
})

/** runner 替身：`detect` 回给定结论，`spawn` 交出按 agy 形状配置的假 ACP 进程，记下每次调用。 */
export class FakeAgyRunner implements LocalRunner {
  readonly runtimeId = 'local'
  detection: CliDetection = { executorId: 'agy', state: 'online', path: AGY_PATH, version: AGY_VERSION, observedAt: 1 }
  auth: AgyAuth = 'online'
  shape: AgyShape = {}
  /** `agy usage --json` 的默认输出（BUG-20261217002）；设为 `undefined` 模拟空输出。 */
  usageJson: string | undefined = AGY_USAGE_JSON
  readonly sessionIds: string[] = []
  readonly runs: RunCall[] = []
  readonly spawns: (SpawnSpec & { proc: FakeAcpProcess })[] = []
  readonly detectSpecs: CliSpec[] = []
  /** 每个新进程的额外配置（在 agy 形状之后）。 */
  onSpawn: (proc: FakeAcpProcess, spec: SpawnSpec) => void = () => undefined

  async detect(spec: CliSpec): Promise<CliDetection> {
    this.detectSpecs.push(spec)
    return this.detection
  }

  async run(spec: RunSpec): Promise<RunResult> {
    this.runs.push({ argv: spec.argv, cwd: spec.cwd, ...(spec.env === undefined ? {} : { env: spec.env }) })
    if (spec.argv.includes('--version')) return { code: 0, lines: [this.detection.version ?? ''], stderr: '', timedOut: false, truncated: false }
    if (spec.argv.includes('usage') && this.usageJson !== undefined) return { code: 0, lines: [this.usageJson], stderr: '', timedOut: false, truncated: false }
    return { code: 0, lines: [], stderr: '', timedOut: false, truncated: false }
  }

  spawn(spec: SpawnSpec): ManagedProcess {
    const proc = new FakeAcpProcess()
    const at = spec.argv.indexOf('--gemini-dir')
    configureAgy(proc, { auth: this.auth, shape: this.shape, sessionIds: this.sessionIds, ...(at >= 0 && spec.argv[at + 1] !== undefined ? { geminiDir: spec.argv[at + 1] } : {}) })
    this.onSpawn(proc, spec)
    this.spawns.push({ ...spec, proc })
    return proc as unknown as ManagedProcess
  }

  async disposeAll(): Promise<void> {
    for (const s of this.spawns) await s.proc.terminate()
  }
}

/** 动态加载被测模块（红灯期包不存在：失败落在「尚未提供」上，不让 lint / typecheck 因缺模块变红）。 */
export async function load<T>(rel: string, task: string, names: readonly string[]): Promise<T> {
  let mod: Record<string, unknown>
  try { mod = await import(new URL(`../../src/${rel}`, import.meta.url).href) as Record<string, unknown> }
  catch (e) { throw new Error(`executor-agy/src/${rel} 尚未提供（${task}）：${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)}`) }
  for (const n of names) if (mod[n] === undefined) throw new Error(`executor-agy/src/${rel} 尚未导出 ${n}（${task}）`)
  return mod as T
}
