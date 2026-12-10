/**
 * F016 T023（`FR-005`, `AC-005`；design §4「Finding 锚点与 hunk hash」「成员拿到标识的来源」）。
 *
 * - 引用：成员给的 `artifact`；只给 `path` → 按对象派工 OutputRef 的 `source_path` 匹配，旧 OutputRef 缺 `source_path` 时对其
 *   `resolve` 取 revision 的路径比对；都没有 → `none{no_artifact}`。
 * - Artifact 能力不可用（absent / blocked / failed）→ `artifact_unavailable`；`incompatible` → `incompatible`。
 * - `resolve(ref, { purpose: 'dispatch', taskId })` 的失败原样落 `none`（`floating_rejected` → `floating_ref`）。
 * - 给了行：`diffOf` 为 text 且恰好一个 hunk 覆盖 → hunk 锚点，`hunkHash = sha256(path + '\n' + hunk.lines.join('\n'))` 前 16 位
 *   （不含行号，平移不变）；否则对 revision 正文校验行范围 → lines 锚点（只针对新侧），越界 → `lines_out_of_range`；
 *   `diffOf` 不可用 → `artifact_unavailable`。没给行 → 整文件的 lines 锚点。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { createAnchorResolver, hunkHashOf } from '../src/anchor.ts'
import type { AnchorDeps, ArtifactsLike } from '../src/anchor.ts'
import type { IntakeContext } from '../src/findings.ts'

const REF = 'artifact:art_a@2'
const CONTENT = new TextEncoder().encode(Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`).join('\n'))
const HUNK = { oldStart: 3, oldLines: 3, newStart: 3, newLines: 4, lines: [' a', '-b', '+c', '+d', ' e'] }
const HUNK2 = { oldStart: 20, oldLines: 1, newStart: 21, newLines: 1, lines: ['-x', '+y'] }

function artifacts(over: Partial<ArtifactsLike> = {}): ArtifactsLike {
  return {
    resolve: async ref => (ref === REF || ref === 'artifact:art_old@1'
      ? { status: 'ready', ref, revision: { path: ref === REF ? 'src/a.ts' : 'src/old.ts' }, content: CONTENT }
      : { status: 'not_found', message: 'x' }),
    diffOf: async ref => ({ status: 'ok', ref, diff: { kind: 'text', hunks: [HUNK, HUNK2], coarse: false } }),
    ...over,
  }
}

const subject: CapabilityDispatchView = {
  dispatchId: 'dsp_impl', taskId: 'tsk_1', roomId: 'rom', state: 'settled', origin: 'user', targetParticipantId: 'p', participantLabel: 'm', createdAt: 'x',
  outputRefs: [{ id: 'o1', targetRef: REF, title: 't', sourcePath: 'src/a.ts' }, { id: 'o2', targetRef: 'artifact:art_old@1', title: 't' }],
}
const ctx: IntakeContext = {
  taskId: 'tsk_1', executionId: 'exe', suggestionId: 'hsg',
  dispatch: { ...subject, dispatchId: 'dsp_rev', mode: 'verify', subjectDispatchId: 'dsp_impl', outputRefs: [] },
}
const deps = (over: Partial<AnchorDeps> = {}): AnchorDeps => ({ artifactState: () => 'available', artifacts: () => artifacts(), dispatchView: async id => (id === 'dsp_impl' ? subject : undefined), ...over })

test('hunk hash：path + 换行 + 行拼接的 sha256 前 16 位；不含行号（平移不变）', () => {
  const expected = createHash('sha256').update(`src/a.ts\n${HUNK.lines.join('\n')}`).digest('hex').slice(0, 16)
  assert.equal(hunkHashOf('src/a.ts', HUNK), expected)
  assert.equal(hunkHashOf('src/a.ts', { ...HUNK, oldStart: 90, newStart: 91 }), expected)
})

test('给了行且恰好一个 hunk 覆盖 → hunk 锚点；不在任何 hunk 里 → lines 锚点；越界 → lines_out_of_range', async () => {
  const resolve = createAnchorResolver(deps())
  assert.deepEqual(await resolve({ artifact: REF, lines: { start: 4, end: 5 } }, ctx), { kind: 'hunk', artifact: REF, path: 'src/a.ts', hunkHash: hunkHashOf('src/a.ts', HUNK), lines: { side: 'new', start: 4, end: 5 } })
  assert.deepEqual(await resolve({ artifact: REF, lines: { side: 'old', start: 4, end: 4 } }, ctx), { kind: 'hunk', artifact: REF, path: 'src/a.ts', hunkHash: hunkHashOf('src/a.ts', HUNK), lines: { side: 'old', start: 4, end: 4 } })
  assert.deepEqual(await resolve({ artifact: REF, lines: { start: 10, end: 12 } }, ctx), { kind: 'lines', artifact: REF, path: 'src/a.ts', lines: { side: 'new', start: 10, end: 12 } })
  assert.deepEqual(await resolve({ artifact: REF, lines: { start: 29, end: 31 } }, ctx), { kind: 'none', reason: 'lines_out_of_range' })
  assert.deepEqual(await resolve({ artifact: REF, lines: { start: 5, end: 3 } }, ctx), { kind: 'none', reason: 'lines_out_of_range' })
  assert.deepEqual(await resolve({ artifact: REF }, ctx), { kind: 'lines', artifact: REF, path: 'src/a.ts', lines: { side: 'new', start: 1, end: 30 } }, '没给行：整文件')
})

test('diffOf 无基线 / 二进制等 → lines 锚点；不可用 → artifact_unavailable', async () => {
  const noBase = createAnchorResolver(deps({ artifacts: () => artifacts({ diffOf: async ref => ({ status: 'ok', ref, diff: { kind: 'no_baseline' } }) }) }))
  assert.equal((await noBase({ artifact: REF, lines: { start: 4, end: 5 } }, ctx)).kind, 'lines')
  const down = createAnchorResolver(deps({ artifacts: () => artifacts({ diffOf: async () => ({ status: 'unavailable', code: 'not_ready', message: 'x' }) }) }))
  assert.deepEqual(await down({ artifact: REF, lines: { start: 4, end: 5 } }, ctx), { kind: 'none', reason: 'artifact_unavailable' })
})

test('只给路径：按 source_path 匹配，旧 OutputRef 回落 resolve 的路径；都没有 → no_artifact', async () => {
  const resolve = createAnchorResolver(deps())
  assert.equal((await resolve({ path: 'src/a.ts', lines: { start: 10, end: 10 } }, ctx) as { artifact?: string }).artifact, REF)
  assert.equal((await resolve({ path: './src/old.ts' }, ctx) as { artifact?: string }).artifact, 'artifact:art_old@1', '旧记录缺 source_path：resolve 取路径')
  assert.deepEqual(await resolve({ path: 'src/none.ts' }, ctx), { kind: 'none', reason: 'no_artifact' })
  assert.deepEqual(await resolve({}, ctx), { kind: 'none', reason: 'no_artifact' })
})

test('F016-CODE-034：只给路径且对象派工有同路径的多个 OutputRef → 取 revision 最高的（与列出顺序无关）', async () => {
  // F015 现状下一个派工同一路径至多一个 OutputRef（执行 id 由派工派生、revision 幂等键 `<execution_id>:<path>`），这里防的是该前提变化。
  const older = { id: 'o0', targetRef: 'artifact:art_a@1', title: 't', sourcePath: 'src/a.ts' }
  const newer = { id: 'o1', targetRef: REF, title: 't', sourcePath: 'src/a.ts' }
  for (const outputRefs of [[older, newer], [newer, older]]) {
    const resolve = createAnchorResolver(deps({ dispatchView: async id => (id === 'dsp_impl' ? { ...subject, outputRefs } : undefined) }))
    assert.equal((await resolve({ path: 'src/a.ts', lines: { start: 10, end: 10 } }, ctx) as { artifact?: string }).artifact, REF)
  }
})

test('resolve 失败原样落 none；浮动引用 → floating_ref；能力不可用 / 不兼容', async () => {
  for (const status of ['not_found', 'out_of_scope', 'missing', 'hash_mismatch', 'retired'] as const) {
    const r = createAnchorResolver(deps({ artifacts: () => artifacts({ resolve: async () => ({ status, message: 'x' }) }) }))
    assert.deepEqual(await r({ artifact: REF }, ctx), { kind: 'none', reason: status })
  }
  const floating = createAnchorResolver(deps({ artifacts: () => artifacts({ resolve: async () => ({ status: 'floating_rejected', message: 'x' }) }) }))
  assert.deepEqual(await floating({ artifact: 'artifact:art_a' }, ctx), { kind: 'none', reason: 'floating_ref' })
  assert.deepEqual(await createAnchorResolver(deps({ artifactState: () => 'absent' }))({ artifact: REF }, ctx), { kind: 'none', reason: 'artifact_unavailable' })
  assert.deepEqual(await createAnchorResolver(deps({ artifactState: () => 'incompatible' }))({ artifact: REF }, ctx), { kind: 'none', reason: 'incompatible' })
  assert.deepEqual(await createAnchorResolver(deps({ artifacts: () => undefined }))({ artifact: REF }, ctx), { kind: 'none', reason: 'artifact_unavailable' })
})
