/**
 * F035 T001：V3 成员会话夹具自检——锁定夹具确实是「修正前旧映射」写出的、带齐修复要处理的各类情形。
 * 夹具一旦被新映射重新生成（或被手改），T002 / T003 / T011 的「修复前被拒」就失去意义，这里先红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const ROOT = join(import.meta.dirname, 'fixtures/v3-member-session')
const SESSIONS = ['ses_f035_fixture_a', 'ses_f035_fixture_b', 'ses_f035_fixture_c'] as const

interface Row {
  readonly type: string
  readonly seq?: number
  readonly version?: number
  readonly sourceEventSeqs?: readonly number[]
  readonly data?: {
    readonly turn?: number
    readonly step?: number
    readonly callId?: string
    readonly messageSeqs?: readonly number[]
    readonly message?: { readonly content?: readonly { readonly type: string }[]; readonly source?: { readonly callId?: string } }
  }
}

/**
 * 多帧 zstd 逐帧解压：JSONL 后端每次追加写一帧，`zstdDecompressSync` 只解第一帧。
 * 帧边界按 RFC 8878 §3.1 的帧头与块头走（不扫魔数，压缩数据里可能出现同样的字节）。
 */
function decompressFrames(buf: Buffer): Buffer {
  const out: Buffer[] = []
  let pos = 0
  while (pos < buf.length) {
    const start = pos
    const magic = buf.readUInt32LE(pos)
    if ((magic & 0xfffffff0) === 0x184d2a50) { pos += 8 + buf.readUInt32LE(pos + 4); continue }
    assert.equal(magic, 0xfd2fb528, `偏移 ${pos} 处不是 zstd 帧`)
    const fhd = buf[pos + 4]!
    const single = (fhd >> 5) & 1
    pos += 5 + (single ? 0 : 1) + [0, 1, 2, 4][fhd & 3]! + [single, 2, 4, 8][fhd >> 6]!
    for (let last = 0; !last;) {
      const header = buf.readUIntLE(pos, 3)
      last = header & 1
      pos += 3 + (((header >> 1) & 3) === 1 ? 1 : header >> 3)
    }
    if ((fhd >> 2) & 1) pos += 4
    out.push(zstdDecompressSync(buf.subarray(start, pos)))
  }
  return Buffer.concat(out)
}

function rows(compression: 'none' | 'zstd', id: string): Row[] {
  const dir = join(ROOT, compression, '--fixture-workspace--', id)
  const text = compression === 'none'
    ? readFileSync(join(dir, 'session.v3.jsonl'), 'utf8')
    : decompressFrames(readFileSync(join(dir, 'session.v3.jsonl.zstd'))).toString('utf8')
  return text.trim().split('\n').map(line => JSON.parse(line) as Row)
}

const events = (id: string): Row[] => rows('none', id).slice(1)
const ofType = (list: Row[], type: string): Row[] => list.filter(e => e.type === type)
const hasDeclaration = (e: Row): boolean => e.data?.message?.content?.some(b => b.type === 'tool-call') === true

test('T001：两种压缩、两个会话都是 V3 头，none 与 zstd 内容一致（时间戳除外）', () => {
  const strip = (r: Row): unknown => JSON.parse(JSON.stringify(r, (k, v: unknown) => (k === 'time' || k === 'createdAt' ? undefined : v)))
  for (const id of SESSIONS) {
    const none = rows('none', id)
    assert.equal(none[0]!.type, 'session')
    assert.equal(none[0]!.version, 3, `${id} 应为 SessionHeader.version 3`)
    assert.deepEqual(rows('zstd', id).map(strip), none.map(strip), `${id} 的 zstd 副本与 none 不一致`)
  }
})

test('T001：会话 A 是纯旧映射——step 跨轮累加、无声明块、工具前无 assistant、停止时留下未返回的工具', () => {
  const a = events('ses_f035_fixture_a')
  assert.deepEqual(ofType(a, 'step/start').map(e => [e.data!.turn, e.data!.step]), [[1, 1], [2, 2], [3, 3]])
  assert.equal(a.some(hasDeclaration), false, '旧映射不写 tool-call 声明块')
  const firstCall = a.findIndex(e => e.type === 'tool/call')
  assert.equal(a.slice(0, firstCall).some(e => e.type === 'assistant/message'), false, '第 1 个工具调用之前没有 assistant 消息')
  const results = new Set(ofType(a, 'tool/result').map(e => e.data!.message!.source!.callId))
  assert.deepEqual(ofType(a, 'tool/call').map(e => e.data!.callId).filter(id => !results.has(id)), ['a-c4'])
})

test('T001：会话 A 的标题引用插入点之后的用户消息', () => {
  const a = events('ses_f035_fixture_a')
  const firstCall = a.find(e => e.type === 'tool/call')!.seq!
  const users = ofType(a, 'user/message').map(e => e.seq!)
  const later = ofType(a, 'session/title').flatMap(e => e.data!.messageSeqs!).filter(seq => seq > firstCall)
  assert.ok(later.length > 0 && later.every(seq => users.includes(seq)), '应有标题引用第 1 轮插入点之后的用户消息')
})

test('T001：会话 B 旧轮无声明块、续写轮有；崩溃补闭合带 sourceEventSeqs，指向插入点之后的 tool/call', () => {
  const b = events('ses_f035_fixture_b')
  const turnOf = (e: Row): number | undefined => e.data?.turn
  assert.equal(b.filter(e => (turnOf(e) ?? 0) <= 2).some(hasDeclaration), false, '第 1–2 轮由旧映射写入')
  assert.ok(b.filter(e => turnOf(e) === 3).some(hasDeclaration), '第 3 轮由修正后的映射写入')
  assert.deepEqual(ofType(b, 'step/start').map(e => [e.data!.turn, e.data!.step]), [[1, 1], [2, 2], [3, 1]])
  const closer = b.filter(e => e.sourceEventSeqs !== undefined)
  assert.equal(closer.length, 1)
  const target = b.find(e => e.seq === closer[0]!.sourceEventSeqs![0])!
  assert.equal(target.type, 'tool/call')
  assert.equal(target.data!.callId, 'b-c4')
  const firstCall = b.find(e => e.type === 'tool/call')!.seq!
  assert.ok(target.seq! > firstCall, '引用目标在第 1 轮插入点之后，修复须重映射')
})

test('T002 补：会话 C 接管后轮号从 1 重来（BUG-20261005004 之前），轮后的 workspace/changes 记着重复的轮号', () => {
  const c = events('ses_f035_fixture_c')
  assert.deepEqual(ofType(c, 'turn/start').map(e => e.data!.turn), [1, 1])
  assert.ok(c.some(e => e.type === 'session/end-seed'), '两轮之间有一次接管')
  assert.deepEqual(ofType(c, 'workspace/changes').map(e => e.data!.turn), [1, 1])
})

test('T001：来源提交已记录', () => {
  const source = readFileSync(join(ROOT, 'SOURCE'), 'utf8')
  assert.match(source, /^old-mapping-commit: [0-9a-f]{40}$/m)
  assert.match(source, /^dsh: 0\.1\.6-alpha\.2$/m)
})
