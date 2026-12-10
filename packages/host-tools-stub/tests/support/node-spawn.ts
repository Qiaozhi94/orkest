/**
 * 测试专用的 spawn 入口：用 `node:child_process` 模拟 runner 的 `spawn`（只在测试里，源码不得导入它）。
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { createInterface } from 'node:readline'

import type { PreflightProcessLike, PreflightSpawn } from '../../src/index.ts'

export interface SpawnLog {
  readonly argv: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  terminated: boolean
}

/** 造一个记录调用的 spawn；`terminate` 会杀掉子进程。 */
export function recordingSpawn(): { spawn: PreflightSpawn; log: SpawnLog[] } {
  const log: SpawnLog[] = []
  const spawn: PreflightSpawn = spec => {
    const entry: SpawnLog = { argv: spec.argv, ...(spec.env === undefined ? {} : { env: spec.env }), terminated: false }
    log.push(entry)
    const [command, ...args] = spec.argv
    const child = nodeSpawn(command ?? '', args, { cwd: spec.cwd, env: { ...process.env, ...spec.env }, stdio: ['pipe', 'pipe', 'ignore'] })
    child.stdin.on('error', () => undefined)
    const lines = createInterface({ input: child.stdout })
    const proc: PreflightProcessLike = {
      write: data => { child.stdin.write(data) },
      lines,
      terminate: async () => {
        entry.terminated = true
        if (child.exitCode === null) child.kill('SIGKILL')
      },
    }
    return proc
  }
  return { spawn, log }
}
