/**
 * F011 T020（IR-005，AC-002）——成员会话 id 清单取全部执行引用的 `executor_session_id`：去重、排序、含已不在执行器清单里的
 * 历史成员（清单来自持久的 executions，不来自已注册执行器）；Core 预分配的 `ses_…` id 不带执行器前缀，清单不得依赖前缀。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { sessionIdOf } from '@qiaozhi/orkest-core-domain'

import { ProjectionService } from '../src/logic.ts'

function storeWith(executions: readonly { execution_id: string; executor_session_id: string; executor_id: string }[]) {
  return { list: (table: string) => (table === 'executions' ? executions : []), get: () => undefined, snapshot: () => ({}) }
}

test('memberSessionIds：全部执行引用的会话 id，去重排序；已卸载执行器的历史成员也在', () => {
  const store = storeWith([
    { execution_id: 'e1', executor_session_id: 'ses_b', executor_id: 'codex' },
    { execution_id: 'e2', executor_session_id: 'ses_a', executor_id: 'claude-code' },
    { execution_id: 'e3', executor_session_id: 'ses_b', executor_id: 'codex' },
    { execution_id: 'e4', executor_session_id: 'ses_c', executor_id: 'uninstalled-executor' },
  ])
  const projection = new ProjectionService({ store, readSessionEvents: async () => [], now: () => 0 } as never)
  assert.deepEqual(projection.memberSessionIds(), ['ses_a', 'ses_b', 'ses_c'])
})

test('memberSessionIds：没有任何执行时为空清单（不是「未知」——未知由浏览器侧在接口不可用时判定）', () => {
  const projection = new ProjectionService({ store: storeWith([]), readSessionEvents: async () => [], now: () => 0 } as never)
  assert.deepEqual(projection.memberSessionIds(), [])
})

test('F011-CODE-002：成员清单含每条派工预留的会话 id（执行引用落盘前、handing_off 窗口也受保护）', () => {
  const store = {
    list: (table: string) => (table === 'executions' ? [] : table === 'dispatches' ? [{ dispatch_id: 'dsp_a' }, { dispatch_id: 'dsp_b' }] : []),
    get: () => undefined, snapshot: () => ({}),
  }
  const projection = new ProjectionService({ store, readSessionEvents: async () => [], now: () => 0 } as never)
  const ids = projection.memberSessionIds()
  assert.ok(ids.includes(sessionIdOf('dsp_a')) && ids.includes(sessionIdOf('dsp_b')), JSON.stringify(ids))
})
