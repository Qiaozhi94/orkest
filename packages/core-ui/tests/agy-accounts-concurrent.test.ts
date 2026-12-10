/**
 * F050-CODE-001（代码检视 Round 1）：同一页面接连两次账号编辑（删 work 的保存还挂着时改 personal 的名），不得把已删的账号写回、
 * 不得丢掉另一笔改动——每笔编辑在轮到写入时按最新配置现算数组（经真实 writeSettingsField / writeDepsOf 队列与冲突重试）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { writeDepsOf, writeSettingsField } from '@qiaozhi/orkest-contracts'
import { deferred } from '../../../tests/support/f050-harness.ts'

test('F050-CODE-001：删除挂起时提交改名，两笔都生效，已删账号不被写回', async () => {
  const { createAgyAccountWriter } = await import('../src/client/views/runtime/agy-accounts-model.ts')
  let state: { accounts: { id: string; label: string }[] } = { accounts: [{ id: 'work', label: '工作号' }, { id: 'personal', label: '私人' }] }
  let revision = 1
  const entered = deferred()
  const release = deferred()
  let n = 0
  const forms = { describe: () => ({ acceptView() {}, load: async () => {}, ensure: async () => {} }), get: () => ({ getSnapshot: () => ({ revision }) }) }
  const deps = writeDepsOf(forms as never, { mutate: async (_ns: string, ops: { path: string[]; value: unknown }[], expected: number | undefined) => {
    if (++n === 1) { entered.resolve(); await release.promise }
    if (expected !== revision) return { ok: false, error: { code: 'settings/conflict' } }
    state = { ...state, [ops[0]!.path[0]!]: ops[0]!.value } as typeof state
    revision++
    return { ok: true, value: {} }
  } } as never)
  const writer = createAgyAccountWriter({
    getConfig: () => structuredClone(state), servicesAvailable: () => true,
    write: async ({ path, value }) => { const r = await writeSettingsField(deps, { ns: 'orkest-executor-agy', path, value, revision }); if (r.kind !== 'saved') throw new Error(r.text) },
  })
  const remove = writer.apply({ kind: 'remove', id: 'work' })
  await entered.promise
  const rename = writer.apply({ kind: 'rename', id: 'personal', label: '新私人' })
  release.resolve()
  const results = await Promise.all([remove, rename])
  assert.deepEqual(results.map(r => r.ok), [true, true])
  assert.deepEqual(state.accounts, [{ id: 'personal', label: '新私人' }])
})
