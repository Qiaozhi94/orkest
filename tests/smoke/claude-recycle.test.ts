/**
 * F014 T028（AC-011；静默失效 #19）——真实 Claude 成员：回收后续派，CLI 会话 id 不变、记得上一轮。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/claude-recycle.test.ts`（真实 CLI，耗少量额度）。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createClaudeAdapter } from '@qiaozhi/orkest-executor-claude-code'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, collect, makeRunner, turnFinished } from './f002-harness.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : undefined)

const WORD = 'orkest-recycle-紫藤'
const textOf = (events: readonly ExecutorEvent[]): string => events.flatMap(e => (e.kind === 'text' ? [e.delta] : [])).join('')

test('AC-011：回收不报 process_exit、发 exited；续接同一 CLI 会话、记得上一轮', { timeout: 600_000 }, async (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const env = makeRunner('local-smoke-claude-recycle')
  t.after(() => env.dispose())
  const adapter = createClaudeAdapter({ runner: env.runner })
  const probe = await adapter.probe()
  if (probe.state === 'offline') return t.skip(`claude 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`)

  const workspace = mkdtempSync(join(tmpdir(), 'claude-recycle-smoke-'))
  const first = await adapter.open({ executionId: 'smoke-recycle-1', workspace, prompt: `记住这个词：${WORD}。只回答「记住了」，不要使用任何工具。` })
  const firstEvents = await collect(first, { timeoutMs: 240_000, until: turnFinished })
  assert.ok(firstEvents.some(e => e.kind === 'turn_completed'), `第一轮应完成：${JSON.stringify(firstEvents.at(-1))}`)
  const cliSessionId = first.sessionRef.sessionId
  assert.ok(cliSessionId, 'CLI 报了会话 id')

  assert.ok(first.recycle !== undefined, 'Claude 提供回收动词')
  const pendingExit = collect(first, { timeoutMs: 30_000, until: events => events.some(e => e.kind === 'status' && e.state === 'exited') })
  await first.recycle()
  const after = await pendingExit
  assert.ok(after.some(e => e.kind === 'status' && e.state === 'exited'), '回收发 exited')
  assert.equal(after.some(e => e.kind === 'error'), false, `回收不报失败：${JSON.stringify(after)}`)

  const second = await adapter.open({ executionId: 'smoke-recycle-2', workspace, resumeSessionId: cliSessionId, prompt: '我刚才让你记住的词是什么？只回答那个词，不要使用任何工具。' })
  try {
    const events = await collect(second, { timeoutMs: 240_000, until: turnFinished })
    assert.equal(second.sessionRef.sessionId, cliSessionId, '续接同一 CLI 会话')
    assert.match(textOf(events), new RegExp(WORD, 'u'), '记得上一轮')
  } finally {
    await second.dispose()
  }
})
