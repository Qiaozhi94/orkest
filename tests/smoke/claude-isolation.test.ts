/**
 * ADR-0012 — 真实 CLI 冒烟：经产品包拉起的 Claude 成员不可被其他会话投递。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/claude-isolation.test.ts`
 *
 * 断言两件事：① 成员进程在 CLI 会话注册表里的条目没有 `messagingSocketPath`，且 `cc-socks` 下没有以它
 * pid 命名的 socket；② 产品包的 init 核验没有报隔离失效（`ListAgents` 未出现）。读注册表只在测试里做，
 * 产品代码不解析 CLI 私有格式（PRD §4.4）。每次升级 CLI 都要跑它：开关是上游内部代号，可能改名。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { createClaudeAdapter } from '@qiaozhi/orkest-executor-claude-code'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, collect, makeRunner, turnFinished } from './f002-harness.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : undefined)

interface RegistryEntry { readonly pid?: number; readonly cwd?: string; readonly messagingSocketPath?: string | null }

/** 按 cwd 找注册条目：工作目录是本用例独占的临时目录，命中即是这个成员。 */
function registryEntriesFor(cwd: string): RegistryEntry[] {
  const dir = join(homedir(), '.claude', 'sessions')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f => {
    try {
      const entry = JSON.parse(readFileSync(join(dir, f), 'utf8')) as RegistryEntry
      return entry.cwd === cwd ? [entry] : []
    } catch {
      return []
    }
  })
}

test('ADR-0012：成员进程不监听跨会话 socket，init 核验不报隔离失效', { timeout: 300_000 }, async (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const env = makeRunner('local-smoke-claude-isolation')
  t.after(() => env.dispose())
  const adapter = createClaudeAdapter({ runner: env.runner })
  const probe = await adapter.probe()
  if (probe.state === 'offline') return t.skip(`claude 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`)

  const workspace = mkdtempSync(join(tmpdir(), 'claude-isolation-smoke-'))
  const session = await adapter.open({ executionId: 'smoke-claude-isolation', workspace, prompt: '只回答两个字：你好。不要使用任何工具。' })
  try {
    const events: ExecutorEvent[] = await collect(session, { timeoutMs: 240_000, until: turnFinished })
    const breach = events.find(e => e.kind === 'error' && /ADR-0012/u.test((e as { message?: string }).message ?? ''))
    assert.equal(breach, undefined, `init 核验报了隔离失效：${JSON.stringify(breach)}`)

    // 进程仍在（未 dispose），注册条目此刻必须存在，否则这条断言什么也没证明。
    const entries = registryEntriesFor(workspace)
    assert.equal(entries.length, 1, `应恰有一个注册条目（cwd=${workspace}），实际 ${entries.length}`)
    const entry = entries[0] as RegistryEntry
    assert.ok(entry.messagingSocketPath === null || entry.messagingSocketPath === undefined, `成员不得监听跨会话 socket：${entry.messagingSocketPath}`)
    const socks = `/run/user/${process.getuid?.() ?? 0}/cc-socks`
    if (entry.pid !== undefined && existsSync(socks)) {
      assert.equal(existsSync(join(socks, `${entry.pid}.sock`)), false, 'cc-socks 下不得有该成员 pid 的 socket')
    }
  } finally {
    await session.dispose()
  }
})
