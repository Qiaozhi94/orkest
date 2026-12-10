/**
 * 经 dsh 走真实 CLI 的冒烟在开头先确认要用的 CLI 在线（F009 T031 排查）：CLI 缺失时（未安装，或全局
 * 升级进行中 `npm install -g` 把可执行文件挪走的那段时间）按 codex.test.ts / claude-isolation.test.ts
 * 的惯例明确跳过并写明原因，不再以「没有可 @ 的组合」断言失败或等到超时。
 */
import { createClaudeAdapter } from '@qiaozhi/orkest-executor-claude-code'
import { createCodexAdapter } from '@qiaozhi/orkest-executor-codex'

import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { makeRunner } from './f002-harness.ts'

export type SmokeCli = 'claude-code' | 'codex'

const cache = new Map<SmokeCli, Promise<string | undefined>>()

async function probeOnce(id: SmokeCli): Promise<string | undefined> {
  const env = makeRunner(`local-smoke-presence-${id}`)
  try {
    const adapter = id === 'codex' ? createCodexAdapter({ runner: env.runner }) : createClaudeAdapter({ runner: env.runner })
    const probe = await adapter.probe()
    return probe.state === 'offline' ? `${id} 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）` : undefined
  } finally {
    await env.dispose()
  }
}

/**
 * 返回第一个离线 CLI 的跳过原因；都在线时返回 `undefined`。同一进程内每个 CLI 只探测一次。
 * @param ids - 本用例要用的 CLI。
 */
export async function missingCli(...ids: readonly SmokeCli[]): Promise<string | undefined> {
  const skip = realClaudeSkip(...ids)
  if (skip !== undefined) return skip
  for (const id of ids) {
    let pending = cache.get(id)
    if (pending === undefined) {
      pending = probeOnce(id)
      cache.set(id, pending)
    }
    const reason = await pending
    if (reason !== undefined) return reason
  }
  return undefined
}
