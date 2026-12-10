/**
 * 快照库的失败码（design §7「校验与失败映射」）。
 *
 * - `timeout` / `aborted`：调用方的 `signal` 触发（理由是 `TimeoutError` 时记 `timeout`）；git 子进程已经 `signal` 终止。
 * - `git_failed`：git 起不来或以非零退出（含 stderr 摘要）。
 * - `output_too_large`：读取的对象超过调用方给的字节上限。
 * - `snapshot_incomplete`：快照引用的对象已不在对象库里（用户仓库 gc 之后，经 alternates 借读的对象被清掉）；
 *   读差异的一侧据此给出「快照不完整」，不当作 git 故障。
 * - `invalid_path`：路径过不了 `normalizeRelPath`，从不进 git 命令行。
 */
export type SnapshotErrorCode = 'timeout' | 'git_failed' | 'output_too_large' | 'aborted' | 'snapshot_incomplete' | 'invalid_path'

export class SnapshotError extends Error {
  readonly code: SnapshotErrorCode
  constructor(code: SnapshotErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SnapshotError'
    this.code = code
  }
}

/** 由已触发的 signal 给出失败码：`TimeoutError`（`AbortSignal.timeout` 的理由）记 `timeout`，其余记 `aborted`。 */
export function abortErrorOf(signal: AbortSignal, what: string): SnapshotError {
  const reason: unknown = signal.reason
  const timedOut = typeof reason === 'object' && reason !== null && (reason as { name?: unknown }).name === 'TimeoutError'
  return new SnapshotError(timedOut ? 'timeout' : 'aborted', `${what} ${timedOut ? 'timed out' : 'was aborted'}`, { cause: reason })
}

/** stderr 是否在说「对象不在库里」（gc 之后经 alternates 借读的对象被清掉）。 */
export function isMissingObject(stderr: string): boolean {
  return /bad object|unable to read|could not get object|not a tree object|bad file|not a valid object|missing (blob|tree) |invalid object|bad tree object/i.test(stderr)
}
