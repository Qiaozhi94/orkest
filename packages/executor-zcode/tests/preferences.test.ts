/**
 * F008 FR-003 / AC-005 —— 运行时偏好的应答体被锁定：深相等（多 / 少一个字段、改一个值都红），
 * 两种 scope 回同一份，`askUserQuestionAutoResolutionEnabled` 与 `memoryEnabled` 为 false；应答同步、不等 Core。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { PREFERENCE_SCOPES, ZCODE_RUNTIME_PREFERENCES } from '../src/preferences.ts'
import { ZcodeSession } from '../src/session.ts'
import { ZcodeConnection } from '../src/transport.ts'
import { DEFAULT_TIMEOUTS } from '../src/types.ts'
import { FakeZcodeProcess } from './support/fake-zcode.ts'

test('应答体逐字段锁定', () => {
  assert.deepEqual({ ...ZCODE_RUNTIME_PREFERENCES }, {
    askUserQuestionAutoResolutionEnabled: false,
    memoryEnabled: false,
    nativeSearchEnhancementsEnabled: false,
    modelContextBudgetStrategy: 'preflight-v1',
  })
  assert.ok(Object.isFrozen(ZCODE_RUNTIME_PREFERENCES))
  assert.equal('integratedTerminalShell' in ZCODE_RUNTIME_PREFERENCES, false)
})

test('两种 scope 回同一份，且在处理器里同步给出（不经 Core）', async () => {
  const proc = new FakeZcodeProcess()
  const connection = new ZcodeConnection(proc)
  const session = new ZcodeSession({ executorId: 'zcode', displayName: 'zcode', client: { process: proc, connection, privateDbPath: '/nonexistent' }, workspace: '/tmp/ws', prompt: '', persistentApprovalUnavailable: 'x', timeouts: DEFAULT_TIMEOUTS })
  const replies = []
  for (const scope of PREFERENCE_SCOPES) replies.push(await proc.reverse('session/requestRuntimePreferences', { sessionId: 'sess_x', scope }))
  for (const reply of replies) assert.deepEqual(reply.result, ZCODE_RUNTIME_PREFERENCES)
  assert.deepEqual(replies[0]?.result, replies[1]?.result)
  await session.dispose()
})
