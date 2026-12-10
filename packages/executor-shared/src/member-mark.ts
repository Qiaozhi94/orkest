/**
 * F014 T014（spec FR-015；design §5「pid 与内存读数」；探针 spikes/member-memory-probe T001）——成员进程的随机标记。
 *
 * dsh `ctx.subprocess` 的本机 provider 不上报 pid、成员 CLI 又不经 shell 拉起，所以给每个成员进程的 env 加一个 128 位随机标记，
 * 内存读数按标记找进程（`process-memory.ts`）。标记经 `OpenSessionInput.env` 交给适配器；三条拉起路径（首次 `start`、同实例复活、
 * 跨实例接管）都带，每次拉起换新标记。键与任何隔离项都不冲突，适配器照旧把隔离项最后合并（#14 / #15 / #16 不变）。
 * 标记只是随机值，不含任何身份信息。
 * @module @qiaozhi/orkest-executor-shared/member-mark
 */
import { randomBytes } from 'node:crypto'

export const MEMBER_MARK_ENV = 'ORKEST_MEMBER_MARK'

export class MemberMarks {
  readonly #marks = new Map<string, string>()

  /**
   * 为一次拉起签发新标记（覆盖该会话的旧标记）。
   * @returns 要并进 `OpenSessionInput.env` 的一项。
   */
  issue(sessionId: string): Record<string, string> {
    const mark = randomBytes(16).toString('hex')
    this.#marks.set(sessionId, mark)
    return { [MEMBER_MARK_ENV]: mark }
  }

  /** 该会话当前进程的标记；从未拉起过为 `undefined`。 */
  markOf(sessionId: string): string | undefined { return this.#marks.get(sessionId) }
}
