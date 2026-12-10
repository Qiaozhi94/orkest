/**
 * 离线测试用的 runner 替身：`detect` 返回给定结论，`run` 按 argv 回放 opencode 的真实输出（固件），
 * `spawn` 交出可控的假 ACP agent（与 executor-acp 测试同一个替身）。记下每次调用的 argv / cwd / env。
 */
import { readFileSync } from 'node:fs'

import type { CliDetection, CliSpec, LocalRunner, ManagedProcess, RunResult, RunSpec, SpawnSpec } from '@qiaozhi/orkest-runner-local'

import { FakeAcpProcess } from '../../../executor-acp/tests/support/fake-agent.ts'

export const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')

export const AUTH_SIGNED_IN = '\u001b[0m\n┌  Credentials \u001b[90m~/.local/share/opencode/auth.json\n│\n●  OpenCode Go \u001b[90mapi\n│\n└  1 credentials\n'
export const AUTH_SIGNED_OUT = '\u001b[0m\n┌  Credentials \u001b[90m~/.local/share/opencode/auth.json\n│\n└  0 credentials\n'

export interface RunCall { readonly argv: readonly string[]; readonly cwd: string; readonly env?: Readonly<Record<string, string>> }

export class FakeRunner implements LocalRunner {
  readonly runtimeId = 'local'
  detection: CliDetection = { executorId: 'opencode', state: 'online', path: '/usr/local/bin/opencode', version: '1.18.35', observedAt: 1 }
  auth = AUTH_SIGNED_IN
  models = ['opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3']
  /** agent list 的输出：按「是否带注入」选固件。 */
  agentList: (call: RunCall) => RunResult | Promise<RunResult> = call => ({ code: 0, lines: fixture(call.env?.['OPENCODE_CONFIG_CONTENT'] === undefined ? 'agent-list-pure-base.txt' : 'agent-list-pure-injected.txt').split('\n'), stderr: '', timedOut: false, truncated: false })
  /** `opencode session delete <id>`（F040 只读探测会话的 CLI 删除）。 */
  sessionDelete: (call: RunCall) => RunResult | Promise<RunResult> = () => ({ code: 0, lines: [], stderr: '', timedOut: false, truncated: false })
  readonly runs: RunCall[] = []
  readonly spawns: (SpawnSpec & { proc: FakeAcpProcess })[] = []
  readonly detectSpecs: CliSpec[] = []
  onSpawn: (proc: FakeAcpProcess) => void = () => undefined

  async detect(spec: CliSpec): Promise<CliDetection> {
    this.detectSpecs.push(spec)
    return this.detection
  }

  async run(spec: RunSpec): Promise<RunResult> {
    const call: RunCall = { argv: spec.argv, cwd: spec.cwd, ...(spec.env === undefined ? {} : { env: spec.env }) }
    this.runs.push(call)
    const [, a, b] = spec.argv
    if (a === 'auth' && b === 'list') return { code: 0, lines: this.auth.split('\n'), stderr: '', timedOut: false, truncated: false }
    if (a === 'models') return { code: 0, lines: this.models, stderr: '', timedOut: false, truncated: false }
    if (a === 'agent' && b === 'list') return this.agentList(call)
    if (a === 'session' && b === 'delete') return this.sessionDelete(call)
    if (a === '--version') return { code: 0, lines: [`opencode v${this.detection.version ?? '?'}`], stderr: '', timedOut: false, truncated: false }
    throw new Error(`fake runner 不认识 ${spec.argv.join(' ')}`)
  }

  spawn(spec: SpawnSpec): ManagedProcess {
    const proc = new FakeAcpProcess()
    this.onSpawn(proc)
    this.spawns.push({ ...spec, proc })
    return proc as unknown as ManagedProcess
  }

  async disposeAll(): Promise<void> {
    for (const s of this.spawns) await s.proc.terminate()
  }

  agentListRuns(): RunCall[] {
    return this.runs.filter(r => r.argv[1] === 'agent')
  }
}
