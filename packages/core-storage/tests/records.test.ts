/**
 * T011 — 记录读写与 `seq` / `sequence` 分配（spec DR-003；design §3 设计要点 1）。
 *
 * 全部在临时目录的真实 storage-json 上跑：写入、换一套 Context 重开（等价于 dsh 重启）、读回。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CORE_FAILURE_CODES, DISPATCH_FAILURE_CODES } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { createCoreStore } from '../src/index.ts'
import type { CoreStore } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-09-23T10:00:00.000Z'

const room = (id: string) => ({ room_id: id, title: id, state: 'active' as const, created_at: AT })
const message = (id: string, roomId: string, seq: number) => ({
  message_id: id, room_id: roomId, seq, author_participant_id: 'par_u', body: `正文 ${id}`, mentions: [], body_digest: 'd', created_at: AT,
})
const execution = (id: string, dispatchId: string, sequence: number) => ({
  execution_id: id, dispatch_id: dispatchId, sequence, executor_id: 'codex', runtime_id: 'local', executor_session_id: 'claude-code:s-1',
  observed_state: 'starting' as const, cold_start: true, last_observed_at: AT,
})

async function withStore(fn: (store: CoreStore, reopen: () => Promise<CoreStore>) => Promise<void>): Promise<void> {
  const tmp = await tempRoot()
  const disposers: (() => Promise<void>)[] = []
  const openOne = async (): Promise<CoreStore> => {
    const domain = await bootRealDomain(tmp.root)
    const store = createCoreStore(domain.facility)
    await store.open()
    disposers.push(async () => { await store.close(); await domain.dispose() })
    return store
  }
  try {
    const first = await openOne()
    await fn(first, async () => {
      await disposers.shift()?.()
      return openOne()
    })
  } finally {
    for (const d of disposers) await d()
    await tmp.cleanup()
  }
}

test('写入后同步读回；list 列出全部', async () => {
  await withStore(async store => {
    await store.put('rooms', room('rom_a'))
    await store.put('rooms', room('rom_b'))
    assert.deepEqual(store.get('rooms', 'rom_a'), room('rom_a'))
    assert.equal(store.get('rooms', 'rom_missing'), undefined)
    assert.deepEqual(store.list('rooms').map(r => r.room_id).sort(), ['rom_a', 'rom_b'])
  })
})

test('重启（同目录新开一套 Context）后全部读回', async () => {
  await withStore(async (store, reopen) => {
    await store.put('rooms', room('rom_a'))
    await store.put('messages', message('msg_1', 'rom_a', 1))
    await store.put('executions', execution('exe_1', 'dsp_1', 1))
    const again = await reopen()
    assert.deepEqual(again.get('rooms', 'rom_a'), room('rom_a'))
    assert.deepEqual(again.get('messages', 'msg_1'), message('msg_1', 'rom_a', 1))
    assert.equal(again.get('executions', 'exe_1')?.executor_session_id, 'claude-code:s-1', '含 `:` 的值可存（它不是 key）')
  })
})

test('key 取自记录自身的 id 字段，且必须 path-safe；不 path-safe 的写入被拒且不落盘', async () => {
  await withStore(async store => {
    await assert.rejects(store.put('rooms', room('claude-code:exec-1')), /path-safe/)
    await assert.rejects(store.put('rooms', room('a/b')), /path-safe/)
    assert.deepEqual(store.list('rooms'), [])
  })
})

test('不符合 schema 的记录被拒（fail loud），不写半条', async () => {
  await withStore(async store => {
    await assert.rejects(store.put('rooms', { ...room('rom_a'), state: 'deleted' } as never))
    await assert.rejects(store.put('messages', { ...message('msg_1', 'rom_a', 1), seq: -1 }))
    assert.equal(store.get('rooms', 'rom_a'), undefined)
    assert.equal(store.get('messages', 'msg_1'), undefined)
  })
})

test('seq：空 Room 从 1 开始；按 Room 独立递增；重启后接着分配', async () => {
  await withStore(async (store, reopen) => {
    assert.equal(store.nextMessageSeq('rom_a'), 1)
    await store.put('messages', message('msg_1', 'rom_a', 1))
    await store.put('messages', message('msg_2', 'rom_a', 2))
    await store.put('messages', message('msg_9', 'rom_b', 1))
    assert.equal(store.nextMessageSeq('rom_a'), 3)
    assert.equal(store.nextMessageSeq('rom_b'), 2)
    const again = await reopen()
    assert.equal(again.nextMessageSeq('rom_a'), 3)
  })
})

test('seq 取最大值 + 1，而不是条数 + 1（有空洞时不撞号）', async () => {
  await withStore(async store => {
    await store.put('messages', message('msg_5', 'rom_a', 5))
    assert.equal(store.nextMessageSeq('rom_a'), 6)
  })
})

test('sequence：按 Dispatch 独立递增，从 1 开始', async () => {
  await withStore(async store => {
    assert.equal(store.nextExecutionSequence('dsp_1'), 1)
    await store.put('executions', execution('exe_1', 'dsp_1', 1))
    assert.equal(store.nextExecutionSequence('dsp_1'), 2)
    assert.equal(store.nextExecutionSequence('dsp_2'), 1)
  })
})

test('未 open 与 close 之后读写都结构化失败，不静默返回空', async () => {
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  try {
    const store = createCoreStore(domain.facility)
    assert.throws(() => store.list('rooms'), /not open/)
    await store.open()
    await store.close()
    assert.throws(() => store.get('rooms', 'rom_a'), /not open/)
    await assert.rejects(store.put('rooms', room('rom_a')), /not open/)
  } finally {
    await domain.dispose()
    await tmp.cleanup()
  }
})

test('历史不删：store 不提供任何删除接口', async () => {
  await withStore(async store => {
    for (const name of ['delete', 'remove', 'clear', 'drop']) assert.equal(name in store, false, name)
  })
})

test('snapshot 汇总全部业务表，供投影计算', async () => {
  await withStore(async store => {
    await store.put('rooms', room('rom_a'))
    await store.put('messages', message('msg_1', 'rom_a', 1))
    const s = store.snapshot()
    // F005 T015：快照追加派生提醒要读的三张表（协作元信息快照按 id 单取，不进快照）。
    // F012：追加 projects（任务行的项目名）。
    assert.deepEqual(Object.keys(s).sort(), ['comboTiers', 'coordinatorCalls', 'dispatches', 'executions', 'handoffSuggestions', 'messages', 'operations', 'participants', 'projects', 'rooms', 'tasks'])
    assert.equal(s.rooms.length, 1)
    assert.equal(s.messages.length, 1)
  })
})

// ------------------------------------------------ 补测：变异存活项

/** 宽松替身：表接受任何 key，用来证明 store 自己这一层也守 path-safe，而不是只靠后端。 */
function permissiveFacility() {
  const opened: unknown[] = []
  const tables = new Map<string, Map<string, unknown>>()
  const facility = {
    opened,
    async open(spec: unknown) {
      opened.push(spec)
      return {
        table(name: string) {
          const rows = tables.get(name) ?? new Map<string, unknown>()
          tables.set(name, rows)
          return { get: (k: string) => rows.get(k), entries: () => rows.entries(), put: async (k: string, v: unknown) => { rows.set(k, v) } }
        },
        async close() {},
      }
    },
  }
  return facility
}

test('path-safe 由 store 自己守：后端即使接受任何 key，也写不进去（补测）', async () => {
  const store = createCoreStore(permissiveFacility())
  await store.open()
  await assert.rejects(store.put('rooms', room('claude-code:exec-1')), /path-safe/)
  assert.deepEqual(store.list('rooms'), [])
})

test('open 幂等：重复调用只向 facility 开一次域（补测）', async () => {
  const facility = permissiveFacility()
  const store = createCoreStore(facility)
  await store.open()
  await store.open()
  assert.equal(facility.opened.length, 1)
})

test('每张表按自身 id 字段作 key：title / goal 与 id 不同时也按 id 存取（补测）', async () => {
  await withStore(async store => {
    await store.put('rooms', { ...room('rom_a'), title: '另一个标题' })
    await store.put('tasks', { task_id: 'tsk_a', goal: '目标', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT, updated_at: AT })
    assert.equal(store.get('rooms', 'rom_a')?.title, '另一个标题')
    assert.equal(store.get('tasks', 'tsk_a')?.goal, '目标')
  })
})

test('F037 AC-006：delivery_unknown 是 Core 自有失败码，真实 domain 写入后重启读回，不被 backup-and-skip', async () => {
  assert.ok((CORE_FAILURE_CODES as readonly string[]).includes('delivery_unknown'), 'CORE_FAILURE_CODES 缺 delivery_unknown')
  assert.ok((DISPATCH_FAILURE_CODES as readonly string[]).includes('delivery_unknown'), 'DISPATCH_FAILURE_CODES 缺 delivery_unknown')
  const unknown = {
    dispatch_id: 'dsp_unknown', room_id: 'rom_a', task_id: 'tsk_1', origin: 'user', source_message_id: 'msg_1', target_participant_id: 'par_a',
    combo_snapshot: { executor_id: 'codex', model: 'm' }, instruction: '@codex 干活', context_sources: [],
    adoption: 'pending', state: 'failed', failure_code: 'delivery_unknown', idempotency_key: 'dsp_unknown', created_at: AT, settled_at: AT,
  } as const satisfies Dispatch
  await withStore(async (store, reopen) => {
    await store.put('dispatches', unknown)
    const again = await reopen()
    assert.equal(again.get('dispatches', 'dsp_unknown')?.failure_code, 'delivery_unknown')
  })
})
