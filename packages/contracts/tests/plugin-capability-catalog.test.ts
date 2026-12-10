/**
 * F009 T005 — 插件能力目录与契约（spec IR-005 / FR-010 / AC-006）。
 *
 * - 目录 v0.1 恰好两项（Evidence / Artifact），id、包名、viewKey 各自唯一；
 * - 原因码与六态是闭集合，且与执行器能力位 `CAPABILITY_IDS` 不共名（Round 2 DOC-029）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  CAPABILITY_IDS, KNOWN_PLUGIN_CAPABILITIES, PLUGIN_CAPABILITY_CONTRACT_VERSION, PLUGIN_CAPABILITY_REASONS, PLUGIN_CAPABILITY_STATES,
  PLUGIN_CONTRIBUTION_KINDS,
} from '../src/index.ts'

test('目录恰好两项：Evidence（验收）与 Artifact（资源），id / 包名 / viewKey 唯一', () => {
  assert.deepEqual(KNOWN_PLUGIN_CAPABILITIES.map(c => [c.id, c.package, c.viewKey, c.tab]), [
    ['evidence', '@qiaozhi/orkest-evidence', 'acceptance', '验收'],
    ['artifact', '@qiaozhi/orkest-artifact', 'resources', '资源'],
  ])
  for (const field of ['id', 'package', 'viewKey'] as const) {
    assert.equal(new Set(KNOWN_PLUGIN_CAPABILITIES.map(c => c[field])).size, KNOWN_PLUGIN_CAPABILITIES.length, field)
  }
  for (const c of KNOWN_PLUGIN_CAPABILITIES) assert.ok(c.installHint.includes('未安装'), c.id)
})

test('六态与 system-design §5.3 一致；契约版本为正整数', () => {
  assert.deepEqual([...PLUGIN_CAPABILITY_STATES], ['absent', 'available', 'degraded', 'blocked', 'failed', 'incompatible'])
  assert.ok(Number.isInteger(PLUGIN_CAPABILITY_CONTRACT_VERSION) && PLUGIN_CAPABILITY_CONTRACT_VERSION > 0)
})

test('原因码闭集合覆盖判定表与两条页面规则，无重复', () => {
  assert.equal(new Set(PLUGIN_CAPABILITY_REASONS).size, PLUGIN_CAPABILITY_REASONS.length)
  for (const r of ['not_installed', 'duplicate_entry', 'disabled', 'transitioning', 'load_failed', 'waiting_dependency', 'not_registered',
    'contract_mismatch', 'required_contribution_failed', 'optional_contribution_failed', 'view_missing', 'render_failed']) {
    assert.ok((PLUGIN_CAPABILITY_REASONS as readonly string[]).includes(r), r)
  }
})

test('贡献种类即 architecture §6.1 的五个插件贡献点；与执行器能力位不共名', () => {
  assert.deepEqual([...PLUGIN_CONTRIBUTION_KINDS], ['task.view', 'task.facet', 'task.action', 'dispatch.policy', 'output.kind'])
  const execBits = new Set<string>(CAPABILITY_IDS)
  for (const name of [...PLUGIN_CAPABILITY_REASONS, ...PLUGIN_CAPABILITY_STATES]) assert.equal(execBits.has(name), false, name)
})
