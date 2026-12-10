/**
 * F016 T018（`DR-001`, `FR-013`）：`@qiaozhi/orkest-evidence` 的插件骨架、capability 登记与自有 domain。
 *
 * - domain 逻辑名 `orkest-evidence`、落盘单元 `orkest_evidence`、表名锁死（改名 = 历史记录静默读不到）；
 * - 确定性 id（#8 同取向）、记录键路径安全（复合键先哈希）；
 * - 先校验再写（#11 同理：上游 domain `put` 不校验 schema，坏值照样落盘、重启后被挪走）；
 * - 激活即登记 capability 描述符（owner_package、`viewKey: 'acceptance'`）并上报视图贡献；卸载只关域句柄，数据留在介质上。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { KNOWN_PLUGIN_CAPABILITIES, PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { PluginCapabilityDescriptor, PluginCapabilityRegistration, PluginContributionResult } from '@qiaozhi/orkest-contracts'

import * as plugin from '../src/index.ts'
import { EVIDENCE_DOMAIN, EVIDENCE_TABLES, EVIDENCE_UNIT, claimRevisionKeyOf, evidenceIdOf, evidenceRecordSchemas, seenMarkKeyOf } from '../src/schema.ts'
import type { ClaimRecord, ClaimRevisionRecord, FindingRecord } from '../src/schema.ts'
import { createEvidenceStore } from '../src/store.ts'
import { bootRealDomain, tempDir } from './support/real-domain.ts'

const AT = '2026-10-09T00:00:00.000Z'
const CLAIM = evidenceIdOf('clm', 'tsk_1', 'req-1')

const claim = (over: Partial<ClaimRecord> = {}): ClaimRecord => ({ id: CLAIM, task_id: 'tsk_1', order: 0, current_rev: 1, state: 'active', created_at: AT, ...over })
const revision = (over: Partial<ClaimRevisionRecord> = {}): ClaimRevisionRecord => ({ claim_id: CLAIM, task_id: 'tsk_1', rev: 1, text: '登录失败三次锁定账号', kind: 'create', origin: 'user', approved_at: AT, ...over })
const finding = (over: Partial<FindingRecord> = {}): FindingRecord => ({
  id: evidenceIdOf('fnd', 'exe_1', 'k'), task_id: 'tsk_1', author: 'dispatch:dsp_1', severity: 'major', body: '并发下计数丢失',
  anchor: { kind: 'lines', artifact: 'artifact:art_0123456789abcdef0123@2', path: 'src/a.ts', lines: { side: 'new', start: 3, end: 5 } },
  idempotency_key: 'exe_1:abc', created_at: AT, ...over,
})

test('domain 名、落盘单元与表名锁死；确定性 id；记录键路径安全', () => {
  assert.equal(EVIDENCE_DOMAIN, 'orkest-evidence')
  assert.equal(EVIDENCE_UNIT, 'orkest_evidence')
  assert.deepEqual(Object.values(EVIDENCE_TABLES), ['claims', 'claim_revisions', 'claim_proposals', 'arguments', 'evidence_links', 'findings', 'finding_events', 'command_checks', 'acceptances', 'seen_marks'])
  assert.deepEqual(Object.keys(evidenceRecordSchemas).sort(), Object.keys(EVIDENCE_TABLES).sort())
  assert.equal(evidenceIdOf('clm', 'tsk_1', 'req-1'), CLAIM, '同一来源同一 id')
  assert.notEqual(evidenceIdOf('clm', 'tsk_1', 'req-2'), CLAIM)
  assert.match(CLAIM, /^clm_[0-9a-f]{24}$/u)
  const safe = /^[A-Za-z0-9_-]+$/u
  assert.match(claimRevisionKeyOf(CLAIM, 12), safe)
  assert.notEqual(claimRevisionKeyOf(CLAIM, 1), claimRevisionKeyOf(CLAIM, 11))
  assert.match(seenMarkKeyOf('tsk_1', 'user:a b/c'), safe)
})

test('先校验再写：合法记录落盘、重启后读回；坏记录在 put 之前被拒、介质上没有它', async () => {
  const dir = await tempDir('orkest-evidence-domain-')
  try {
    let domain = await bootRealDomain(dir.path)
    let store = createEvidenceStore(domain.facility)
    await store.open()
    await store.put('claim_revisions', revision())
    await store.put('claims', claim())
    await store.put('findings', finding())
    await assert.rejects(store.put('claim_revisions', revision({ rev: 0 })), /rev/u)
    await assert.rejects(store.put('claims', claim({ state: 'gone' as never })), /state/u)
    await assert.rejects(store.put('findings', finding({ anchor: { kind: 'hunk', artifact: 'artifact:x', path: 'a', hunkHash: 'zz', lines: { side: 'new', start: 1, end: 1 } } as never })), /anchor/u)
    await assert.rejects(store.put('findings', finding({ author: 'member' as never })), /author/u)
    await store.close()
    await domain.dispose()

    domain = await bootRealDomain(dir.path)
    store = createEvidenceStore(domain.facility)
    await store.open()
    assert.deepEqual(store.get('claims', CLAIM), claim())
    assert.deepEqual(store.get('claim_revisions', claimRevisionKeyOf(CLAIM, 1)), revision())
    assert.deepEqual(store.list('findings'), [finding()])
    assert.deepEqual(await readdir(join(dir.path, EVIDENCE_UNIT, 'claim_revisions')), [`${claimRevisionKeyOf(CLAIM, 1)}.json`], '被拒的 rev 0 没有落盘')
    await store.close()
    await domain.dispose()
  } finally { await dir.cleanup() }
})

test('关闭后读写结构化失败（不静默返回空）；close 只关句柄、不删数据', async () => {
  const dir = await tempDir('orkest-evidence-domain-')
  try {
    const domain = await bootRealDomain(dir.path)
    const store = createEvidenceStore(domain.facility)
    assert.throws(() => store.list('claims'), /not open/u)
    await store.open()
    await store.put('claims', claim())
    await store.close()
    assert.throws(() => store.get('claims', CLAIM), /not open/u)
    await store.open()
    assert.equal(store.list('claims').length, 1)
    await store.close()
    await domain.dispose()
  } finally { await dir.cleanup() }
})

class FakeCapabilities {
  readonly registered: PluginCapabilityDescriptor[] = []
  readonly reports = new Map<string, PluginContributionResult>()
  register(descriptor: PluginCapabilityDescriptor): PluginCapabilityRegistration {
    this.registered.push(descriptor)
    return { ok: true, capabilityId: descriptor.id, reportContribution: (name, result) => { this.reports.set(name, result) } }
  }
}

test('激活：登记 capability 描述符（owner 与目录项一致、视图贡献名 = viewKey）并上报视图贡献；卸载后数据仍在', async () => {
  assert.equal(plugin.name, 'orkest-evidence')
  // T030：任务头动作与验收进度 facet 经 Core 的 orkestActions / orkestFacets。
  assert.deepEqual([...plugin.inject].sort(), ['orkestActions', 'orkestCapabilities', 'orkestCapabilityApi', 'orkestFacets', 'orkestPolicies', 'storageDomain'])
  const dir = await tempDir('orkest-evidence-domain-')
  try {
    const domain = await bootRealDomain(dir.path)
    const caps = new FakeCapabilities()
    const services: Record<string, unknown> = { orkestCapabilities: caps, orkestCapabilityApi: {}, orkestPolicies: { register: () => () => {} }, orkestActions: { register: () => () => {} }, orkestFacets: { upsert: async () => ({}) }, }
    for (const [name, value] of Object.entries(services)) { domain.ctx.provide(name); domain.ctx.set(name, value) }
    const fork = domain.ctx.plugin(plugin as never, {} as never) as unknown as { dispose(): Promise<void> }
    for (let i = 0; i < 200 && !caps.reports.has('acceptance'); i++) await new Promise(r => setTimeout(r, 10))
    const [desc] = caps.registered
    const known = KNOWN_PLUGIN_CAPABILITIES.find(c => c.id === 'evidence')
    assert.deepEqual([desc?.id, desc?.owner_package, desc?.contract_version], ['evidence', known?.package, PLUGIN_CAPABILITY_CONTRACT_VERSION])
    assert.ok(desc?.contributions.some(c => c.kind === 'task.view' && c.name === known?.viewKey && c.required))
    assert.deepEqual(caps.reports.get('acceptance'), { ok: true })
    await fork.dispose()
    const again = createEvidenceStore(domain.facility)
    await again.open()
    assert.deepEqual(again.list('claims'), [], '卸载不报错、域可重开（本用例未写数据）')
    await again.close()
    await domain.dispose()
  } finally { await dir.cleanup() }
})
