/**
 * F015 T031：交付件结算（spec FR-006 / NFR-003 / TR-001；design §5「交付件结算」；AC-007 / AC-017）。
 *
 * 锁住会静默失效的几件事（静默失效候选 3）：
 * 1. 后快照树里的普通文件 → origin snapshot（记 blob）；树里的符号链接 → rejected symlink；
 * 2. 覆盖范围外（不在树里）→ 终态时当场读盘落存 → origin capture；读盘时重做校验：
 *    「声明后换成指向工作区外的符号链接」（最后一级或中间目录）一律拒绝，内容不进任何存储；
 * 3. 结算前先等该执行在途的 handoff 受理（旁路调用晚于终态也能读到声明）；
 * 4. 结算落盘后才发 `orkest/outputs-declared`；没有声明不发；回执质量在结算时冻结。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, open, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AttachmentRefLike, OutputsDeclaredEvent } from '@qiaozhi/orkest-contracts'
import { executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { CAPTURE_OPEN_FLAGS } from '../src/workspace-capture.ts'
import { createDeclaredSettler } from '../src/workspace-settle.ts'
import type { AttachmentsLike } from '../src/workspace-capture.ts'
import { WorkspaceSnapshots } from '../src/workspace-snapshots.ts'
import { createScratchPort } from '../src/scratch-port.ts'
import { at, dispatchHarness } from './support/dispatch-harness.ts'
import { FakeSnapshotBackend } from './support/fake-snapshot-backend.ts'

class FakeAttachments implements AttachmentsLike {
  readonly saved: { name: string; bytes: Buffer }[] = []
  async saveFileStream(input: { data: AsyncIterable<Uint8Array>; name?: string }): Promise<AttachmentRefLike> {
    const chunks: Buffer[] = []
    for await (const c of input.data) chunks.push(Buffer.from(c))
    const bytes = Buffer.concat(chunks)
    this.saved.push({ name: input.name ?? 'file', bytes })
    return { attachmentId: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, name: input.name ?? 'file', bytes: bytes.length }
  }
}

async function setup(opts: { attachments?: FakeAttachments | undefined; attachmentsRef?: { current: FakeAttachments | undefined }; maxBytes?: number; waitIntake?: (id: string) => Promise<void> } = {}) {
  // F043（design §8 第三种改法）：以临时目录为草稿根的真实落盘端口；无项目任务的工作目录 = 根/task-<id>。
  const root = await mkdtemp(join(tmpdir(), 'f015-cap-'))
  const outside = await mkdtemp(join(tmpdir(), 'f015-out-'))
  await writeFile(join(outside, 'secret.json'), '{"token":"x"}')
  let ws = root
  const backend = new FakeSnapshotBackend()
  const attachments = 'attachments' in opts ? opts.attachments : new FakeAttachments()
  const events: OutputsDeclaredEvent[] = []
  const h = await dispatchHarness({
    scratch: createScratchPort(() => ({ ok: true, path: root })),
    snapshots: deps => new WorkspaceSnapshots({
      ...deps, backend: () => backend, emit: e => { events.push(e) },
      ...(opts.waitIntake === undefined ? {} : { waitIntake: opts.waitIntake }),
      settleDeclared: createDeclaredSettler({
        store: deps.store, now: deps.now, fallbackWorkspace: ws, backend: () => backend, attachments: () => (opts.attachmentsRef === undefined ? attachments : opts.attachmentsRef.current),
        ...(opts.maxBytes === undefined ? {} : { maxBytes: opts.maxBytes }),
      }),
    }),
  })
  ws = join(root, `task-${h.task.task_id}`)
  await mkdir(join(ws, 'docs'), { recursive: true })
  await mkdir(join(ws, 'dist'))
  const declare = async (dispatchId: string, outputs: readonly { path: string; title?: string }[], callSeq = 1) => {
    const exe = executionIdOf(dispatchId)
    await h.f.store.put('handoff_suggestions', {
      id: handoffSuggestionIdOf(exe, callSeq), dispatch_id: dispatchId, execution_id: exe, call_seq: callSeq, args: {}, verdict: 'accepted', reasons: [],
      observed_via: 'callback', created_at: h.f.now(), declared_outputs: { accepted: outputs.map(o => ({ ...o })), rejected: [] },
    })
  }
  return {
    h, ws, outside, backend, attachments, events, declare,
    cleanup: async () => { await h.f.close(); await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }) },
  }
}

test('后快照树里的普通文件 → origin snapshot（记 blob）；树里的符号链接 → rejected symlink；结算后发事件', async () => {
  const s = await setup()
  try {
    const { dispatchId, executionId, sessionId } = await s.h.dispatched()
    await s.declare(dispatchId, [{ path: 'docs/plan.md', title: '计划' }, { path: 'docs/link.md' }])
    s.backend.entries.set('tree0002:docs/plan.md', { mode: '100644', blob: 'b'.repeat(40), size: 9 })
    s.backend.entries.set('tree0002:docs/link.md', { mode: '120000', blob: 'c'.repeat(40), size: 12 })
    await s.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await s.h.snapshots?.idle()
    const row = s.h.f.store.get('workspace_snapshots', executionId)
    assert.deepEqual(row?.declared_results, [
      { path: 'docs/plan.md', title: '计划', origin: 'snapshot', blob: 'b'.repeat(40), quality: 'ok' },
      { path: 'docs/link.md', rejected: 'symlink' },
    ])
    assert.ok(row?.declared_settled_at !== undefined)
    assert.equal(s.events.length, 1)
    assert.equal(s.events[0]?.task_id, s.h.task.task_id)
    assert.deepEqual(s.events[0]?.declared_results, row?.declared_results)
    assert.equal(s.attachments?.saved.length, 0, '快照覆盖的文件不在 Core 落存')
  } finally { await s.cleanup() }
})

test('覆盖范围外（不在树里）：终态时当场读盘存进 attachments → origin capture（引用 + 时刻）；不存在 → not_found；目录 → is_directory', async () => {
  const s = await setup()
  try {
    const { dispatchId, executionId, sessionId } = await s.h.dispatched()
    await writeFile(join(s.ws, 'dist', 'report.html'), '<h1>报告</h1>')
    await s.declare(dispatchId, [{ path: 'dist/report.html' }, { path: 'docs/missing.md' }, { path: 'dist' }])
    await s.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await s.h.snapshots?.idle()
    const results = s.h.f.store.get('workspace_snapshots', executionId)?.declared_results ?? []
    const report = results[0]
    assert.equal(report?.origin, 'capture')
    assert.equal(report?.capture_ref?.attachmentId, `sha256:${createHash('sha256').update('<h1>报告</h1>').digest('hex')}`)
    assert.equal(report?.capture_ref?.name, 'report.html')
    assert.ok(report?.captured_at !== undefined)
    assert.deepEqual(results.slice(1).map(r => [r.path, r.rejected]), [['docs/missing.md', 'not_found'], ['dist', 'is_directory']])
  } finally { await s.cleanup() }
})

test('声明后把文件换成指向工作区外的符号链接：rejected symlink，凭据内容不进 attachments', async () => {
  const s = await setup()
  try {
    const { dispatchId, executionId, sessionId } = await s.h.dispatched()
    await writeFile(join(s.ws, 'dist', 'out.json'), '{}')
    await s.declare(dispatchId, [{ path: 'dist/out.json' }])
    await unlink(join(s.ws, 'dist', 'out.json'))
    await symlink(join(s.outside, 'secret.json'), join(s.ws, 'dist', 'out.json'))
    await s.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await s.h.snapshots?.idle()
    assert.deepEqual(s.h.f.store.get('workspace_snapshots', executionId)?.declared_results, [{ path: 'dist/out.json', rejected: 'symlink' }])
    assert.equal(s.attachments?.saved.some(x => x.bytes.toString().includes('token')), false)
  } finally { await s.cleanup() }
})

test('中间目录被换成指向工作区外的符号链接（最后一级仍是普通文件）：rejected outside_workspace，内容不进 attachments', async () => {
  const s = await setup()
  try {
    const { dispatchId, executionId, sessionId } = await s.h.dispatched()
    await s.declare(dispatchId, [{ path: 'escape/secret.json' }])
    await symlink(s.outside, join(s.ws, 'escape'))
    await s.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await s.h.snapshots?.idle()
    assert.deepEqual(s.h.f.store.get('workspace_snapshots', executionId)?.declared_results, [{ path: 'escape/secret.json', rejected: 'outside_workspace' }])
    assert.equal(s.attachments?.saved.length, 0)
  } finally { await s.cleanup() }
})

test('超过大小上限 → too_large；没有 attachments 服务 → store_unavailable（Core 照常）', async () => {
  const small = await setup({ maxBytes: 4 })
  try {
    const { dispatchId, executionId, sessionId } = await small.h.dispatched()
    await writeFile(join(small.ws, 'dist', 'big.bin'), 'x'.repeat(10))
    await small.declare(dispatchId, [{ path: 'dist/big.bin' }])
    await small.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await small.h.snapshots?.idle()
    assert.equal(small.h.f.store.get('workspace_snapshots', executionId)?.declared_results?.[0]?.rejected, 'too_large')
  } finally { await small.cleanup() }
  const none = await setup({ attachments: undefined })
  try {
    const { dispatchId, executionId, sessionId } = await none.h.dispatched()
    await writeFile(join(none.ws, 'dist', 'a.txt'), 'a')
    await none.declare(dispatchId, [{ path: 'dist/a.txt' }])
    await none.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await none.h.snapshots?.idle()
    assert.equal(none.h.f.store.get('workspace_snapshots', executionId)?.declared_results?.[0]?.rejected, 'store_unavailable')
  } finally { await none.cleanup() }
})

test('结算前等受理：终态之后才写下的声明（旁路 handoff）照样被结算', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const s = await setup({ waitIntake: () => gate })
  try {
    const { dispatchId, executionId, sessionId } = await s.h.dispatched()
    s.backend.entries.set('tree0002:docs/plan.md', { mode: '100755', blob: 'd'.repeat(40), size: 3 })
    await s.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await new Promise(r => setTimeout(r, 5))
    assert.equal(s.h.f.store.get('workspace_snapshots', executionId)?.declared_settled_at, undefined, '受理未完：还没结算')
    await s.declare(dispatchId, [{ path: 'docs/plan.md' }])
    release()
    await s.h.snapshots?.idle()
    assert.equal(s.h.f.store.get('workspace_snapshots', executionId)?.declared_results?.[0]?.origin, 'snapshot')
    assert.equal(s.events.length, 1)
  } finally { await s.cleanup() }
})

test('没有声明：只记 declared_settled_at，不发事件；多次调用取并集、同一路径以最后一次标题为准', async () => {
  const s = await setup()
  try {
    const a = await s.h.dispatched('m-1', '@codex a')
    await s.h.emit(a.sessionId, { kind: 'turn_completed', ...at(5) })
    await s.h.snapshots?.idle()
    assert.ok(s.h.f.store.get('workspace_snapshots', a.executionId)?.declared_settled_at !== undefined)
    assert.equal(s.h.f.store.get('workspace_snapshots', a.executionId)?.declared_results, undefined)
    assert.equal(s.events.length, 0)
    const b = await s.h.dispatched('m-2', '@codex b')
    await s.declare(b.dispatchId, [{ path: 'docs/x.md', title: 'v1' }], 1)
    await s.declare(b.dispatchId, [{ path: 'docs/x.md', title: 'v2' }], 2)
    s.backend.entries.set('tree0004:docs/x.md', { mode: '100644', blob: 'e'.repeat(40), size: 1 })
    await s.h.emit(b.sessionId, { kind: 'turn_completed', ...at(9) })
    await s.h.snapshots?.idle()
    assert.deepEqual(s.h.f.store.get('workspace_snapshots', b.executionId)?.declared_results?.map(r => [r.path, r.title]), [['docs/x.md', 'v2']])
  } finally { await s.cleanup() }
})

test('F015-CODE-004：声明后把文件换成 FIFO——读盘不阻塞（O_NONBLOCK），限时内结算为 unreadable，内容不进 attachments', { timeout: 10_000 }, async () => {
  const s = await setup()
  try {
    const { dispatchId, executionId, sessionId } = await s.h.dispatched()
    await writeFile(join(s.ws, 'dist', 'pipe.txt'), 'x')
    await s.declare(dispatchId, [{ path: 'dist/pipe.txt' }])
    await unlink(join(s.ws, 'dist', 'pipe.txt'))
    execFileSync('mkfifo', [join(s.ws, 'dist', 'pipe.txt')])
    await s.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    const settled = await Promise.race([s.h.snapshots!.idle().then(() => true), new Promise<boolean>(r => { setTimeout(() => { r(false) }, 3_000) })])
    assert.equal(settled, true, '结算在 3 秒内完成（open 不得在 FIFO 上永久阻塞）')
    const results = s.h.f.store.get('workspace_snapshots', executionId)?.declared_results
    assert.equal(results?.[0]?.rejected, 'unreadable', `FIFO 被拒：${JSON.stringify(results)}`)
    assert.equal(s.attachments?.saved.length, 0)
  } finally { await s.cleanup() }
})

test('F015-CODE-004：读盘的打开参数在 FIFO 上立即返回（lstat 之后、open 之前被换成 FIFO 的竞态，不得卡死线程池）', { timeout: 10_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'f015-fifo-'))
  try {
    const fifo = join(dir, 'p')
    execFileSync('mkfifo', [fifo])
    const opened = await Promise.race([
      open(fifo, CAPTURE_OPEN_FLAGS).then(async h => { const st = await h.stat(); await h.close(); return st.isFile() ? 'file' : 'not-file' }),
      new Promise<string>(r => { setTimeout(() => { r('blocked') }, 2_000) }),
    ])
    assert.equal(opened, 'not-file', '打开立即返回，fstat 判出不是普通文件（随后按 unreadable 拒绝）')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('F015-CODE-007：attachments 暂不可用时不定案——结果如实记 store_unavailable 但不写 declared_settled_at；之后再走一次终态出口即按读盘落存补登', async () => {
  const ref: { current: FakeAttachments | undefined } = { current: undefined }
  const s = await setup({ attachmentsRef: ref })
  try {
    const { dispatchId, executionId, sessionId } = await s.h.dispatched()
    await writeFile(join(s.ws, 'dist', 'late.txt'), 'later')
    await s.declare(dispatchId, [{ path: 'dist/late.txt' }])
    await s.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await s.h.snapshots?.idle()
    const first = s.h.f.store.get('workspace_snapshots', executionId)
    assert.equal(first?.declared_results?.[0]?.rejected, 'store_unavailable')
    assert.equal(first?.declared_settled_at, undefined, '依赖暂不可用：不定案，留给下一次对账重试（不能静默丢掉这批交付件）')
    ref.current = new FakeAttachments()
    s.h.snapshots?.onExecutionTerminal(s.h.f.store.get('executions', executionId)!, { late: true })
    await s.h.snapshots?.idle()
    const again = s.h.f.store.get('workspace_snapshots', executionId)
    assert.equal(again?.declared_results?.[0]?.origin, 'capture')
    assert.ok(again?.declared_settled_at !== undefined)
  } finally { await s.cleanup() }
})

test('F012：交付件按派工的目录读盘，不按全局目录', async () => {
  const s = await setup()
  const projectDir = await mkdtemp(join(tmpdir(), 'f012-capture-'))
  try {
    await writeFile(join(projectDir, 'report.md'), '项目目录里的报告')
    await writeFile(join(s.ws, 'report.md'), '全局目录里同名的别的文件')
    const { dispatchId, sessionId } = await s.h.dispatched()
    await s.h.f.store.put('dispatches', { ...s.h.f.store.get('dispatches', dispatchId)!, workspace_path: projectDir })
    await s.declare(dispatchId, [{ path: 'report.md' }])
    await s.h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await s.h.snapshots?.idle()
    assert.deepEqual(s.attachments?.saved.map(x => x.bytes.toString()), ['项目目录里的报告'], '登记的是项目目录的文件，不是全局目录里同名的别的文件')
  } finally { await s.cleanup(); await rm(projectDir, { recursive: true, force: true }) }
})

test('F012：交付结果不明（handing_off 后崩溃、日志读不出）的补拍与结算也按派工目录（F012-DOC-002；F043 起派工目录是草稿目录）', async () => {
  const s = await setup()
  try {
    // 派工目录（草稿目录）里是真报告；全局回退目录（这里是草稿根）里放同名的别的文件，结算不得读它。
    await writeFile(join(s.ws, 'report.md'), '派工目录里的报告')
    await writeFile(join(s.ws, '..', 'report.md'), '全局目录里同名的别的文件')
    const sent = await s.h.send('m-1', '@codex 干活')
    assert.ok(sent.ok)
    const dispatchId = sent.dispatches[0]!.dispatch_id
    s.h.executors.hold('start')
    const before = s.h.executors.entered.start
    s.h.timers.fireAll()
    for (let i = 0; i < 500 && s.h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
    assert.equal(s.h.f.store.get('dispatches', dispatchId)?.workspace_path, s.ws, '派工目录在交付窗口内已写进派工')
    await s.declare(dispatchId, [{ path: 'report.md' }])
    s.h.executors.failLogRead(s.h.executors.calls.start.at(-1)!.sessionId!)
    const r = await s.h.restart()
    await r.snapshots?.idle()
    assert.equal(r.f.store.get('dispatches', dispatchId)?.failure_code, 'delivery_unknown')
    assert.deepEqual(s.attachments?.saved.map(x => x.bytes.toString()), ['派工目录里的报告'])
    await r.f.close()
  } finally { await s.cleanup().catch(() => undefined) }
})
