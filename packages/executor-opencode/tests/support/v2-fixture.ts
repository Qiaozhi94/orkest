/**
 * F040 2.x 测试夹具：临时家目录（用户配置目录带一个配置文件）+ profile 数据根下的私有配置根目录 + 2.0.32 的 FakeRunner。
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ManagedProcess, SpawnSpec } from '@qiaozhi/orkest-runner-local'

import { INIT_RESULT } from '../../../executor-acp/tests/support/fake-agent.ts'
import type { FakeAcpProcess } from '../../../executor-acp/tests/support/fake-agent.ts'
import { createOpencodeAdapter } from '../../src/index.ts'
import type { OpencodeAdapterHandle } from '../../src/index.ts'
import { FakeRunner } from './fake-runner.ts'

/** 2.x 的 runner 替身：检测为 2.0.32，假 agent 的 `initialize` 回执同为 2.0.32（握手版本核对，T020）。 */
export class V2Runner extends FakeRunner {
  constructor() {
    super()
    this.detection = { ...this.detection, version: '2.0.32' }
  }

  override spawn(spec: SpawnSpec): ManagedProcess {
    const proc = super.spawn(spec) as unknown as FakeAcpProcess
    proc.handlers.set('initialize', () => ({ ...INIT_RESULT, agentInfo: { name: 'OpenCode', version: '2.0.32' } }))
    return proc as unknown as ManagedProcess
  }
}

export interface V2Home { readonly home: string; readonly userDir: string; readonly root: string }

export function v2Home(config: unknown = { agent: { myagent: { mode: 'primary' } } }): V2Home {
  const home = mkdtempSync(join(tmpdir(), 'f040-v2-home-'))
  const userDir = join(home, '.config', 'opencode')
  mkdirSync(userDir, { recursive: true })
  writeFileSync(join(userDir, 'opencode.json'), JSON.stringify(config))
  return { home, userDir, root: join(home, 'profile', 'orkest', 'opencode-config') }
}

export function v2Adapter(h: V2Home = v2Home()): { runner: V2Runner; handle: OpencodeAdapterHandle; home: V2Home } {
  const runner = new V2Runner()
  return { runner, handle: createOpencodeAdapter({ runner, home: h.home, hostEnv: {}, configRoot: h.root }), home: h }
}
