/**
 * 测试装配：假 runner（`detect` 给定结论、`spawn` 交出 {@link FakeZcodeProcess}）+ 真实适配器 + 事件收集。
 * 载体解析用注入的文件系统（shim 在 PATH 上），私有库目录用临时目录。
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'
import type { CliDetection, CliSpec, LocalRunner, ManagedProcess, RunResult, RunSpec, SpawnSpec } from '@qiaozhi/orkest-runner-local'

import { ZcodeAdapter } from '../../src/adapter.ts'
import type { ZcodeAdapterOptions } from '../../src/adapter.ts'
import type { CarrierFs } from '../../src/carrier.ts'
import type { ZcodeSession } from '../../src/session.ts'
import type { AdapterOpenInput } from '../../src/types.ts'
import { FakeZcodeProcess, until } from './fake-zcode.ts'

export const SHIM = '/opt/node/bin/zcode'
export const SHIM_REAL = '/opt/node/lib/node_modules/zcode-app-cli/bin/zcode.js'
export const SHIM_FS: CarrierFs = { isExecutable: p => p === SHIM, realpath: p => (p === SHIM ? SHIM_REAL : p) }

export class FakeRunner implements LocalRunner {
  readonly runtimeId = 'local'
  detection: CliDetection = { executorId: 'zcode', state: 'online', path: SHIM, version: '3.11.2-22', observedAt: 1 }
  readonly spawns: (SpawnSpec & { proc: FakeZcodeProcess })[] = []
  onSpawn: (proc: FakeZcodeProcess, spec: SpawnSpec) => void = () => undefined
  async detect(spec: CliSpec): Promise<CliDetection> { void spec; return this.detection }
  async run(spec: RunSpec): Promise<RunResult> { throw new Error(`fake runner 不认识 ${spec.argv.join(' ')}`) }
  spawn(spec: SpawnSpec): ManagedProcess {
    const proc = new FakeZcodeProcess()
    this.onSpawn(proc, spec)
    proc.started(spec.env)
    this.spawns.push({ ...spec, proc })
    return proc as unknown as ManagedProcess
  }
  async disposeAll(): Promise<void> { for (const s of this.spawns) await s.proc.terminate() }
  get last(): FakeZcodeProcess {
    const proc = this.spawns.at(-1)?.proc
    if (proc === undefined) throw new Error('尚未拉起')
    return proc
  }
}

/** 收集会话事件（后台消费，直到队列关闭）。 */
export class Collected {
  readonly events: ExecutorEvent[] = []
  done = false
  constructor(session: ZcodeSession) {
    void (async () => { for await (const e of session.events) this.events.push(e); this.done = true })()
  }
  kinds(): string[] {
    return this.events.filter(e => e.kind !== 'raw').map(e => (e.kind === 'status' ? `status:${e.state}` : e.kind))
  }
  raw(sourceType: string): ExecutorEvent[] {
    return this.events.filter(e => e.kind === 'raw' && e.sourceType === sourceType)
  }
  async waitFor(check: (events: ExecutorEvent[]) => boolean, ms = 2000): Promise<void> {
    await until(() => check(this.events), ms)
  }
}

export interface Harness {
  readonly runner: FakeRunner
  readonly adapter: ZcodeAdapter
  readonly root: string
}

export function harness(options: Partial<Omit<ZcodeAdapterOptions, 'runner' | 'spawn'>> = {}): Harness {
  const runner = new FakeRunner()
  const root = options.sessionDbRoot ?? mkdtempSync(join(tmpdir(), 'orkest-zcode-test-'))
  const adapter = new ZcodeAdapter({
    runner,
    spawn: spec => runner.spawn({ argv: spec.argv, cwd: spec.cwd, ...(spec.env === undefined ? {} : { env: spec.env }) }) as unknown as FakeZcodeProcess,
    sessionDbRoot: root,
    fs: SHIM_FS,
    pathEnv: '/opt/node/bin',
    home: mkdtempSync(join(tmpdir(), 'orkest-zcode-home-')),
    ...options,
  })
  return { runner, adapter, root }
}

/** 开一个会话并等到 ready（首轮提示为空时不发 send）。 */
export async function openReady(h: Harness, input: Partial<AdapterOpenInput> = {}): Promise<{ session: ZcodeSession; proc: FakeZcodeProcess; seen: Collected }> {
  const session = await h.adapter.open({ executionId: 'exe-1', workspace: '/tmp/ws', prompt: '', ...input })
  const seen = new Collected(session)
  await seen.waitFor(events => events.some(e => (e.kind === 'status' && (e.state === 'ready' || e.state === 'exited')) || e.kind === 'error'))
  return { session, proc: h.runner.last, seen }
}
