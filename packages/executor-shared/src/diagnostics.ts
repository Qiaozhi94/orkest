/**
 * F002 期的诊断命令（design §6：「本 Feature 提供一条诊断命令级的打印路径用于本机排查」）。
 *
 * 两个命令，**都不调用模型**：
 * - `/orkest-runtimes`：打印本机运行时信息（每个 adapter 的路径 / 版本 / 登录 / 额度 /
 *   模型，以及能力位不一致项）——FR-009 在没有工作面之前的人工可读面；
 * - `/orkest-exec <executorId> <prompt>`：经**执行器服务**起一次真实执行，返回受理回执。
 *   它是 F002 期「从 dsh 内部触发一次执行」的唯一入口（T025 要确认执行过程在原生会话里
 *   呈现、T106 要跑出持久化会话再重启接管）。F003 落地后由 Dispatch 取代，降级为调试用。
 */

import type { RuntimeInfo } from '@qiaozhi/orkest-contracts'

/** dsh `CommandResult` 的结构最小视图。 */
export type DiagnosticResult =
  | { readonly kind: 'success'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string }

/** 诊断命令依赖（由装配层注入真实服务）。 */
export interface DiagnosticsDeps {
  readonly runtimeInfo: () => Promise<RuntimeInfo>
  readonly start: (executorId: string, prompt: string) => Promise<{ sessionId: string; executionId: string }>
  readonly workspace: string
}

/** 命令名（dsh 校验：小写、无前导斜杠）。 */
export const RUNTIMES_COMMAND_NAME = 'orkest-runtimes'
export const EXEC_COMMAND_NAME = 'orkest-exec'

/** 把运行时信息压成可读文本（缺 CLI / 未登录必须写出来，不静默）。 */
export function formatRuntimeInfo(info: RuntimeInfo): string {
  const lines = [`运行时 ${info.runtimeId}（${info.hostname}，${info.kind}，${info.state}）`]
  for (const adapter of info.adapters) {
    const head = `· ${adapter.executorId}：${adapter.state}`
    const details = [
      adapter.cliPath === undefined ? undefined : `路径 ${adapter.cliPath}`,
      adapter.cliVersion === undefined ? undefined : `版本 ${adapter.cliVersion}`,
      adapter.auth === undefined ? undefined : `登录 ${adapter.auth.mode}/${adapter.auth.state}`,
      adapter.availableModels === undefined ? undefined : `模型 ${adapter.availableModels.join(',')}`,
      adapter.rateLimitsNote === undefined ? undefined : `额度口径 ${adapter.rateLimitsNote}`,
    ].filter((part): part is string => part !== undefined)
    const quota = adapter.rateLimits === undefined
      ? undefined
      : `额度 ${adapter.rateLimits.map(window => `${window.label} ${window.usedPercent ?? '?'}%`).join(' · ')}`
    lines.push([head, ...details, quota, adapter.reason, adapter.versionWarning].filter(Boolean).join('；'))
  }
  return lines.join('\n')
}

/** 解析 `/orkest-exec` 的入参：第一个词是 executorId，其余是 prompt。 */
export function parseExecInput(rawInput: string | undefined): { executorId?: string; prompt?: string; error?: string } {
  const text = (rawInput ?? '').trim()
  if (text.length === 0) return { error: `用法：/${EXEC_COMMAND_NAME} <executorId> <prompt>` }
  const space = text.indexOf(' ')
  if (space < 0) return { error: `用法：/${EXEC_COMMAND_NAME} <executorId> <prompt>（缺 prompt）` }
  const executorId = text.slice(0, space).trim()
  const prompt = text.slice(space + 1).trim()
  if (executorId.length === 0) return { error: '缺 executorId' }
  if (prompt.length === 0) return { error: '缺 prompt' }
  return { executorId, prompt }
}

/** 构造两个诊断命令定义（不注册）。 */
export function defineDiagnosticCommands(deps: DiagnosticsDeps): {
  readonly name: string
  readonly description: string
  readonly handler: (invocation: { readonly rawInput?: string }) => Promise<DiagnosticResult>
}[] {
  return [
    {
      name: RUNTIMES_COMMAND_NAME,
      description: '打印本机执行器运行时信息（路径 / 版本 / 登录 / 额度 / 模型；不调用模型）',
      handler: async () => {
        try {
          return { kind: 'success', text: formatRuntimeInfo(await deps.runtimeInfo()) }
        } catch (error) {
          return { kind: 'error', text: `读取运行时信息失败：${error instanceof Error ? error.message : String(error)}` }
        }
      },
    },
    {
      name: EXEC_COMMAND_NAME,
      description: `经执行器服务起一次真实执行（不调用模型；用法：/${EXEC_COMMAND_NAME} <executorId> <prompt>）`,
      handler: async invocation => {
        const parsed = parseExecInput(invocation.rawInput)
        if (parsed.executorId === undefined || parsed.prompt === undefined) {
          return { kind: 'error', text: parsed.error ?? '入参不完整' }
        }
        try {
          const accepted = await deps.start(parsed.executorId, parsed.prompt)
          return {
            kind: 'success',
            text: `已受理：sessionId=${accepted.sessionId} executionId=${accepted.executionId}（轮次终态由事件给出；工作目录 ${deps.workspace}）`,
          }
        } catch (error) {
          return { kind: 'error', text: `发起执行失败：${error instanceof Error ? error.message : String(error)}` }
        }
      },
    },
  ]
}
