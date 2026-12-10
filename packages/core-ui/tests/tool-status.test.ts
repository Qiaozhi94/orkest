/**
 * F007 US-001 场景 3 / FR-006 / AC-002 —— 执行详情里被中止的工具标「已取消」：只认 `tool_result.status`（适配器的取消口径），
 * 没有结果或执行器没给状态时不标，完成的工具不加标注。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

import { toolStatusOf } from '../src/client/tool-status.ts'

const items: ExecutionStreamItem[] = [
  { kind: 'tool_use', callId: 'c1', name: 'bash' },
  { kind: 'tool_result', callId: 'c1', status: 'cancelled' },
  { kind: 'tool_use', callId: 'c2', name: 'write' },
  { kind: 'tool_result', callId: 'c2', status: 'failed' },
  { kind: 'tool_use', callId: 'c3', name: 'read' },
  { kind: 'tool_result', callId: 'c3', status: 'completed' },
  { kind: 'tool_use', callId: 'c4', name: 'grep' },
  { kind: 'tool_result', callId: 'c4' },
]

test('cancelled → 已取消；failed → 失败；completed / 无状态 / 无结果 → 不标', () => {
  assert.deepEqual(toolStatusOf(items, 'c1'), { status: 'cancelled', copy: '已取消' })
  assert.deepEqual(toolStatusOf(items, 'c2'), { status: 'failed', copy: '失败' })
  assert.equal(toolStatusOf(items, 'c3'), undefined)
  assert.equal(toolStatusOf(items, 'c4'), undefined)
  assert.equal(toolStatusOf(items, 'c9'), undefined)
  assert.equal(toolStatusOf(items, undefined), undefined)
})

test('F008 FR-004：执行器取不到入参的标注显示「入参未提供」（按契约谓词认，不手写键名）；其余原样', async () => {
  const { toolInputTextOf } = await import('../src/client/tool-status.ts')
  const { toolInputUnavailable } = await import('@qiaozhi/orkest-contracts')
  assert.equal(toolInputTextOf(JSON.stringify(toolInputUnavailable('zcode 未提供该工具调用的入参（补取失败）'))), '（入参未提供）')
  assert.equal(toolInputTextOf('{"command":"ls"}'), '{"command":"ls"}')
  assert.equal(toolInputTextOf(undefined), '')
  assert.equal(toolInputTextOf('not json'), 'not json')
})
