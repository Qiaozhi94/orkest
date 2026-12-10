/**
 * 离线测试用的 dsh 替身：临时目录里的假 dsh 安装（`@deepseek-ai/dsh` 的 package.json + bin.js）、`DSH_HOME`，以及 runner 替身——
 * `run` 回放 `--version` 与 `--from-default-profile acp --dump-config`（建 profile 目录），`spawn` 交出按 dsh 0.2.1 ACP 形状应答的（0.2.2 的 ACP 层未变，R-013 §2.9）
 * 假进程（executor-acp 测试的同一个进程替身，opencode 测试同此先例）。记下每次调用的 argv / cwd / env。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CliDetection, CliSpec, LocalRunner, ManagedProcess, RunResult, RunSpec, SpawnSpec } from '@qiaozhi/orkest-runner-local'

import { FakeAcpProcess } from '../../../executor-acp/tests/support/fake-agent.ts'
import { DSH_INIT_RESULT, DSH_SESSION_ID, FAKE_PROVIDERS, dshConfigOptions } from './dsh-shapes.ts'
import type { ProviderShape } from './dsh-shapes.ts'

export interface DshSandbox {
  readonly root: string
  /** 假 dsh 安装的 CLI 入口。 */
  readonly bin: string
  /** 假 dsh 安装的 `apps/cli/package.json`（= `profileContext.installAnchor`）。 */
  readonly anchor: string
  /** `DSH_HOME`。 */
  readonly home: string
  /** 一个派工目录。 */
  readonly workspace: string
  cleanup(): void
}

export function dshSandbox(): DshSandbox {
  const root = mkdtempSync(join(tmpdir(), 'orkest-dsh-native-'))
  const cli = join(root, 'dsh', 'apps', 'cli')
  mkdirSync(join(cli, 'lib'), { recursive: true })
  const anchor = join(cli, 'package.json')
  writeFileSync(anchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.5', bin: { dsh: 'lib/bin.js' } }))
  const bin = join(cli, 'lib', 'bin.js')
  writeFileSync(bin, '// fake dsh\n')
  const home = join(root, 'home')
  mkdirSync(home)
  const workspace = join(root, 'ws')
  mkdirSync(workspace)
  return { root, bin, anchor, home, workspace, cleanup: () => { rmSync(root, { recursive: true, force: true }) } }
}

export interface RunCall { readonly argv: readonly string[]; readonly cwd: string; readonly env?: Readonly<Record<string, string>> }

/** 真实 dump 夹具（`__DSH_HOME__` 换回本次 home）。 */
export function fixture(name: string, home: string): string {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8').split('__DSH_HOME__').join(home)
}

const ok = (lines: string[] = []): RunResult => ({ code: 0, lines, stderr: '', timedOut: false, truncated: false })

/** 每个模型的深度广告（缺省：fake-model 有 low / high，其余只有 provider 缺省）。 */
export type EffortTable = Readonly<Record<string, readonly string[]>>

export class FakeDshRunner implements LocalRunner {
  readonly runtimeId = 'local'
  version = '0.2.2-rc.5'
  providers: readonly ProviderShape[] = FAKE_PROVIDERS
  efforts: EffortTable = { 'fake-probe/fake-model': ['', 'low', 'high'] }
  /** `--from-default-profile` 的退出码（非 0 = 创建失败）。 */
  createCode = 0
  readonly runs: RunCall[] = []
  readonly spawns: (SpawnSpec & { proc: FakeAcpProcess })[] = []
  onSpawn: (proc: FakeAcpProcess, spec: SpawnSpec) => void = () => undefined
  /** 只读探测会话建好时调用（测试据此在私有数据根下放会话文件）。 */
  onProbeSession: (spec: SpawnSpec, sessionId: string) => void = () => undefined

  async detect(spec: CliSpec): Promise<CliDetection> {
    void spec
    throw new Error('dsh 原生不走 runner.detect')
  }

  async run(spec: RunSpec): Promise<RunResult> {
    this.runs.push({ argv: spec.argv, cwd: spec.cwd, ...(spec.env === undefined ? {} : { env: spec.env }) })
    const args = spec.argv.slice(2)
    if (args[0] === '--version') return ok([this.version])
    const at = args.indexOf('--from-default-profile')
    if (at >= 0 && args.includes('--dump-config')) {
      if (this.createCode !== 0) return { code: this.createCode, lines: [], stderr: 'dsh: boom\n', timedOut: false, truncated: false }
      const profile = args[args.indexOf('--profile') + 1] as string
      const dir = join(spec.env?.['DSH_HOME'] ?? '/nonexistent', 'profiles', profile)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `dsh-profile-${profile}`, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'] } } }))
      return ok(['[]'])
    }
    if (args.includes('--dump-config')) return this.#dump(args, spec.env?.['DSH_HOME'] ?? '/nonexistent')
    throw new Error(`fake dsh runner 不认识 ${spec.argv.join(' ')}`)
  }

  /**
   * `--dump-config`：所属 profile 回放真实 dsh 0.2.2-rc.5 的 web profile 夹具（F052 T031 重采），私有成员 profile 按 argv 里的档位补丁回放对应档的
   * 真实夹具（`tests/fixtures/*.yml`，由 `spikes/dsh-native-member-probe/predev/capture-fixtures.ts` 生成，`__DSH_HOME__` 换回本 home）。
   * {@link memberDumpEdit} 模拟 home 级补丁层 / 手改后的组合结果；{@link onDump} 在 dump 期间动手（核验与拉起之间的时间差）。
   */
  #dump(args: readonly string[], home: string): RunResult {
    const profile = args[args.indexOf('--profile') + 1] ?? ''
    this.dumps.push(args)
    this.onDump(args)
    if (this.memberDumpCode !== 0 && profile.startsWith('orkest-member-')) return { code: this.memberDumpCode, lines: [], stderr: 'dsh: dump failed\n', timedOut: false, truncated: false }
    if (!profile.startsWith('orkest-member-')) return ok(fixture('owner-dump.yml', home).split('\n'))
    const tier = /orkest-tier-(strict|standard|auto)\.patch\.yml$/u.exec(args.find(a => a.includes('orkest-tier-')) ?? '')?.[1]
    if (tier === undefined) return { code: 1, lines: [], stderr: 'fake: 成员 dump 没有档位补丁\n', timedOut: false, truncated: false }
    return ok(this.memberDumpEdit(fixture(`member-dump-${tier}.yml`, home), tier).split('\n'))
  }

  /** 每次 `--dump-config` 的参数（不含 node / bin）。 */
  readonly dumps: (readonly string[])[] = []
  memberDumpCode = 0
  memberDumpEdit: (text: string, tier: string) => string = text => text
  onDump: (args: readonly string[]) => void = () => undefined

  /** 按当前模型给出广告（深度取 {@link efforts}）。 */
  optionsFor(current: readonly [string, string], effort = ''): unknown[] {
    return dshConfigOptions({ providers: this.providers, current, efforts: this.efforts[`${current[0]}/${current[1]}`] ?? [''], effort })
  }

  spawn(spec: SpawnSpec): ManagedProcess {
    if (spec.argv[1]?.endsWith('host-tools-mcp.mjs') === true) return this.#stub(spec)
    const proc = new FakeAcpProcess()
    const first = this.providers[0]
    // 会话状态：当前模型与深度（dsh：换模型后深度回到 provider 缺省，下一轮生效）。
    let current: [string, string] = first === undefined || first.models[0] === undefined ? ['none', 'none'] : [first.provider, first.models[0].id]
    let effort = ''
    const options = (): unknown[] => (first === undefined ? [] : this.optionsFor(current, effort))
    proc.handlers.set('initialize', () => DSH_INIT_RESULT)
    proc.handlers.set('session/new', () => {
      this.onProbeSession(spec, DSH_SESSION_ID)
      return { sessionId: DSH_SESSION_ID, configOptions: options() }
    })
    proc.handlers.set('session/resume', () => ({ configOptions: options() }))
    proc.handlers.set('session/close', () => ({}))
    proc.handlers.set('session/set_config_option', message => {
      const params = message.params as { configId: string; value: string }
      if (params.configId === 'model') { current = JSON.parse(params.value) as [string, string]; effort = '' }
      else if (params.configId === 'reasoning_effort') effort = params.value
      else return { __error: { code: -32602, message: `Invalid params: unknown config option ${params.configId}` } }
      return { configOptions: options() }
    })
    this.onSpawn(proc, spec)
    this.spawns.push({ ...spec, proc })
    return proc as unknown as ManagedProcess
  }

  /** 宿主工具桩的预检进程（MCP：initialize + tools/list，工具名取 `ORKEST_HOST_TOOLS`）；不计入 {@link spawns}。 */
  readonly stubSpawns: SpawnSpec[] = []
  /** 桩预检应答 tools/list 的工具（缺省按 env 里登记的全部报出；给 [] 模拟桩坏了）。 */
  stubTools: readonly string[] | undefined

  #stub(spec: SpawnSpec): ManagedProcess {
    this.stubSpawns.push(spec)
    const proc = new FakeAcpProcess()
    const registered = (JSON.parse(spec.env?.['ORKEST_HOST_TOOLS'] ?? '[]') as { name: string }[]).map(t => t.name)
    proc.handlers.set('initialize', () => ({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'orkest', version: '0.1.0' } }))
    proc.handlers.set('tools/list', () => ({ tools: (this.stubTools ?? registered).map(name => ({ name })) }))
    return proc as unknown as ManagedProcess
  }

  async disposeAll(): Promise<void> {
    for (const s of this.spawns) await s.proc.terminate()
  }
}

/** 接受一切的拉起前核验（隔离核验本身是 T015 的事；这里只测接入点）。 */
export const ACCEPT_GATE = { verify: async () => ({ ok: true as const }) }
