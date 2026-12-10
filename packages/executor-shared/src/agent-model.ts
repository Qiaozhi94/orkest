/**
 * 成员 agent 的 `model` 面与带图输入的拒绝（F052 FR-005 / AC-004）。
 *
 * dsh 0.2.2 起 `Agent.model` 必填（上游 a9c006f9c3）。对 Orkest 成员调它的上游面只有 session-controller：
 * - `selectModel`（`commands.ts:179`）调 `agent.model.select()`；缺这个面时是 `undefined.select` 的 TypeError，
 *   被包成 `session/model-unavailable`、看不出原因；
 * - 带图 prompt（`commands.ts:350`）先调 `agent.model.current()`，拿到选择就去 `llm.resolveModelInfo` 查模态。
 *
 * 取舍：
 * - `select()` 显式拒绝：成员的模型由 Orkest 组合决定，dsh 侧改选择既不生效也不该落盘；
 * - `current()` 恒为 `undefined`：成员背后是 CLI，模型不是 dsh 的 provider / model 选择（上游契约：没有来源同时给出
 *   provider 与 model 时返回 undefined）。返回一个组合模型反而会让带图 prompt 拿去问 dsh 的 llm 注册表，
 *   未知 provider 抛错后被折叠成 `session/agent-busy`——正是要避免的「看不出原因」；
 * - 带图输入由 `followup` / `steer` 当场拒绝（{@link assertNoImageContent}）：CLI 收不到图，原来是静默丢掉图片
 *   只投文字。拒绝用 Remote 错误的结构标记（`isDSHRemoteError` + `code`，上游按结构判、不按 instanceof），
 *   session-controller 原样回显为 `session/attachment-invalid`，不 value-import 上游实现（#5）。
 */

/** `select()` 的拒绝原因（session-controller 把它作为 `session/model-unavailable` 的 message 回显）。 */
export const MEMBER_MODEL_SELECT_REJECTION = 'Orkest 成员的模型由组合决定，请在 Orkest 里换组合'

/** 带图输入的拒绝原因。 */
export const MEMBER_ATTACHMENT_REJECTION = 'Orkest 成员不接收图片：图片不会转给成员的 CLI，请只发文字'

/** dsh `Model` 面的最小实现（形状与上游 `@deepseek-ai/dsh-agent` 的 `Model` 一致，见 `agent-face-upstream.test.ts`）。 */
export interface MemberModelFace {
  current(): undefined
  select(selection?: unknown): never
}

/** 成员 agent 的 `model` 面。 */
export function memberModelFace(): MemberModelFace {
  return Object.freeze({
    current: (): undefined => undefined,
    select: (): never => { throw new Error(MEMBER_MODEL_SELECT_REJECTION) },
  })
}

/** 结构上的 Remote 错误（上游 `remoteErrorOf` 只看 `isDSHRemoteError === true` 与字符串 `code`）。 */
export class MemberInputRejected extends Error {
  readonly isDSHRemoteError = true as const
  readonly code = 'session/attachment-invalid' as const
  readonly details = { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' } as const
  constructor() {
    super(MEMBER_ATTACHMENT_REJECTION)
    this.name = 'RemoteError'
  }
}

/**
 * 消息里有图片块即同步抛 {@link MemberInputRejected}（不写会话日志、不投递）。文件块不在本 Feature 范围（F052 FR-005 只管图）。
 * @param message - dsh `UserMessage`。
 */
export function assertNoImageContent(message: unknown): void {
  const content = (message as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return
  if (content.some(part => (part as { type?: unknown } | null)?.type === 'image')) throw new MemberInputRejected()
}
