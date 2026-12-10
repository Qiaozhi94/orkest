/**
 * F009 T006 — `@qiaozhi/orkest-contracts/client` 是纯类型导出（ADR-0010 决策 3）：只承载 SlotMap 声明合并，
 * 没有任何运行时值——插件只做 type-only import，不会因此 value-import 到任何实现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import * as client from '../src/client.ts'

test('./client 没有运行时导出', () => {
  assert.deepEqual(Object.keys(client), [])
})

test('./client 声明 task.view（keyed / root，owner 带 taskId）与 orkest.run.trajectory（single / session）', () => {
  const text = readFileSync(new URL('../src/client.ts', import.meta.url), 'utf8')
  assert.match(text, /'task\.view':\s*\{\s*kind:\s*'keyed';\s*scope:\s*'root';\s*owner:\s*TaskViewOwnerProps\s*\}/)
  assert.match(text, /'orkest\.run\.trajectory':\s*\{\s*kind:\s*'single';\s*scope:\s*'session'\s*\}/)
  assert.match(text, /interface TaskViewOwnerProps\s*\{[^}]*taskId:\s*string/)
})
