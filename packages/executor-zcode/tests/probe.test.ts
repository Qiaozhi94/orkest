/**
 * F008 FR-010 / AC-009 —— 登录态与用量探测：
 * 只读探测进程不设私有库、不建会话、只发 `workspace/readState` 与 `usage/stats`；模型目录为空 → `not_signed_in`
 * 「zcode 未配置可用模型」；读取失败 → 目录未知（不判离线）；探测不改用户配置（哈希不变）；额度不可读（`rate_limits` 口径）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CLI_DEFAULT_MODEL } from '@qiaozhi/orkest-contracts'

import { RATE_LIMITS_NOTE, modelStateOf } from '../src/probe.ts'
import { harness } from './support/harness.ts'

const READ_STATE = {
  modelCatalog: { available: [{ label: 'GLM-5.2', ref: { modelId: 'glm-5.2', providerId: 'bigmodel' } }] },
  settings: { mode: { current: 'build' }, model: { current: { modelId: 'glm-5.2', providerId: 'bigmodel' } }, permission: { mode: 'build' }, thoughtLevel: { available: [{ label: 'max', value: 'max' }, { label: 'nothink', value: 'nothink' }], current: 'nothink', defaultLevel: 'max' } },
}

function homeWithConfig(): { home: string; config: string } {
  const home = mkdtempSync(join(tmpdir(), 'orkest-zcode-probe-'))
  mkdirSync(join(home, '.zcode', 'cli'), { recursive: true })
  const config = join(home, '.zcode', 'cli', 'config.json')
  writeFileSync(config, JSON.stringify({ model: { main: 'glm-5.2' }, permission: { allowedTools: [] } }))
  return { home, config }
}

test('只读探测进程：不设私有库、不建会话，只发 readState 与 usage/stats；登录态 signed_in、额度口径不可读', async () => {
  const { home, config } = homeWithConfig()
  const hash = (): string => createHash('sha256').update(readFileSync(config)).digest('hex')
  const before = hash()
  const h = harness({ home })
  h.runner.onSpawn = proc => { proc.handlers.set('workspace/readState', () => READ_STATE); proc.handlers.set('usage/stats', () => ({ summary: { totalTokens: 1 } })) }
  const probe = await h.adapter.probe()
  const info = await h.adapter.runtimeInfo(probe)
  assert.equal(probe.state, 'online')
  assert.equal(h.runner.spawns.length, 1)
  const spawned = h.runner.spawns[0]
  assert.ok(spawned !== undefined)
  assert.equal(spawned.env?.['ZCODE_SESSION_DB_PATH'], undefined, '只读探测进程读用户默认库，不设私有库')
  assert.deepEqual(spawned.proc.written.filter(m => m.method !== undefined).map(m => m.method), ['workspace/readState', 'usage/stats'])
  assert.ok(spawned.proc.exited, '探测完即回收')
  assert.deepEqual(info.auth, { mode: 'cli_login', state: 'signed_in' })
  assert.equal(info.rateLimitsNote, RATE_LIMITS_NOTE)
  assert.equal(info.rateLimits, undefined)
  assert.deepEqual(info.availableModels, [CLI_DEFAULT_MODEL])
  assert.equal(hash(), before, '探测不改用户配置')
})

test('模型目录为空 → not_signed_in「zcode 未配置可用模型」，执行器不可用', async () => {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('workspace/readState', () => ({ modelCatalog: { available: [] }, settings: {} })) }
  const probe = await h.adapter.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^not_signed_in：zcode 未配置可用模型/u)
  const info = await h.adapter.runtimeInfo(probe)
  assert.equal(info.state, 'offline')
  // 拉起即按离线分类拒绝。
  await assert.rejects(h.adapter.open({ executionId: 'e', workspace: '/tmp/ws', prompt: 'x' }), (e: unknown) => (e as { code?: string }).code === 'not_signed_in')
})

test('readState 失败 / 超时：目录未知（不判离线、不臆造组合）', async () => {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('workspace/readState', () => ({ error: { code: -32000, message: 'boom' } })) }
  const probe = await h.adapter.probe()
  assert.equal(probe.state, 'online')
  const info = await h.adapter.runtimeInfo(probe)
  assert.equal(info.catalog?.state, 'unknown')
  assert.match(info.catalog?.state === 'unknown' ? info.catalog.reason ?? '' : '', /读取 zcode 模型目录失败/u)
  assert.equal(info.availableModels, undefined)
})

test('readState → 模型结论：当前默认模型、显示名、档位与默认档', () => {
  assert.deepEqual(modelStateOf(READ_STATE), { catalogSize: 1, currentModel: 'glm-5.2', currentLabel: 'GLM-5.2', efforts: ['max', 'nothink'], defaultEffort: 'max' })
  assert.deepEqual(modelStateOf({}), { catalogSize: 0, efforts: [] })
})
