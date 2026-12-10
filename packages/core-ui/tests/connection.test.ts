/**
 * F009 T013 / NFR-002 — Core 连接的可选部分：协调服务与插件能力服务各自异步就绪、各自撤销，
 * 不拖住主连接（能力服务在没有 loader 的宿主上永远不在）。`get()` 在内容不变时返回同一个对象（useSyncExternalStore 的要求）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createCoreConnection } from '../src/client/connection.ts'

const base = { api: {} as never, store: {} as never }

test('主连接未就绪时可选部分先到：暂存，主连接就绪后合并出现', () => {
  const c = createCoreConnection()
  c.patch({ coordinator: { tag: 'coord' } as never })
  assert.equal(c.get(), undefined)
  c.set(base)
  assert.equal((c.get()?.coordinator as unknown as { tag: string } | undefined)?.tag, 'coord')
})

test('可选部分撤销：对应字段消失，主连接不受影响；内容不变时 get() 返回同一对象', () => {
  const c = createCoreConnection()
  let notified = 0
  c.subscribe(() => { notified++ })
  c.set(base)
  c.patch({ capabilities: { tag: 'caps' } as never })
  const first = c.get()
  assert.equal(c.get(), first, '没有变化时引用稳定')
  c.patch({ capabilities: undefined })
  assert.equal(c.get()?.capabilities, undefined)
  assert.equal(c.get()?.api, base.api)
  assert.ok(notified >= 3)
})

test('主连接撤销：整体为 undefined；可选部分保留，重新连上后恢复', () => {
  const c = createCoreConnection()
  c.set(base)
  c.patch({ coordinator: { tag: 'coord' } as never })
  c.set(undefined)
  assert.equal(c.get(), undefined)
  c.set(base)
  assert.equal((c.get()?.coordinator as unknown as { tag: string } | undefined)?.tag, 'coord')
})
