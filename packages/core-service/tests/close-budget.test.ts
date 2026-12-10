/**
 * F033-CODE-012（FR-010）/ CODE-030（FR-012）：关闭预算一致——core-storage 等 Core 归还租约的上限必须长于 Core 收尾的最长时间，
 * 否则存储先关、Core 的收尾写入撞上「store is not open」；同时整个插件关闭不超过 FR-012 的 3 秒。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { LEASE_WAIT_MS } from '@qiaozhi/orkest-core-storage'

import { CORE_CLOSE_BUDGET_MS } from '../src/close-budget.ts'

test('存储租约等待上限 > Core 收尾最长时间，且留出余量守住 FR-012 的 3 秒', () => {
  assert.ok(LEASE_WAIT_MS > CORE_CLOSE_BUDGET_MS, `${LEASE_WAIT_MS} > ${CORE_CLOSE_BUDGET_MS}`)
  assert.ok(LEASE_WAIT_MS <= 2500, `${LEASE_WAIT_MS} ≤ 2500（之后还要关存储、放锁，合计不超过 3 秒）`)
})
