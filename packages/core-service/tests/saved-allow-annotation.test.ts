/**
 * F040-CODE-027 —— 适配器每轮发出前的结论事件 `orkest/saved-allow-rules` 记到该轮执行上：found → 规则；unknown → 原因；
 * none → 清掉（同一轮重查以最后一次为准）；形状不对的事件不当作结论。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { savedAllowRulesEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, SavedAllowRules } from '@qiaozhi/orkest-contracts'
import type { ExecutionRef } from '@qiaozhi/orkest-core-domain'

import { annotatedExecution } from '../src/execution-annotations.ts'

const EXEC = { execution_id: 'e1', dispatch_id: 'd1', observed_state: 'running' } as unknown as ExecutionRef
const event = (v: SavedAllowRules): ExecutorEvent => ({ ...savedAllowRulesEvent(v), at: 0, elapsedMs: 0 }) as ExecutorEvent

test('CODE-027：found → saved_allow_rules；unknown → saved_allow_unknown；none → 两者都清掉', () => {
  const found = annotatedExecution(EXEC, event({ status: 'found', rules: [{ action: 'shell', resource: 'npm test' }] }))
  assert.deepEqual(found?.saved_allow_rules, [{ action: 'shell', resource: 'npm test' }])
  assert.equal(found?.saved_allow_unknown, undefined)
  const unknown = annotatedExecution(found!, event({ status: 'unknown', reason: '读不出' }))
  assert.equal(unknown?.saved_allow_unknown, '读不出')
  assert.equal(Object.hasOwn(unknown!, 'saved_allow_rules'), false)
  const none = annotatedExecution(unknown!, event({ status: 'none' }))
  assert.ok(none !== undefined)
  assert.equal(Object.hasOwn(none, 'saved_allow_rules') || Object.hasOwn(none, 'saved_allow_unknown'), false)
  assert.equal(none.observed_state, 'running', '不推进状态')
})

test('CODE-027：形状不对的结论事件不当作结论（不猜）', () => {
  const bad = { kind: 'raw', sourceType: 'orkest/saved-allow-rules', payload: { status: 'found', rules: [] }, at: 0, elapsedMs: 0 } as unknown as ExecutorEvent
  assert.equal(annotatedExecution(EXEC, bad), undefined)
})
