/**
 * 幂等闸（spec §5「同一 idempotencyKey 的重复 start 必须合并」）。
 *
 * 关键不在「查过没有」，而在**什么时候登记**：先查已完成表、再 await 一串前置，
 * 并发两次都查不到，就各起一个进程、各返回一个回执（检视 F002-CODE-002）。
 * 这里在第一个 await 之前就把在途 Promise 登记进去。
 */

import { DEFAULT_APPROVAL_TIER, ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { ContinueExecutionRequest, ExecutionAccepted, StartExecutionRequest } from '@qiaozhi/orkest-contracts'

/** 入参指纹：同一幂等键必须对应同一份入参，否则是调用方的 bug，要当场说出来。 */
export function fingerprintOf(request: StartExecutionRequest | ContinueExecutionRequest): string {
  const view = request as StartExecutionRequest & ContinueExecutionRequest
  return JSON.stringify([
    view.executorId ?? null,
    view.workspace ?? null,
    view.prompt,
    view.model ?? null,
    view.effort ?? null,
    view.configId ?? null,
    view.sessionId ?? null,
    // F003 T037 ④：executionId 是轮次锚点。同键不同锚点若返回旧回执，调用方落进 intent 的锚点
    // 在日志里永远找不到，重启对账会把已交付的一轮误判为未交付。
    view.executionId ?? null,
    // F018 IR-004：同键不同档位若返回旧回执，调用方以为按新档位交付了、进程却按旧档位在跑。缺省即 standard，二者同指纹。
    view.approvalTier ?? DEFAULT_APPROVAL_TIER,
  ])
}

/** 按命名空间隔离的幂等闸（start / continue 各自独立）。 */
export class IdempotencyGate {
  readonly #done = new Map<string, { fingerprint: string; accepted: ExecutionAccepted }>()
  readonly #inFlight = new Map<string, { fingerprint: string; promise: Promise<ExecutionAccepted> }>()

  /**
   * 合并同键调用。
   * @param namespace - 操作命名空间。
   * @param key - 调用方给的幂等键；未给时不做合并。
   * @param fingerprint - 入参指纹。
   * @param run - 真正的操作。
   */
  async run(
    namespace: string,
    key: string | undefined,
    fingerprint: string,
    run: () => Promise<ExecutionAccepted>,
  ): Promise<ExecutionAccepted> {
    if (key === undefined) return run()
    const scoped = `${namespace}:${key}`
    const done = this.#done.get(scoped)
    if (done !== undefined) {
      assertSameFingerprint(scoped, done.fingerprint, fingerprint)
      return done.accepted
    }
    const flying = this.#inFlight.get(scoped)
    if (flying !== undefined) {
      assertSameFingerprint(scoped, flying.fingerprint, fingerprint)
      return flying.promise
    }
    const promise = run()
    this.#inFlight.set(scoped, { fingerprint, promise })
    try {
      const accepted = await promise
      this.#done.set(scoped, { fingerprint, accepted })
      return accepted
    } finally {
      this.#inFlight.delete(scoped)
    }
  }
}

/** 同键不同参：结构化拒绝，不复用别人的回执。 */
function assertSameFingerprint(key: string, expected: string, actual: string): void {
  if (expected === actual) return
  throw new ExecutorServiceError({
    code: 'not_deliverable',
    message: `幂等键 ${key} 已经用于另一组入参：同一 idempotencyKey 必须对应同一次执行（拒绝复用回执）`,
  })
}
