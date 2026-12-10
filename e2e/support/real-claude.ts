// 真实 Claude 测试由用户暂停。恢复前必须经用户明确授权，常规测试开关不能覆盖。
export function realClaudeSkip(...executors: readonly string[]): string | undefined {
  if (executors.includes('claude-code') || executors.includes('claude')) {
    return '真实 Claude 验证已暂停，等待用户明确开放'
  }
  return undefined
}
