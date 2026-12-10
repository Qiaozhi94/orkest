/**
 * F014 T015（spec FR-011）——Claude 的 init 帧带完整工具清单：每次都以 `orkest/tools-observed` 原始事件上报（未登记宿主工具时也报）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { TOOLS_OBSERVED_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'

import { startSession } from './support/harness.ts'

test('init 帧 → tools-observed 原始事件（完整清单，含 MCP 工具）', async () => {
  const h = await startSession({ prompt: 'x' })
  await h.push({ type: 'system', subtype: 'init', session_id: 'sid', tools: ['Bash', 'Read', 'mcp__github__search'] })
  // 测试夹具启动时自己会推一个 init 帧：取最后一条。
  const raw = h.events.filter(e => e.kind === 'raw' && e.sourceType === TOOLS_OBSERVED_SOURCE_TYPE).at(-1) as { payload?: { tools?: unknown } } | undefined
  assert.deepEqual(raw?.payload, { tools: ['Bash', 'Read', 'mcp__github__search'] })
})
