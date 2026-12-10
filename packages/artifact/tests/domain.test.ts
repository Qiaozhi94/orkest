/**
 * F015 T020（DR-005）：`@qiaozhi/orkest-artifact` 的插件骨架、capability 登记与自有 domain。
 *
 * - domain 逻辑名 `orkest-artifact`、落盘单元 `orkest_artifact`、表名锁死（改名 = 历史记录静默读不到）；
 * - Artifact id 由（任务, 路径）确定性派生（`art_` + sha256(task_id + '\0' + path) 前 20 位），revision 键路径安全；
 * - 先校验再写（与 #11 同理：上游 domain `put` 不校验 schema，坏值照样落盘、重启后被挪走）；
 * - 激活即登记 capability 描述符并上报贡献结果；卸载只关域句柄，数据留在介质上（FR-012）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'

import * as plugin from '../src/index.ts'
import {
  ARTIFACT_DOMAIN, ARTIFACT_TABLES, ARTIFACT_UNIT, artifactIdOf, artifactRecordSchemas, idempotencyKeyOf, revisionKeyOf, unregisteredKeyOf,
} from '../src/schema.ts'
import type { ArtifactRecord, RevisionRecord } from '../src/schema.ts'
import { createArtifactStore } from '../src/store.ts'
import { FakeCapabilities, FakeFacets, FakeOutputs, FakeWorkspace } from './support/fakes.ts'
import { bootRealDomain, tempDir } from './support/real-domain.ts'

const SHA = 'a'.repeat(64)

function artifact(over: Partial<ArtifactRecord> = {}): ArtifactRecord {
  return {
    id: artifactIdOf('tsk_1', 'docs/plan.md'), task_id: 'tsk_1', source_path: 'docs/plan.md', title: 'plan.md', kind: 'file',
    current_revision: 1, state: 'active', created_at: '2026-10-09T00:00:00.000Z', updated_at: '2026-10-09T00:00:00.000Z', ...over,
  }
}

function revision(over: Partial<RevisionRecord> = {}): RevisionRecord {
  return {
    artifact_id: artifactIdOf('tsk_1', 'docs/plan.md'), rev: 1, task_id: 'tsk_1', path: 'docs/plan.md', title: 'plan.md', sha256: SHA, bytes: 3,
    attachment_ref: { attachmentId: `sha256:${SHA}`, name: 'plan.md', bytes: 3 }, execution_id: 'exe_1', dispatch_id: 'dsp_1',
    before_tree: 'b'.repeat(40), after_tree: 'c'.repeat(40), source: 'member_declared', content_origin: 'snapshot', snapshot_quality: 'ok',
    idempotency_key: idempotencyKeyOf('exe_1', 'docs/plan.md'), created_at: '2026-10-09T00:00:01.000Z', ...over,
  }
}

test('domain 名、落盘单元与表名锁死；Artifact id 确定性派生、记录键路径安全', () => {
  assert.equal(ARTIFACT_DOMAIN, 'orkest-artifact')
  assert.equal(ARTIFACT_UNIT, 'orkest_artifact')
  assert.deepEqual(ARTIFACT_TABLES, { artifacts: 'artifacts', revisions: 'revisions', unregistered: 'unregistered' })
  assert.deepEqual(Object.keys(artifactRecordSchemas).sort(), ['artifacts', 'revisions', 'unregistered'])
  const expected = `art_${createHash('sha256').update('tsk_1\0docs/plan.md').digest('hex').slice(0, 20)}`
  assert.equal(artifactIdOf('tsk_1', 'docs/plan.md'), expected)
  assert.notEqual(artifactIdOf('tsk_2', 'docs/plan.md'), expected, '不同任务同一路径是不同 Artifact')
  assert.equal(idempotencyKeyOf('exe_1', 'docs/plan.md'), 'exe_1:docs/plan.md')
  const safe = /^[A-Za-z0-9_-]+$/u
  assert.match(revisionKeyOf(expected, 12), safe)
  assert.notEqual(revisionKeyOf(expected, 1), revisionKeyOf(expected, 11))
  assert.match(unregisteredKeyOf('exe_1:docs/a b/../c.md'), safe)
})

test('先校验再写：合法记录落盘、重启后读回；坏记录在 put 之前被拒、介质上没有它', async () => {
  const dir = await tempDir('orkest-artifact-domain-')
  try {
    let domain = await bootRealDomain(dir.path)
    let store = createArtifactStore(domain.facility)
    await store.open()
    await store.put('revisions', revision())
    await store.put('artifacts', artifact())
    await assert.rejects(store.put('revisions', revision({ rev: 0 })), /rev/u)
    await assert.rejects(store.put('revisions', revision({ attachment_ref: { attachmentId: SHA, name: 'plan.md', bytes: 3 } })), /attachmentId/u)
    await assert.rejects(store.put('artifacts', artifact({ state: 'gone' as never })), /state/u)
    await assert.rejects(store.put('artifacts', { ...artifact(), task_id: undefined } as never), /task_id/u)
    await store.close()
    await domain.dispose()

    domain = await bootRealDomain(dir.path)
    store = createArtifactStore(domain.facility)
    await store.open()
    assert.deepEqual(store.artifact(artifact().id), artifact())
    assert.deepEqual(store.revision(artifact().id, 1), revision())
    assert.equal(store.revisions(artifact().id).length, 1, '被拒的 rev 0 没有落盘')
    assert.deepEqual(store.revisionByKey(idempotencyKeyOf('exe_1', 'docs/plan.md')), revision())
    const files = await readdir(join(dir.path, ARTIFACT_UNIT, 'revisions'))
    assert.deepEqual(files, [`${revisionKeyOf(artifact().id, 1)}.json`])
    await store.close()
    await domain.dispose()
  } finally { await dir.cleanup() }
})

test('关闭后读写结构化失败（不静默返回空）；close 只关句柄、不删数据', async () => {
  const dir = await tempDir('orkest-artifact-domain-')
  try {
    const domain = await bootRealDomain(dir.path)
    const store = createArtifactStore(domain.facility)
    assert.throws(() => store.artifacts(), /not open/u)
    await store.open()
    await store.put('artifacts', artifact())
    await store.close()
    assert.throws(() => store.artifact(artifact().id), /not open/u)
    await store.open()
    assert.equal(store.artifacts().length, 1)
    await store.close()
    await domain.dispose()
  } finally { await dir.cleanup() }
})

/** 在真实存储上挂插件（其余服务用替身）。 */
async function mount(root: string) {
  const domain = await bootRealDomain(root)
  const caps = new FakeCapabilities()
  const services: Record<string, unknown> = {
    orkestCapabilities: caps, orkestOutputs: new FakeOutputs(), orkestFacets: new FakeFacets(), orkestWorkspace: new FakeWorkspace(),
    attachments: { saveFileStream: () => Promise.reject(new Error('unused')), readFileStream: () => { throw new Error('unused') } },
  }
  for (const [name, value] of Object.entries(services)) { domain.ctx.provide(name); domain.ctx.set(name, value) }
  const fork = domain.ctx.plugin(plugin as never, {} as never)
  for (let i = 0; i < 200 && caps.reports.size < 3; i++) await new Promise(r => setTimeout(r, 10))
  return { domain, caps, fork: fork as unknown as { dispose(): Promise<void> } }
}

test('激活：登记 capability 描述符（owner_package、契约版本、三项贡献）并上报贡献结果；inject 齐全', async () => {
  assert.equal(plugin.name, 'orkest-artifact')
  assert.deepEqual([...plugin.inject].sort(), ['attachments', 'orkestCapabilities', 'orkestFacets', 'orkestOutputs', 'orkestWorkspace', 'storageDomain'])
  const dir = await tempDir('orkest-artifact-plugin-')
  try {
    const { domain, caps } = await mount(dir.path)
    assert.equal(caps.registered.length, 1)
    const d = caps.registered[0]
    assert.equal(d?.id, 'artifact')
    assert.equal(d?.owner_package, '@qiaozhi/orkest-artifact')
    assert.equal(d?.contract_version, PLUGIN_CAPABILITY_CONTRACT_VERSION)
    assert.deepEqual(d?.contributions, [
      { name: 'resources', kind: 'task.view', required: true },
      { name: 'artifact', kind: 'output.kind', required: true },
      { name: 'artifact.count', kind: 'task.facet', required: false },
    ])
    assert.deepEqual(Object.fromEntries(caps.reports), { resources: { ok: true }, artifact: { ok: true }, 'artifact.count': { ok: true } })
    await domain.dispose()
  } finally { await dir.cleanup() }
})

test('卸载插件：域句柄关闭、数据留在介质上，重新挂载后照常读到', async () => {
  const dir = await tempDir('orkest-artifact-plugin-')
  try {
    let m = await mount(dir.path)
    const writer = createArtifactStore(m.domain.facility)
    // 插件持有同一 domain：另开一个 store 会撞「名字已被占用」，故只在插件卸载后写入、再挂载核对。
    await m.fork.dispose()
    await writer.open()
    await writer.put('artifacts', artifact())
    await writer.close()
    await m.domain.dispose()
    m = await mount(dir.path)
    const reader = createArtifactStore(m.domain.facility)
    await m.fork.dispose()
    await reader.open()
    assert.equal(reader.artifacts().length, 1)
    await reader.close()
    await m.domain.dispose()
  } finally { await dir.cleanup() }
})
