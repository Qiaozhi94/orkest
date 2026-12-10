/**
 * F038-CODE-013 / 015（design §3 时点、§8）—— 启动末段顺序：置顶迁移**早于**开门；迁移途中关停则不开门并收掉 facade。
 * 变异：把迁移挪到 `gate.open` 之后，或去掉迁移后的复检，本文件应变红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CoreGate } from '../src/gate.ts'
import { migrateThenOpen } from '../src/open-gate.ts'
import type { CoreFacade } from '../src/wiring.ts'

function facadeOf(log: string[], gate: CoreGate, beforeMigrationEnds?: () => void): Pick<CoreFacade, 'migrateStarredToPinned' | 'close'> {
  return {
    migrateStarredToPinned: async () => { log.push(`migrate:start(core=${gate.core === undefined ? 'closed' : 'open'})`); await Promise.resolve(); beforeMigrationEnds?.(); log.push('migrate:end') },
    close: async () => { log.push('facade:close') },
  }
}

test('迁移完成之后才开门（迁移期间 Remote 仍答 not_ready）', async () => {
  const gate = new CoreGate()
  const log: string[] = []
  const created = facadeOf(log, gate)
  assert.equal(await migrateThenOpen(gate, created), true)
  assert.deepEqual(log, ['migrate:start(core=closed)', 'migrate:end'], '迁移开始时门还没开，结束后才开')
  assert.ok(gate.core !== undefined, '迁移后门已开')
})

test('迁移途中关停：不开门、收掉 facade', async () => {
  const gate = new CoreGate()
  const log: string[] = []
  const created = facadeOf(log, gate, () => { gate.close() })
  assert.equal(await migrateThenOpen(gate, created), false)
  assert.deepEqual(log, ['migrate:start(core=closed)', 'migrate:end', 'facade:close'])
  assert.equal(gate.core, undefined)
})

test('迁移前已关停：不迁移、不开门、收掉 facade', async () => {
  const gate = new CoreGate()
  gate.close()
  const log: string[] = []
  assert.equal(await migrateThenOpen(gate, facadeOf(log, gate)), false)
  assert.deepEqual(log, ['facade:close'])
})
