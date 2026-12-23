/**
 * F014 T025（design §5 登记制门禁；与 #38 `effective-task-registry` 同法）：`core-domain/src` 与 `core-service/src` 每一处 `.submitted_at` 读取须登记。
 * - `A` 推进判定：所在文件须调用 `advancesScope`，且该行的同一语句里经它判定；
 * - `D` 显示 / 活动时间；`W` 写入 / 类型声明；`F` 事实判定（这条派工是否交付过，与作用域推进无关，如 F012 的锁定）。
 * 新增一处未登记即红；登记了却不存在也红；A 类删掉谓词即红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..', '..')
const SCANNED = ['core-domain/src', 'core-service/src']
const READ = /\.submitted_at\b|\bsubmitted_at\?*:/u
const COMMENT = /^\s*(\*|\/\*|\/\/)/u

type Cls = 'A' | 'D' | 'W' | 'F'
const REGISTRY: Readonly<Record<string, Cls>> = {
  'core-domain/src/scope-advance.ts:d.submitted_at !== undefined && d.purpose': 'A',
  'core-domain/src/project-locks.ts:d.submitted_at !== undefined': 'F',
  // F043：旧工作判定（是否交给过执行器；摘要派工也算——它确实在该目录里跑过，与项目锁同口径）
  'core-domain/src/scratch-scope.ts:return d.submitted_at !== undefined': 'F',
  'core-domain/src/scope-advance.ts:readonly submitted_at?: string': 'W',
  'core-domain/src/adoption.ts:readonly submitted_at?: string': 'W',
  'core-domain/src/adoption.ts:advancesScope(e) && (e.submitted_at ?? ': 'A',
  'core-domain/src/adoption.ts:(a.submitted_at ?? ': 'D',
  'core-domain/src/attention-derive.ts:advancesScope(x) && (x.submitted_at ?? ': 'A',
  'core-domain/src/combo-state.ts:d.submitted_at ?? d.created_at': 'D',
  'core-domain/src/dispatch-rules.ts:isSubjectCandidate({ submitted_at: d.submitted_at, purpose: d.purpose })': 'D',
  'core-domain/src/dispatch-rules.ts:d.state === \'failed\' && d.submitted_at === undefined': 'F',
  'core-domain/src/dispatch-rules.ts:d.submitted_at ?? d.created_at': 'D',
  'core-domain/src/model.ts:readonly submitted_at?: string': 'W',
  'core-domain/src/projection.ts:d.submitted_at !== undefined': 'D',
  "core-domain/src/projection.ts:fact('submitted', d.submitted_at": 'D',
  'core-domain/src/projection.ts:d.settled_at ?? d.submitted_at ?? d.created_at': 'D',
  'core-service/src/adoption.ts:x.submitted_at === undefined ? {} : { submitted_at: x.submitted_at }': 'W',
  'core-service/src/capability-entries.ts:submitted_at': 'D',
  'core-service/src/capability-read.ts:d.submitted_at === undefined ? {} : { submittedAt: d.submitted_at }': 'D',
  'core-service/src/coordinator.ts:Date.parse(submitted.submitted_at ?? ': 'A',
  'core-service/src/delivery.ts:submitted_at: at': 'W',
  'core-service/src/reconcile.ts:submitted_at: deps.now()': 'W',
  'core-service/src/review-context.ts:execution.started_at ?? d.submitted_at': 'F',
  'core-service/src/review-context.ts:e.started_at ?? prior?.submitted_at': 'F',
  'core-service/src/replay.ts:advancesScope(x) && Date.parse(x.submitted_at ?? ': 'A',
  'core-service/src/room-list.ts:later(later(activity, d.submitted_at), d.settled_at)': 'D',
  'core-service/src/room-follow-types.ts:readonly submitted_at?: string': 'W',
  'core-service/src/room-follow.ts:d.submitted_at === undefined ? {} : { submitted_at: d.submitted_at }': 'D',
  'core-service/src/room-follow.ts:if (d.settled_at !== undefined && d.submitted_at !== undefined) latestSettled = d.dispatch_id': 'D',
  'core-service/src/wind-down.ts:d.submitted_at ?? d.created_at': 'D',
}

function sources(dir: string): readonly string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(e => {
    if (e.isDirectory()) return sources(`${dir}/${e.name}`)
    return e.name.endsWith('.ts') || e.name.endsWith('.tsx') ? [`${dir}/${e.name}`] : []
  })
}

test('每一处 submitted_at 读取都已登记；登记项都存在', () => {
  const lines = SCANNED.flatMap(sources).flatMap(f => readFileSync(join(ROOT, f), 'utf8').split('\n').map(text => ({ f, text })))
  const reads = lines.filter(l => READ.test(l.text) && !COMMENT.test(l.text))
  const keys = Object.keys(REGISTRY)
  const unregistered = reads.filter(l => !keys.some(k => { const at = k.indexOf(':'); return l.f === k.slice(0, at) && l.text.includes(k.slice(at + 1)) }))
  assert.deepEqual(unregistered.map(l => `${l.f}: ${l.text.trim().slice(0, 120)}`), [], '未登记的 submitted_at 读取：判是不是「作用域已推进」——是就经 advancesScope 并登记 A，否则登记 D / W')
  const stale = keys.filter(k => { const at = k.indexOf(':'); const f = k.slice(0, at); const s = k.slice(at + 1); return !reads.some(l => l.f === f && l.text.includes(s)) })
  assert.deepEqual(stale, [], '登记项已不存在')
})

test('A 类：所在文件仍 import / 定义谓词', () => {
  for (const [k, cls] of Object.entries(REGISTRY)) {
    if (cls !== 'A') continue
    const f = k.slice(0, k.indexOf(':'))
    assert.match(readFileSync(join(ROOT, f), 'utf8'), /advancesScope/u, f)
  }
})
