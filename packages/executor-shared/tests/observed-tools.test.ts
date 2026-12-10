/**
 * F014 T015（spec FR-011；design §5「工具观测与上下文占用」）——按执行器汇总本次宿主运行期间观测到的工具。
 *
 * 锁：`tool_use` 累积为「已调用过」（`called`，去重、`mcp__` 前缀归 MCP）；`orkest/tools-observed` 原始事件给出完整清单
 *（`full`）并覆盖累积；完整清单之后再到的调用不降级；不同执行器互不影响；带观测时刻与来源会话；没有观测为 `undefined`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { TOOLS_OBSERVED_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'

import { ObservedToolsBook } from '../src/observed-tools.ts'
import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const t = (at: number) => ({ at, elapsedMs: 0 })

test('调用累积为 called（去重、MCP 分列）；完整清单覆盖为 full；之后的调用不降级；执行器之间互不影响', () => {
  const book = new ObservedToolsBook()
  assert.equal(book.of('codex'), undefined)
  book.observe('codex', 's1', { kind: 'tool_use', callId: 'c1', name: 'shell', input: {}, ...t(1) })
  book.observe('codex', 's1', { kind: 'tool_use', callId: 'c2', name: 'shell', input: {}, ...t(2) })
  book.observe('codex', 's2', { kind: 'tool_use', callId: 'c3', name: 'mcp__github__search', input: {}, ...t(3) })
  assert.deepEqual(book.of('codex'), { completeness: 'called', builtin: ['shell'], mcp: ['mcp__github__search'], observedAt: 3, sessionId: 's2' })

  book.observe('claude-code', 's9', { kind: 'raw', sourceType: TOOLS_OBSERVED_SOURCE_TYPE, payload: { tools: ['Bash', 'Read', 'mcp__orkest__handoff'] }, ...t(5) })
  book.observe('claude-code', 's9', { kind: 'tool_use', callId: 'c4', name: 'Bash', input: {}, ...t(6) })
  assert.deepEqual(book.of('claude-code'), { completeness: 'full', builtin: ['Bash', 'Read'], mcp: ['mcp__orkest__handoff'], observedAt: 5, sessionId: 's9' })
  assert.equal(book.of('codex')?.completeness, 'called')
  book.observe(undefined, 's0', { kind: 'tool_use', callId: 'c5', name: 'x', input: {}, ...t(7) })
})

test('注册表接线：事件中心发布的 tool_use 进按执行器的观测', async () => {
  const session = fakeSession()
  const { registry } = makeRegistry(fakeAdapter({ session }), fakePersistence())
  await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x', sessionId: 's1' })
  session.emit({ kind: 'tool_use', callId: 'c1', name: 'shell', input: {}, ...t(1) } as never)
  await new Promise(r => setTimeout(r, 10))
  assert.deepEqual(registry.observedToolsOf('codex')?.builtin, ['shell'])
})
