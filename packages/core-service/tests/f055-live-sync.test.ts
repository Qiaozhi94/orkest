import assert from 'node:assert/strict'
import { it } from 'node:test'

import type { ExecutorService, RuntimeService } from '@qiaozhi/orkest-contracts'

import { initCliManagement } from '../src/cli-wiring.ts'
import { coreFixture } from './support/core.ts'

it('F055：后台账号对账不拉起 dsh 原生探测，外部新增账号仍读取绑定目录', async () => {
  const f = await coreFixture()
  const ids = ['dsh-native', 'codex']
  const reads: string[][] = []
  const lists: string[][] = []
  let notify!: () => void
  const executors = {
    list: async (opts?: { refreshIds?: readonly string[] }) => {
      lists.push([...(opts?.refreshIds ?? ids)])
      return ids.map(id => ({ descriptor: { id } }))
    },
  } as unknown as ExecutorService
  const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
    live: () => new Map(ids.map(id => [id, { registration: 1 }])),
    subscribe: fn => { notify = fn; return () => {} },
    local: async opts => {
      const targets = [...(opts?.executorIds ?? ids)]
      reads.push(targets)
      return {
        runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: Date.now(),
        adapters: targets.map(executorId => ({
          runtimeId: 'local', executorId, state: 'online', observedAt: Date.now(),
          effectiveConfig: [{ label: '私有目录', value: '/profiles/' + executorId }],
        })),
      }
    },
  }
  try {
    const init = await initCliManagement({ store: f.store, executors, runtimes, now: f.now, displayNames: new Map() })
    try {
      assert.ok(reads.flat().includes('dsh-native'), '启动仍读取原生状态')
      reads.length = lists.length = 0
      notify()
      await init.waitPendingSync()
      ids.push('codex-work')
      notify()
      await init.waitPendingSync()
      assert.ok(!reads.flat().includes('dsh-native'), '成员活动和注册变化均不应启动原生子进程')
      assert.ok(!lists.flat().includes('dsh-native'), '读取登记清单不应重新探测')
      assert.ok(reads.flat().includes('codex-work'))
      assert.equal(f.store.list('cli_accounts').find(a => a.executor_id === 'codex-work')?.binding_dir, '/profiles/codex-work')
    } finally { init.detach() }
  } finally { await f.close() }
})
