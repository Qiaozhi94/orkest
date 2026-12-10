/**
 * F016 T038（`DQ-001`, `FR-009`, `NFR-005`）——Codex 命令调用的工具入参只追加 `actions` 与 `actionTypes`：原生
 * `commandActions[].command` 与 `.type`（并列数组）；旧字段 `command` / `cwd` 不变（F018 审批摘要不受影响）。没有 `commandActions` 的帧两者都不写。
 * F016-CODE-006（实测 codex 0.162，`spikes/command-evidence-probe/evidence/codex/code006-0.162*`）：已知类型（read / search / listFiles）的
 * action 是 `parse_command` 的有损摘要（去掉 `cd x &&`、`|| true`、管道尾段），只有单个 `unknown` 照录原文——核对要靠类型区分。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CodexEventMapper } from '../src/index.ts'

const T = { threadId: 'th', turnId: 'tu', startedAtMs: 0 }
const callOf = (drafts: readonly unknown[]) => drafts.find(d => (d as { kind?: string }).kind === 'tool_use') as { input?: Record<string, unknown> } | undefined

test('commandExecution：入参追加 actions（命令原文），command / cwd 原样', () => {
  const mapper = new CodexEventMapper()
  const drafts = mapper.notification('item/started', { ...T, item: { type: 'commandExecution', id: 'exec-1', command: "/usr/bin/zsh -lc 'npm test'", cwd: '/w', commandActions: [{ type: 'unknown', command: 'npm test' }] } })
  assert.deepEqual(callOf(drafts)?.input, { command: "/usr/bin/zsh -lc 'npm test'", cwd: '/w', actions: ['npm test'], actionTypes: ['unknown'] })
})

test('多个 commandActions：逐个保留命令与类型（实测 `cat a.txt || cat b.txt`）；没有 commandActions 不写 actions', () => {
  const mapper = new CodexEventMapper()
  const many = mapper.notification('item/started', { ...T, item: { type: 'commandExecution', id: 'e2', command: "/bin/bash -lc 'cat a.txt || cat b.txt'", cwd: '/w', commandActions: [{ type: 'read', command: 'cat a.txt', name: 'a.txt', path: '/w/a.txt' }, { type: 'read', command: 'cat b.txt', name: 'b.txt', path: '/w/b.txt' }] } })
  assert.deepEqual([callOf(many)?.input?.actions, callOf(many)?.input?.actionTypes], [['cat a.txt', 'cat b.txt'], ['read', 'read']])
  const untyped = mapper.notification('item/started', { ...T, item: { type: 'commandExecution', id: 'e4', command: 'x', cwd: '/w', commandActions: [{ command: 'npm test' }] } })
  assert.deepEqual(callOf(untyped)?.input?.actionTypes, [''], '缺类型记空串（核对不当原文）')
  const none = mapper.notification('item/started', { ...T, item: { type: 'commandExecution', id: 'e3', command: 'x', cwd: '/w' } })
  assert.deepEqual(callOf(none)?.input, { command: 'x', cwd: '/w' })
})
