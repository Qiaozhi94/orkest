/**
 * BUG-20261215006：ACP `tool_call` 带有 `kind` 且标题为泛化的 `File <path>` 时，
 * 将动作语义（Read / Edit / Delete）合并进 `tool_use.name`，避免前端丢失读写编辑语义；
 * 标准工具名与 `input` 保持原样不变。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ToolLedger } from '../src/mapping.ts'

test('BUG-20261215006：File <path> 结合 kind 映射为 Read / Edit / Delete，普通工具名和 input 不变', () => {
  const ledger = new ToolLedger()
  const readUse = ledger.call({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'File docs/bugs/README.md', kind: 'read', rawInput: {} })
  const editUse = ledger.call({ sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'File packages/core-ui/src/a.ts', kind: 'edit', rawInput: { diff: '...' } })
  const delUse = ledger.call({ sessionUpdate: 'tool_call', toolCallId: 'c3', title: 'File tmp/old.txt', kind: 'delete', rawInput: {} })
  const bashUse = ledger.call({ sessionUpdate: 'tool_call', toolCallId: 'c4', title: 'bash', kind: 'execute', rawInput: {} })

  assert.equal(readUse.kind, 'tool_use')
  assert.equal(readUse.name, 'Read docs/bugs/README.md')
  assert.deepEqual(readUse.input, {}, 'input 不得被改写')

  assert.equal(editUse.kind, 'tool_use')
  assert.equal(editUse.name, 'Edit packages/core-ui/src/a.ts')

  assert.equal(delUse.kind, 'tool_use')
  assert.equal(delUse.name, 'Delete tmp/old.txt')

  assert.equal(bashUse.kind, 'tool_use')
  assert.equal(bashUse.name, 'bash', '已有标准工具名保持不变')
})
