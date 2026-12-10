/** F039：仅使用公开 subprocess seam 的离线 pipe / outcome 控制器。 */
import { EventEmitter } from 'node:events'
import { createLocalRunner } from '../../src/index.ts'
import type { LocalRunner, SubprocessHandleLike, SubprocessRuntimeLike, SubprocessSpawnOptionsLike } from '../../src/types.ts'

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

export const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })

export async function within<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms)
    })])
  } finally { clearTimeout(timer) }
}

export class OutputErrorSeam implements SubprocessRuntimeLike {
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  readonly outcome = deferred<unknown>()
  readonly started = deferred<void>()
  readonly terminated = deferred<void>()
  readonly calls: SubprocessSpawnOptionsLike[] = []
  terminateCalls = 0
  waitCalls = 0
  waitResult: (signal?: AbortSignal) => Promise<boolean> = async () => true
  onTerminate: () => void = () => { this.finish() }
  onStart: () => void = () => undefined

  spawn(options: SubprocessSpawnOptionsLike): SubprocessHandleLike {
    this.calls.push(options)
    setImmediate(() => { this.started.resolve(); this.onStart() })
    return {
      stdin: { write() {}, end() {}, on() {} },
      stdout: this.stdout,
      stderr: this.stderr,
      done: this.outcome.promise,
      terminate: () => { this.terminateCalls++; this.terminated.resolve(); this.onTerminate() },
      waitForExit: signal => { this.waitCalls++; return this.waitResult(signal) },
    }
  }

  async resolveExecutable(command: string): Promise<string> { return command }
  finish(code: number | null = 0): void {
    this.stdout.emit('end')
    this.stderr.emit('end')
    this.outcome.resolve({ exitCode: code, signal: null })
  }
}

/** 合法 stdout 之后明确报错；消费方真正调用 LocalRunner.run，绝不手工 reject。 */
export function outputFaultRunner(text: string, stream: 'stdout' | 'stderr' = 'stdout', cause: unknown = new Error('F039 pipe read failed')): LocalRunner {
  const seam = new OutputErrorSeam()
  seam.onStart = () => {
    seam.stdout.emit('data', Buffer.from(text))
    // 给消费方完整读到合法片段的机会，再报错；避免只测到「表解析为空」。
    setImmediate(() => { seam[stream].emit('error', cause); seam.finish() })
  }
  return createLocalRunner(seam)
}
