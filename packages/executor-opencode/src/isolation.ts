/**
 * 成员进程隔离（F007 FR-010 / CLAUDE.md 静默失效第 15 条）。
 *
 * `opencode acp` 自带本机 HTTP 服务（P2）：不设口令时本机任意进程可无凭据读会话与配置、向成员投递。
 * 每个进程一次性随机口令 + 提问工具强制关闭，两项**最后合并**，调用方 env 顶不掉；口令交给协议层按值脱敏。
 * 威胁模型：挡无凭据直连；不挡同用户刻意读进程环境（`/proc/<pid>/environ`），也不挡成员自己（bash 子进程继承口令，P10）。
 */

import { randomBytes } from 'node:crypto'

/** 口令的环境变量（opencode 以 Basic `opencode:<口令>` 校验）。 */
export const SERVER_PASSWORD_ENV = 'OPENCODE_SERVER_PASSWORD'

/** 提问工具开关（`0` 与未设都关，`1` 开，P7）：ACP 桥不转发提问，开着会让该轮挂到超时（P1）。 */
export const QUESTION_TOOL_ENV = 'OPENCODE_ENABLE_QUESTION_TOOL'

/** 被强制关闭的提问工具名（运行中出现即 protocol）。 */
export const QUESTION_TOOL_NAME = 'question'

/** 一次性口令：32 字节随机数的 base64url（不落盘，只在进程 env 与内存里）。 */
export function newServerPassword(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * 合并进程环境：调用方各层在前，隔离项**最后**合并。
 * @param password - 本进程的口令（核验用的 `agent list` 不带它，传 undefined）。
 * @param layers - 依优先级从低到高的环境。
 */
export function withMemberIsolation(password: string | undefined, ...layers: ReadonlyArray<Readonly<Record<string, string>> | undefined>): Record<string, string> {
  const merged = Object.assign({}, ...layers) as Record<string, string>
  delete merged[SERVER_PASSWORD_ENV]
  return { ...merged, ...(password === undefined ? {} : { [SERVER_PASSWORD_ENV]: password }), [QUESTION_TOOL_ENV]: '0' }
}

/** 2.x 的 Code Mode 工具名（F040 T023：进程级已关闭；运行期仍出现 = 注入没生效）。 */
export const CODE_MODE_TOOL_NAME = 'execute'

/** 2.x 的禁用工具判定：`execute` 首帧即 protocol（Code Mode 漏网兜底）；提问工具在 2.x 只记录（FR-007）。 */
export function forbiddenToolReasonV2(toolCall: { readonly title?: string; readonly kind?: string }): string | undefined {
  if (toolCall.title !== CODE_MODE_TOOL_NAME) return undefined
  return 'OpenCode 2.x 成员调用了已关闭的 Code Mode 工具 execute（tools.execute 应为 false，可能被覆盖或上游改名）：其后的内置工具与网络出口不经审批，该轮以 protocol 结束'
}

/** `tool_call` 首帧的标题是工具名：命中提问工具即返回失败原因。 */
export function forbiddenToolReason(toolCall: { readonly title?: string; readonly kind?: string }): string | undefined {
  if (toolCall.title !== QUESTION_TOOL_NAME) return undefined
  return `OpenCode 成员调用了被强制关闭的提问工具（${QUESTION_TOOL_ENV} 应为 0，可能被覆盖或上游改名）：ACP 不转发提问，该轮以 protocol 结束而不是挂到超时`
}
