/**
 * F044 T005（IR-002 / NFR-005 / AC-012；design §8「契约快照同步到 orkest-go」）—— orkest-go 解码用的契约快照。
 *
 * - 形状：`contract-schema.ts` 用 TypeScript 类型检查器从源码类型导出 JSON Schema（必填 / 可选 / 枚举全集都取自源码，不手抄），
 *   入库 `tests/fixtures/mobile-contract/schema.json`；含客户端调用的参数形状 `params.<服务>.<方法>`（IR-002）。
 * - 样例：`mobile-contract-scenario.ts` 在真实门面（`createCoreFacade`）上跑固定种子的剧情，各方法返回值原样收下，
 *   逐个按 schema 严格解码通过，并附「必失败变体」（删必填 / 换未知枚举）——入库 `contracts/<契约>.json`。
 * - 与入库快照**逐字节**比对：字段、枚举、样例任何变化即红。
 *
 * 重新生成（改了契约之后；跑两次第二次应无 diff）：
 *   ORKEST_UPDATE_CONTRACT=1 node --test packages/core-service/tests/mobile-contract.test.ts packages/core-ui/tests/mobile-contract-web.test.ts
 * 然后在 orkest-go 跑 `tool/sync_contract.sh <本仓 commit>` 与 `flutter test`（README 同目录）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { homedir, hostname, tmpdir } from 'node:os'
import { join } from 'node:path'

import { APPROVAL_TIERS } from '@qiaozhi/orkest-core-domain'

import type { ActionInboxEntry, ApprovalCardInfo, CoreFacts, ExecutionStreamItem, RoomFollowFrame, RoomPage, RoomView, TaskListRow } from '../src/types.ts'
import type { OrkestDispatchRemote, OrkestProjectionRemote } from '../src/remote.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { REPO_ROOT, contractSchemaOf } from './support/contract-schema.ts'
import type { Schema } from './support/contract-schema.ts'
import { FIXTURE_DIR, UNKNOWN_ENUM, compareSnapshot, diffAgainstStored, mutate, mutationsOf, schemaErrors, serialize } from './support/contract-snapshot.ts'
import { CONTRACT_IMPORTS, PARAM_CONTRACTS, RETURN_CONTRACTS, VALUE_CONTRACTS } from './support/mobile-contract-types.ts'
import { contractSamples } from './support/mobile-contract-scenario.ts'

// 编译期：有公开名的契约类型与门面方法的返回值是同一个类型（`npm run typecheck` 守住，改了一边另一边不跟即红）。
type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends (<G>() => G extends B ? 1 : 2) ? true : false
type Ok<F extends (...args: never[]) => unknown> = Exclude<Awaited<ReturnType<F>>, Rejection>
type Item<F> = F extends (...args: never[]) => AsyncIterable<infer I> ? I : never
const facadeTypes: [
  Equal<Ok<OrkestProjectionRemote['actionInbox']>, readonly ActionInboxEntry[]>,
  Equal<Ok<OrkestDispatchRemote['approvalCardInfo']>, ApprovalCardInfo>,
  Equal<Ok<OrkestProjectionRemote['taskList']>, readonly TaskListRow[]>,
  Equal<Item<OrkestProjectionRemote['watchRoom']>, RoomView>,
  Equal<Item<OrkestProjectionRemote['followRoom']>, RoomFollowFrame>,
  Equal<Ok<OrkestProjectionRemote['roomPage']>, RoomPage>,
  Equal<Item<OrkestProjectionRemote['executionEvents']>, ExecutionStreamItem>,
  Equal<Ok<OrkestProjectionRemote['coreFacts']>, CoreFacts>,
] = [true, true, true, true, true, true, true, true]

const schema = contractSchemaOf(join(REPO_ROOT, 'packages/core-service/tests'), CONTRACT_IMPORTS, [...VALUE_CONTRACTS, ...PARAM_CONTRACTS, ...RETURN_CONTRACTS])
const samples = await contractSamples()
const ref = (name: string): Schema => ({ $ref: `#/$defs/${name}` })
const defOf = (name: string): Schema => (schema.$defs as Record<string, Schema>)[name]!

/** 一个契约的样例文件（README「contracts/<契约>.json」）。 */
function contractFile(name: string, producer: string): unknown {
  const list = samples[name] ?? []
  return {
    contract: name,
    schema: `../schema.json#/$defs/${name}`,
    producer,
    samples: list.map(s => ({ label: s.label, value: s.value, mutations: mutationsOf(s.value, ref(name), schema) })),
  }
}

test('编译期断言：契约类型 = 门面方法返回值', () => { assert.ok(facadeTypes.every(Boolean)) })

test('schema.json：由源码类型导出，与入库快照逐字节一致', () => {
  assert.deepEqual(compareSnapshot('schema.json', schema), [])
})

test('F044：外屏停止的参数和派工回执纳入移动契约', () => {
  const input = defOf('params.orkestDispatch.stop')
  const result = defOf('returns.orkestDispatch.stop')
  assert.ok(input)
  assert.ok(result)
  assert.deepEqual(schemaErrors({ dispatchId: 'dsp_fixture' }, input, schema), [])
  assert.notDeepEqual(schemaErrors({}, input, schema), [])
  const room = samples.RoomView?.find(sample => sample.value !== undefined)?.value as { dispatches: Record<string, unknown>[] }
  const dispatch = room.dispatches[0]!
  assert.deepEqual(schemaErrors(dispatch, result, schema), [])
  assert.notDeepEqual(schemaErrors({ ...dispatch, state: '__orkest_unknown__' }, result, schema), [])
})

test('每个契约至少一个样例，且样例能按 schema 严格解码（契约快照与投影类型一致，AC-012）', () => {
  for (const c of VALUE_CONTRACTS) {
    const list = samples[c.name] ?? []
    assert.ok(list.length > 0, `${c.name}：剧情没有产出样例`)
    for (const s of list) assert.deepEqual(schemaErrors(s.value, ref(c.name), schema), [], `${c.name}「${s.label}」不符合源码类型`)
  }
  assert.deepEqual(Object.keys(samples).filter(k => !VALUE_CONTRACTS.some(c => c.name === k)), [], '剧情产出了清单外的契约')
})

test('contracts/<契约>.json：样例与必失败变体，与入库快照逐字节一致', () => {
  const diffs = VALUE_CONTRACTS.flatMap(c => compareSnapshot(`contracts/${c.name}.json`, contractFile(c.name, c.producer)))
  assert.deepEqual(diffs, [])
  const stored = readdirSync(join(FIXTURE_DIR, 'contracts')).sort()
  assert.deepEqual(stored, VALUE_CONTRACTS.map(c => `${c.name}.json`).sort(), '目录里不得残留清单外的快照')
})

test('必失败变体有牙：每个契约都有删必填的变体，每条变体都让严格解码失败；含枚举的契约有换未知枚举的变体', () => {
  for (const c of VALUE_CONTRACTS) {
    const file = contractFile(c.name, c.producer) as { samples: { value: unknown; mutations: { dropRequired: string[]; unknownEnum: string[] } }[] }
    assert.ok(file.samples.some(s => s.mutations.dropRequired.length > 0), `${c.name}：没有删必填字段的变体`)
    for (const s of file.samples) {
      for (const p of s.mutations.dropRequired) assert.notDeepEqual(schemaErrors(mutate(s.value, p, { drop: true }), ref(c.name), schema), [], `${c.name} 删 ${p}`)
      for (const p of s.mutations.unknownEnum) assert.notDeepEqual(schemaErrors(mutate(s.value, p, { replacement: UNKNOWN_ENUM }), ref(c.name), schema), [], `${c.name} 换 ${p}`)
    }
  }
  for (const name of ['ActionInboxEntry', 'TaskListRow', 'RoomListRow', 'RoomView', 'RoomFollowFrame', 'RoomPage', 'Rejection', 'StartOptions', 'ProjectGitStatus', 'CoreFacts']) {
    const file = contractFile(name, '') as { samples: { mutations: { unknownEnum: string[] } }[] }
    assert.ok(file.samples.some(s => s.mutations.unknownEnum.length > 0), `${name}：没有换未知枚举的变体`)
  }
})

test('比对有牙（反证）：内存里删掉快照的一个字段、改一个枚举，比对即报差异路径；不改入库文件', () => {
  const file = contractFile('ActionInboxEntry', VALUE_CONTRACTS.find(c => c.name === 'ActionInboxEntry')!.producer) as { samples: { value: Record<string, unknown> }[] }
  const dropped = structuredClone(file)
  delete dropped.samples[0]!.value.summary
  assert.deepEqual(diffAgainstStored('contracts/ActionInboxEntry.json', file), [], '未改动时一致')
  const reported = diffAgainstStored('contracts/ActionInboxEntry.json', dropped)
  assert.ok(reported.some(l => l === '- /samples/0/value/summary'), reported.join('\n'))
  const narrowed = structuredClone(schema) as { $defs: Record<string, { properties: Record<string, { enum: string[] }> }> }
  const removed = narrowed.$defs.CoreFacts!.properties.defaultApprovalTier!.enum.pop()
  const schemaDiff = diffAgainstStored('schema.json', narrowed)
  assert.ok(schemaDiff.some(l => l.includes(' /$defs/CoreFacts/properties/defaultApprovalTier/enum/')), schemaDiff.join('\n'))
  assert.notDeepEqual(schemaErrors({ ...(samples.CoreFacts![0]!.value as object), defaultApprovalTier: removed }, ref('CoreFacts'), narrowed as unknown as Schema), [], '窄了的枚举解码失败')
})

test('形状取自源码：枚举全集等于源码常量（不手抄）；可选字段不进 required；Record<string, never> 不许带字段', () => {
  const tier = (defOf('CoreFacts').properties as Record<string, { enum: string[] }>).defaultApprovalTier!.enum
  assert.deepEqual(tier, [...APPROVAL_TIERS].sort())
  const facts = defOf('CoreFacts') as { required: string[]; properties: Record<string, unknown> }
  assert.deepEqual(facts.required, ['build', 'defaultApprovalTier', 'keyPrefix', 'workspace'])
  assert.ok('dataRoot' in facts.properties && !facts.required.includes('dataRoot'))
  assert.deepEqual(defOf('params.orkestProjection.coreFacts'), { title: 'params.orkestProjection.coreFacts', type: 'object', additionalProperties: false })
  assert.notDeepEqual(schemaErrors({ extra: 1 }, defOf('params.orkestProjection.coreFacts'), schema), [])
  const inline = contractSchemaOf(join(REPO_ROOT, 'packages/core-service/tests'), '', [{ name: 'Probe', type: "{ a: 'y' | 'x'; b?: number; c: string | null; d: readonly boolean[] }" }])
  assert.deepEqual((inline.$defs as Record<string, Schema>).Probe, {
    title: 'Probe', type: 'object',
    properties: { a: { enum: ['x', 'y'] }, b: { type: 'number' }, c: { anyOf: [{ type: 'string' }, { type: 'null' }] }, d: { type: 'array', items: { type: 'boolean' } } },
    required: ['a', 'c', 'd'],
  })
})

test('F044 T046：CoreFacts 的可选 profileDir（F046 T022）——样例带与不带各一个，schema 里可选、是字符串', () => {
  const list = (samples.CoreFacts ?? []).map(s => s.value as CoreFacts)
  assert.ok(list.some(v => v.profileDir === undefined), '有不带 profileDir 的样例（Core 读不到 profile 目录）')
  assert.ok(list.some(v => typeof v.profileDir === 'string' && v.profileDir.startsWith('/fixture/')), '有带 profileDir 的样例（假路径）')
  const facts = defOf('CoreFacts') as { required: string[]; properties: Record<string, unknown> }
  assert.deepEqual(facts.properties.profileDir, { type: 'string' })
  assert.equal(facts.required.includes('profileDir'), false)
})

test('夹具只含假数据：不含本机临时目录、主目录、主机名或仓库绝对路径', () => {
  // mutations 存的是字段的 JSON Pointer，路径片段可能恰好与机器路径同名。
  const text = [serialize(schema), serialize(samples)].join('')
  for (const real of [tmpdir(), homedir(), REPO_ROOT, `"${hostname()}"`]) assert.equal(text.includes(real), false, `夹具里出现了本机值：${real}`)
  assert.equal(readFileSync(join(FIXTURE_DIR, 'README.md'), 'utf8').includes(UNKNOWN_ENUM), true, 'README 写明换未知枚举用的值')
})
