/**
 * F016 T024（`FR-006`, `TR-003`, `AC-006`；design §3 `findings` / `finding_events`、§5 `evidence` 处理第 1–2 步）。
 *
 * - 成员 Finding：锚点由解析器给（T023），幂等键 `<execution_id>:<sha256(原始 artifact / path / lines / body 的规范 JSON) 前 32 位>`——
 *   同执行重试不重复，取原始字段而非解析后的锚点；关联主张不属于本任务 → 去掉关联并记原因；对象派工取本派工的 subjectDispatchId。
 * - `finding_updates`：acknowledged / fixed / disputed 只收自带着该 Finding 的派工（`findingIds`），否则降为 note；`resolved` 只收自
 *   冷启动检视，否则降为 note；Finding 已关闭后成员回应降为 note；不属于本任务的 Finding 不受理。降级都记原因。
 * - 状态折叠（spec §5）；用户标记已解决 / 驳回（须理由）/ 重新打开；用户操作按请求 id 幂等。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { createClaim } from '../src/claims.ts'
import { foldFinding } from '../src/finding-state.ts'
import { applyFindingUpdates, dismissFinding, findingIdempotencyKeyOf, findingsOf, markFindingResolved, recordMemberFindings, reopenFinding } from '../src/findings.ts'
import type { AnchorResolver, IntakeContext } from '../src/findings.ts'
import { isRejection } from '../src/runtime.ts'
import type { FindingRecord } from '../src/schema.ts'
import { memoryRuntime } from './support/runtime.ts'

const view = (id: string, over: Partial<CapabilityDispatchView> = {}): CapabilityDispatchView => ({
  dispatchId: id, taskId: 'tsk_1', roomId: 'rom_1', state: 'settled', origin: 'user', targetParticipantId: 'p', participantLabel: 'm',
  createdAt: '2026-10-09T08:00:00.000Z', outputRefs: [], ...over,
})
const ctx = (d: CapabilityDispatchView, n = 1): IntakeContext => ({ taskId: 'tsk_1', dispatch: d, executionId: `exe_${d.dispatchId}_${String(n)}`, suggestionId: `hsg_${d.dispatchId}_${String(n)}` })
const linesAnchor: AnchorResolver = async raw => (raw.artifact === undefined
  ? { kind: 'none', reason: 'no_artifact' }
  : { kind: 'lines', artifact: raw.artifact as `artifact:${string}@${number}`, path: raw.path ?? 'src/a.ts', lines: { side: 'new', start: raw.lines?.start ?? 1, end: raw.lines?.end ?? 1 } })

const review = view('dsp_rev', { mode: 'verify', coldStart: true, subjectDispatchId: 'dsp_impl' })

test('成员 Finding：幂等键取原始字段（同执行重试不重复、换执行另记）；锚点来自解析器；跨任务主张去掉关联并记原因', async () => {
  const rt = await memoryRuntime()
  const claim = await createClaim(rt, { taskId: 'tsk_1', text: 'A', requestId: 'r1' })
  const other = await createClaim(rt, { taskId: 'tsk_2', text: 'B', requestId: 'r2' })
  assert.ok(!isRejection(claim) && !isRejection(other))
  const items = [
    { severity: 'major' as const, body: '并发下计数丢失', artifact: 'artifact:art_a@1', path: 'src/a.ts', lines: { start: 3, end: 5 }, claim_id: claim.id },
    { severity: 'minor' as const, body: '命名', claim_id: other.id },
  ]
  const first = await recordMemberFindings(rt, linesAnchor, ctx(review), items)
  assert.equal(first.recorded.length, 2)
  const [a, b] = first.recorded as [FindingRecord, FindingRecord]
  const raw = JSON.stringify({ artifact: 'artifact:art_a@1', body: '并发下计数丢失', lines: { end: 5, start: 3 }, path: 'src/a.ts' })
  assert.equal(a.idempotency_key, `exe_dsp_rev_1:${createHash('sha256').update(raw).digest('hex').slice(0, 32)}`)
  assert.equal(findingIdempotencyKeyOf('exe_dsp_rev_1', items[0] as never), a.idempotency_key)
  assert.deepEqual([a.author, a.subject_dispatch_id, a.claim_id, a.anchor.kind], ['dispatch:dsp_rev', 'dsp_impl', claim.id, 'lines'])
  assert.deepEqual([b.claim_id, b.anchor], [undefined, { kind: 'none', reason: 'no_artifact' }])
  assert.match(b.intake_note ?? '', /主张.*不属于本任务/u)
  // 同一执行重试（解析器这次给了别的锚点）：键取原始字段，不重复。
  const retry = await recordMemberFindings(rt, async () => ({ kind: 'none', reason: 'artifact_unavailable' }), ctx(review), items)
  assert.deepEqual(retry.recorded.map(f => f.id), [a.id, b.id])
  assert.equal(rt.store.list('findings').length, 2)
  await recordMemberFindings(rt, linesAnchor, ctx(review, 2), items.slice(0, 1))
  assert.equal(rt.store.list('findings').length, 3, '另一次执行提交同样内容另记一条（界面提示可能重复，不合并）')
})

async function sentFinding() {
  const rt = await memoryRuntime()
  const { recorded } = await recordMemberFindings(rt, linesAnchor, ctx(review), [{ severity: 'blocking', body: 'x', artifact: 'artifact:art_a@1' }])
  const f = recorded[0] as FindingRecord
  await rt.store.put('finding_events', { id: 'fev_000000000000000000000001', finding_id: f.id, type: 'sent', by: 'dispatch:dsp_fix', idempotency_key: 'sent:dsp_fix', at: rt.now() })
  rt.tick()
  return { rt, f }
}

test('finding_updates：带着它的派工的 acknowledged / fixed 生效；不带它的、非冷启动的 resolved、已关闭后的回应降为 note（记原因）', async () => {
  const { rt, f } = await sentFinding()
  const fixer = view('dsp_fix', { mode: 'rework', findingIds: [f.id] })
  const stranger = view('dsp_x', { mode: 'implement' })
  const nonCold = view('dsp_v2', { mode: 'verify', coldStart: false })
  const cold = view('dsp_v3', { mode: 'verify', coldStart: true })
  const ev1 = await applyFindingUpdates(rt, ctx(stranger), [{ id: f.id, state: 'fixed' }])
  assert.deepEqual(ev1.map(e => e.type), ['note'])
  assert.match(ev1[0]?.note ?? '', /没有带着这条 Finding/u)
  const ev2 = await applyFindingUpdates(rt, ctx(fixer), [{ id: f.id, state: 'fixed', note: '已加锁', revision: 'artifact:art_a@2' }])
  assert.deepEqual([ev2[0]?.type, ev2[0]?.revision_ref], ['fixed', 'artifact:art_a@2'])
  assert.deepEqual(await applyFindingUpdates(rt, ctx(fixer), [{ id: f.id, state: 'fixed', note: '已加锁', revision: 'artifact:art_a@2' }]).then(x => x.map(e => e.id)), ev2.map(e => e.id), '同执行重试不重复')
  rt.tick()
  const ev3 = await applyFindingUpdates(rt, ctx(nonCold), [{ id: f.id, state: 'resolved' }])
  assert.equal(ev3[0]?.type, 'note')
  assert.match(ev3[0]?.note ?? '', /新开会话的检视/u)
  rt.tick()
  assert.equal((await applyFindingUpdates(rt, ctx(cold), [{ id: f.id, state: 'resolved' }]))[0]?.type, 'resolved')
  rt.tick()
  const late = await applyFindingUpdates(rt, ctx(fixer, 2), [{ id: f.id, state: 'disputed', note: '其实没问题' }])
  assert.equal(late[0]?.type, 'note')
  assert.match(late[0]?.note ?? '', /已关闭/u)
  const [folded] = findingsOf(rt, 'tsk_1')
  assert.deepEqual([folded?.folded.state, folded?.folded.fixed?.revisionRef], ['resolved', 'artifact:art_a@2'])
  assert.deepEqual(await applyFindingUpdates(rt, { ...ctx(fixer), taskId: 'tsk_2' }, [{ id: f.id, state: 'acknowledged' }]), [], '不属于本任务的 Finding 不受理')
})

test('disputed：状态不变、标记需要处理；用户驳回须理由、重新打开回到 acknowledged；用户操作按请求 id 幂等', async () => {
  const { rt, f } = await sentFinding()
  const fixer = view('dsp_fix', { mode: 'rework', findingIds: [f.id] })
  await applyFindingUpdates(rt, ctx(fixer), [{ id: f.id, state: 'disputed', note: '这是设计如此' }])
  let [x] = findingsOf(rt, 'tsk_1')
  assert.deepEqual([x?.folded.state, x?.folded.disputed], ['sent', true])
  assert.ok(isRejection(await dismissFinding(rt, { findingId: f.id, reason: ' ', requestId: 'u1' })))
  rt.tick()
  const d1 = await dismissFinding(rt, { findingId: f.id, reason: '确认是设计如此', requestId: 'u1' })
  const d2 = await dismissFinding(rt, { findingId: f.id, reason: '确认是设计如此', requestId: 'u1' })
  assert.ok(!isRejection(d1) && !isRejection(d2) && d1.id === d2.id)
  ;[x] = findingsOf(rt, 'tsk_1')
  assert.deepEqual([x?.folded.state, x?.folded.disputed], ['dismissed', false])
  assert.ok(isRejection(await markFindingResolved(rt, { findingId: f.id, requestId: 'u2' })), '已关闭不能再标记已解决')
  rt.tick()
  assert.ok(!isRejection(await reopenFinding(rt, { findingId: f.id, requestId: 'u3' })))
  assert.equal(findingsOf(rt, 'tsk_1')[0]?.folded.state, 'acknowledged')
  assert.ok(isRejection(await reopenFinding(rt, { findingId: f.id, requestId: 'u4' })), '未关闭不能重新打开')
  rt.tick()
  assert.ok(!isRejection(await markFindingResolved(rt, { findingId: f.id, requestId: 'u5', note: '手测通过' })))
  assert.equal(findingsOf(rt, 'tsk_1')[0]?.folded.state, 'resolved')
})

test('状态折叠：draft → sent → acknowledged → resolved；note 不改状态', () => {
  const ev = (type: string, n: number) => ({ id: `fev_${String(n).padStart(24, '0')}`, finding_id: 'fnd_x', type, by: 'user', idempotency_key: String(n), at: `2026-10-09T08:00:0${String(n)}.000Z` }) as never
  assert.equal(foldFinding([]).state, 'draft')
  assert.equal(foldFinding([ev('sent', 1), ev('note', 2)]).state, 'sent')
  assert.equal(foldFinding([ev('sent', 1), ev('acknowledged', 2), ev('resolved', 3)]).state, 'resolved')
  assert.equal(foldFinding([ev('resolved', 3), ev('sent', 1)]).state, 'resolved', '按时刻排序')
})

test('F016-CODE-031：非实现类派工（检视 / 执行）带着 Finding 回 acknowledged / fixed → 降为附注并记原因；disputed / resolved 照旧', async () => {
  for (const mode of ['verify', 'execute'] as const) {
    const { rt, f } = await sentFinding()
    const carrier = view(`dsp_${mode}`, { mode, coldStart: true, findingIds: [f.id] })
    const ev = await applyFindingUpdates(rt, ctx(carrier), [{ id: f.id, state: 'acknowledged' }, { id: f.id, state: 'fixed', revision: 'artifact:art_a@2', note: '看着修好了' }])
    assert.deepEqual(ev.map(e => e.type), ['note', 'note'], `${mode} 派工的 acknowledged / fixed 降为附注`)
    assert.ok(ev.every(e => /只有实现类派工能回「已确认 \/ 已修复」/u.test(e.note ?? '')), `${mode}：附注记明降级原因`)
    assert.match(ev[1]?.note ?? '', /成员回「已修复」.*原话：看着修好了/u)
    assert.equal(ev[1]?.revision_ref, undefined, '降级的 fixed 不记 revision')
    let [x] = findingsOf(rt, 'tsk_1')
    assert.deepEqual([x?.folded.state, x?.folded.fixed], ['sent', undefined], `${mode}：状态不动`)
    rt.tick()
    assert.deepEqual((await applyFindingUpdates(rt, ctx(carrier, 2), [{ id: f.id, state: 'disputed', note: '仍有问题' }])).map(e => e.type), ['disputed'], `${mode}：disputed 照旧`)
    ;[x] = findingsOf(rt, 'tsk_1')
    assert.equal(x?.folded.disputed, true)
  }
  const { rt, f } = await sentFinding()
  const cold = view('dsp_v', { mode: 'verify', coldStart: true, findingIds: [f.id] })
  assert.deepEqual((await applyFindingUpdates(rt, ctx(cold), [{ id: f.id, state: 'resolved' }])).map(e => e.type), ['resolved'], '冷启动检视的 resolved 照旧')
})

test('F016-CODE-013（复核口径）：固定时钟下折叠顺序 = 写入顺序——成员 / 用户事件、单次调用内多条与跨调用，[fixed, disputed] 与 [disputed, fixed] 都以后写者为准', async () => {
  // 时钟全程不 tick；24 组 id 让事件 id 的哈希序覆盖两种先后。
  const fresh = async (n: number, tag: string) => {
    const rt = await memoryRuntime()
    const { recorded } = await recordMemberFindings(rt, linesAnchor, ctx(review, n), [{ severity: 'major', body: `${tag}${String(n)}`, artifact: 'artifact:art_a@1' }])
    const f = recorded[0] as FindingRecord
    return { rt, f, fixer: view(`dsp_fix${String(n)}`, { mode: 'implement', findingIds: [f.id] }) }
  }
  const state = (rt: Awaited<ReturnType<typeof memoryRuntime>>) => {
    const x = findingsOf(rt, 'tsk_1')[0]?.folded
    return [x?.state, x?.disputed, x?.fixed !== undefined]
  }
  for (let n = 1; n <= 24; n++) {
    // 成员事件、单次调用内：[disputed, fixed] → 后写的 fixed 清掉异议。
    let s = await fresh(n, 'a')
    await applyFindingUpdates(s.rt, ctx(s.fixer, n), [{ id: s.f.id, state: 'disputed' }, { id: s.f.id, state: 'fixed' }])
    assert.deepEqual([n, ...state(s.rt)], [n, 'acknowledged', false, true], `第 ${String(n)} 组：单次调用 [disputed, fixed]`)
    // 成员事件、跨调用（两次执行）：[fixed] 再 [disputed] → 有异议；反过来 → 无异议。
    s = await fresh(n, 'b')
    await applyFindingUpdates(s.rt, ctx(s.fixer, n), [{ id: s.f.id, state: 'fixed' }])
    await applyFindingUpdates(s.rt, ctx(s.fixer, n + 100), [{ id: s.f.id, state: 'disputed' }])
    assert.deepEqual([n, ...state(s.rt)], [n, 'acknowledged', true, true], `第 ${String(n)} 组：跨调用 [fixed, disputed]`)
    s = await fresh(n, 'c')
    await applyFindingUpdates(s.rt, ctx(s.fixer, n), [{ id: s.f.id, state: 'disputed' }])
    await applyFindingUpdates(s.rt, ctx(s.fixer, n + 100), [{ id: s.f.id, state: 'fixed' }])
    assert.deepEqual([n, ...state(s.rt)], [n, 'acknowledged', false, true], `第 ${String(n)} 组：跨调用 [disputed, fixed]`)
    // 成员与用户事件交错：成员 disputed 后用户标记已解决 → resolved；用户重新打开后成员 fixed → acknowledged 且无异议。
    s = await fresh(n, 'd')
    await applyFindingUpdates(s.rt, ctx(s.fixer, n), [{ id: s.f.id, state: 'disputed' }])
    assert.ok(!isRejection(await markFindingResolved(s.rt, { findingId: s.f.id, requestId: `r${String(n)}` })))
    assert.deepEqual([n, ...state(s.rt)], [n, 'resolved', false, false], `第 ${String(n)} 组：成员 disputed → 用户已解决`)
    assert.ok(!isRejection(await reopenFinding(s.rt, { findingId: s.f.id, requestId: `o${String(n)}` })))
    await applyFindingUpdates(s.rt, ctx(s.fixer, n + 100), [{ id: s.f.id, state: 'disputed' }, { id: s.f.id, state: 'fixed' }])
    assert.deepEqual([n, ...state(s.rt)], [n, 'acknowledged', false, true], `第 ${String(n)} 组：用户重新打开 → 成员 [disputed, fixed]`)
    const ats = findingsOf(s.rt, 'tsk_1')[0]?.events.map(e => e.at) ?? []
    assert.deepEqual(ats, [...ats].sort(), '事件时刻按写入顺序递增')
  }
})

test('F016-CODE-013：同一毫秒写下的事件按受理顺序折叠（[fixed, disputed] 最终有异议；[resolved, reopened] 最终 acknowledged），不随事件 id 的哈希而定', async () => {
  // 时钟冻住（memoryRuntime 不 tick 即同一毫秒）；换 24 组执行 / 请求 id，事件 id 的哈希序覆盖两种先后，按 id 决胜必有几组丢。
  for (let n = 1; n <= 24; n++) {
    const rt = await memoryRuntime()
    const { recorded } = await recordMemberFindings(rt, linesAnchor, ctx(review, n), [{ severity: 'major', body: `x${String(n)}`, artifact: 'artifact:art_a@1' }])
    const f = recorded[0] as FindingRecord
    const fixer = view(`dsp_fix${String(n)}`, { mode: 'implement', findingIds: [f.id] })
    await applyFindingUpdates(rt, ctx(fixer, n), [{ id: f.id, state: 'fixed' }, { id: f.id, state: 'disputed', note: '只修了一半' }])
    const [x] = findingsOf(rt, 'tsk_1')
    assert.deepEqual([n, x?.folded.state, x?.folded.disputed], [n, 'acknowledged', true], `第 ${String(n)} 组：异议在 fixed 之后受理，不得丢`)
    assert.ok(!isRejection(await markFindingResolved(rt, { findingId: f.id, requestId: `r${String(n)}` })))
    assert.ok(!isRejection(await reopenFinding(rt, { findingId: f.id, requestId: `o${String(n)}` })))
    assert.equal(findingsOf(rt, 'tsk_1')[0]?.folded.state, 'acknowledged', `第 ${String(n)} 组：重新打开在标记已解决之后`)
    const ats = findingsOf(rt, 'tsk_1')[0]?.events.map(e => e.at) ?? []
    assert.equal(new Set(ats).size, ats.length, '同一 Finding 的事件时刻两两不同')
  }
})
