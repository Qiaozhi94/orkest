/**
 * F002 期的人工接管入口：`/orkest-takeover <sessionId>`（spec FR-006 / design §4）。
 *
 * 为什么用 slash command（spec §8 Q-003 的决策）：
 * - 它是 dsh 的一等扩展点（`ctx.commands.register`），零 UI 成本；
 * - handler **不把命令发给模型**，因此不会因为「模型接管了会话」而污染被接管的会话；
 * - 目标会话不必是当前会话——这正是重启后隔天续作需要的形态。
 *
 * 服务方法 `takeover(sessionId)` 才是 F003 的正式入口；命令只是它的人工外衣。
 */

/** dsh `CommandResult` 的结构最小视图。 */
export type TakeoverCommandResult =
  | { readonly kind: 'success'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string }

/** dsh `CommandInvocation` 中本命令用到的部分。 */
export interface CommandInvocationLike {
  /** 命令名字之后的原文（未规范化）。 */
  readonly rawInput?: string
  /** 收到命令的 agent（可以用它的会话作为缺省目标）。 */
  readonly agent?: { readonly id?: string }
}

/** dsh `CommandDefinition` 中本命令产出的部分。 */
export interface CommandDefinitionLike {
  readonly name: string
  readonly description: string
  readonly handler: (invocation: CommandInvocationLike) => TakeoverCommandResult | Promise<TakeoverCommandResult>
}

/** `ctx.commands` 中本命令用到的部分。 */
export interface CommandsRegistryLike {
  register(definition: CommandDefinitionLike): () => void
}

/** 命令名（dsh 校验：小写、无前导斜杠）。 */
export const TAKEOVER_COMMAND_NAME = 'orkest-takeover'

/** 缺省目标：当前会话；带参时用参数（**不必**是当前会话）。 */
export function parseTakeoverInput(
  rawInput: string | undefined,
  currentSessionId?: string,
): { readonly sessionId?: string; readonly error?: string } {
  const arg = (rawInput ?? '').trim()
  if (arg.length > 0) return { sessionId: arg }
  if (currentSessionId !== undefined && currentSessionId.length > 0) return { sessionId: currentSessionId }
  return { error: '用法：/orkest-takeover <sessionId>（当前会话无法作为缺省目标）' }
}

/** 构造命令定义（不注册）。 */
export function defineTakeoverCommand(deps: {
  readonly takeover: (sessionId: string) => Promise<void>
}): CommandDefinitionLike {
  return {
    name: TAKEOVER_COMMAND_NAME,
    description: '接管一个由 Orkest 执行器拥有的 dsh 会话（不调用模型，目标会话可以是别的会话）',
    handler: async (invocation: CommandInvocationLike): Promise<TakeoverCommandResult> => {
      const parsed = parseTakeoverInput(invocation.rawInput, invocation.agent?.id)
      if (parsed.sessionId === undefined) return { kind: 'error', text: parsed.error ?? '缺少会话 id' }
      try {
        await deps.takeover(parsed.sessionId)
        return { kind: 'success', text: `已接管会话 ${parsed.sessionId}：后续投递由 Orkest 执行器驱动` }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { kind: 'error', text: `接管 ${parsed.sessionId} 失败：${message}` }
      }
    },
  }
}

/**
 * 注册命令；返回注销函数。
 * @param commands - `ctx.commands`。
 * @param deps - 接管实现（通常是执行器注册表的 `takeover`）。
 */
export function registerTakeoverCommand(
  commands: CommandsRegistryLike,
  deps: { readonly takeover: (sessionId: string) => Promise<void> },
): () => void {
  return commands.register(defineTakeoverCommand(deps))
}
