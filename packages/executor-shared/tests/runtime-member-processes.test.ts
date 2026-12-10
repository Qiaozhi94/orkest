/**
 * F014 T014（spec FR-015 / IR-002）——运行时信息按执行器挂上成员进程（缺省不挂，旧调用方不受影响）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { AdapterProbe, MemberProcessInfo } from '@qiaozhi/orkest-contracts'

import { RuntimeInfoProvider } from '../src/runtime.ts'

function source(ids: readonly string[]) {
  const probe = (id: string): AdapterProbe => ({ executorId: id, state: 'online', capabilities: {}, reasons: {}, observedAt: 1 })
  return {
    adapterIds: () => ids,
    adapter: (id: string) => ({ descriptor: { id }, probe: async () => probe(id), runtimeInfo: async () => ({ executorId: id, runtimeId: 'local', state: 'online' as const, observedAt: 1 }) }) as never,
    probeBounded: async (id: string) => ({ kind: 'probe' as const, probe: probe(id) }) as never,
  }
}

test('memberProcesses 按执行器挂进运行时信息；没有成员的执行器挂空数组；不注入时不挂', async () => {
  const processes: Record<string, readonly MemberProcessInfo[]> = { codex: [{ sessionId: 's1', state: 'idle', idleSince: 5, rssBytes: 1024, recyclable: true }] }
  const withProcesses = await new RuntimeInfoProvider({ runtimeId: 'local', hostname: 'h', executors: source(['codex', 'zcode']), memberProcesses: id => processes[id] ?? [] }).local()
  assert.deepEqual(withProcesses.adapters.map(a => [a.executorId, a.memberProcesses]), [['codex', processes.codex], ['zcode', []]])
  const plain = await new RuntimeInfoProvider({ runtimeId: 'local', hostname: 'h', executors: source(['codex']) }).local()
  assert.equal(plain.adapters[0]?.memberProcesses, undefined)
})
