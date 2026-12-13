/**
 * F014 代码自查（2026-11-02）：T009 / T006 两处都是单测夹具与真实形态不符、全绿却线上不生效。这里用真实 CLI 核对解析路径：上下文占用（T016）、Claude init 完整工具清单（T015）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/f014-real-shapes.test.ts`（真实 CLI，耗少量额度）。
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createClaudeAdapter } from '@qiaozhi/orkest-executor-claude-code'
import { createCodexAdapter } from '@qiaozhi/orkest-executor-codex'
import { TOOLS_OBSERVED_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { smokeCliSkip } from '../../e2e/support/smoke-cli-selection.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, collect, makeRunner, turnFinished } from './f002-harness.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : undefined)

const contextOf = (events: readonly ExecutorEvent[]): { used: number; window: number } | undefined => {
  const done = events.find(e => e.kind === 'turn_completed')
  return done?.kind === 'turn_completed' ? done.context : undefined
}

test('Claude：turn_completed 带上下文占用；init 帧上报完整工具清单', { timeout: 300_000 }, async (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const env = makeRunner('local-smoke-f014-claude')
  t.after(() => env.dispose())
  const adapter = createClaudeAdapter({ runner: env.runner })
  const probe = await adapter.probe()
  if (probe.state === 'offline') return t.skip(`claude 不可用：${probe.offlineReason ?? ''}（跳过，不计为通过）`)
  const session = await adapter.open({ executionId: 'smoke-f014-claude', workspace: mkdtempSync(join(tmpdir(), 'f014-shapes-')), prompt: '只回答两个字：你好。不要使用任何工具。' })
  try {
    const events = await collect(session, { timeoutMs: 240_000, until: turnFinished })
    const ctx = contextOf(events)
    assert.ok(ctx !== undefined, `没有 context：${JSON.stringify(events.find(e => e.kind === 'turn_completed'))}`)
    assert.ok(ctx.used > 0 && ctx.window >= ctx.used, JSON.stringify(ctx))
    const tools = events.find(e => e.kind === 'raw' && e.sourceType === TOOLS_OBSERVED_SOURCE_TYPE)
    assert.ok(tools !== undefined, '没有上报工具清单')
    assert.ok(JSON.stringify(tools).includes('Read'), '清单里应有内置工具')
  } finally { await session.dispose() }
})

test('F014-CODE-001：Claude 多步轮次的占用是当前上下文，不随 API 调用次数累加', { timeout: 600_000 }, async (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const env = makeRunner('local-smoke-f014-claude-steps')
  t.after(() => env.dispose())
  const adapter = createClaudeAdapter({ runner: env.runner })
  const probe = await adapter.probe()
  if (probe.state === 'offline') return t.skip(`claude 不可用：${probe.offlineReason ?? ''}（跳过，不计为通过）`)
  const workspace = mkdtempSync(join(tmpdir(), 'f014-steps-'))
  for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) writeFileSync(join(workspace, name), `${name}\n`)

  const single = await adapter.open({ executionId: 'smoke-f014-steps-0', workspace, prompt: '只回答 ok，不要使用任何工具。' })
  let baseline: number
  try {
    const ctx = contextOf(await collect(single, { timeoutMs: 240_000, until: turnFinished }))
    assert.ok(ctx !== undefined, '单步轮次应有占用')
    baseline = ctx.used
  } finally { await single.dispose() }

  const steps = await adapter.open({ executionId: 'smoke-f014-steps-1', workspace, prompt: '用 Read 工具依次读 a.txt、b.txt、c.txt、d.txt：一次只读一个，读完一个再读下一个，不要并行。全部读完后只回答 ok。' })
  try {
    const events = await collect(steps, { timeoutMs: 240_000, until: turnFinished })
    const calls = events.filter(e => e.kind === 'tool_use').length
    const ctx = contextOf(events)
    assert.ok(ctx !== undefined, '多步轮次应有占用')
    t.diagnostic(`baseline=${baseline} used=${ctx.used} window=${ctx.window} toolCalls=${calls}`)
    assert.ok(calls >= 2, `这一轮要真的有多步才有意义：${calls}`)
    // 四个小文件几乎不增加上下文。累计值会是 baseline 的 (调用次数 + 1) 倍左右。
    assert.ok(ctx.used < baseline * 1.5, `占用不该随调用次数累加：baseline=${baseline} used=${ctx.used} calls=${calls}`)
  } finally { await steps.dispose() }
})

test('Codex：turn_completed 带上下文占用', { skip: smokeCliSkip('codex'), timeout: 300_000 }, async (t) => {
  if (!SMOKE_ENABLED) return t.skip(SMOKE_DISABLED_REASON)
  const env = makeRunner('local-smoke-f014-codex')
  t.after(() => env.dispose())
  const adapter = createCodexAdapter({ runner: env.runner })
  const probe = await adapter.probe()
  if (probe.state === 'offline') return t.skip(`codex 不可用：${probe.offlineReason ?? ''}（跳过，不计为通过）`)
  const session = await adapter.open({ executionId: 'smoke-f014-codex', workspace: mkdtempSync(join(tmpdir(), 'f014-shapes-')), prompt: '只回答两个字：你好。不要运行任何命令。' })
  try {
    const events = await collect(session, { timeoutMs: 240_000, until: turnFinished })
    if (events.some(e => e.kind === 'error') && !events.some(e => e.kind === 'turn_completed')) return t.skip(`codex 这一轮失败（额度或环境）：${JSON.stringify(events.find(e => e.kind === 'error'))}`)
    const ctx = contextOf(events)
    assert.ok(ctx !== undefined, `没有 context：${JSON.stringify(events.find(e => e.kind === 'turn_completed'))}`)
    assert.ok(ctx.used > 0 && ctx.window >= ctx.used, JSON.stringify(ctx))
  } finally { await session.dispose() }
})
