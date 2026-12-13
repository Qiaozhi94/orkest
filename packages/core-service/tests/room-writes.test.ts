/**
 * F011 T016（`FR-006`、`AC-014`；design §2「三条串行边界的分工」，DOC-019；§9「恢复路径只在 TaskLifecycle」）——Room 整行写方登记：
 * - core-service 里 `store.put('rooms', …)` 只出现在登记的写方里，且每个写方都在 `serializeRoomWrite` 链内现读现写；
 *   新增写方未登记即红（各走各的会互相覆盖：关闭的 commit_rooms 抹掉刚设的协调载体、改名被结束覆盖…）；
 * - Room 的创建只经 `putIfAbsent`（新建任务、新会话），不在链内；
 * - 把 Room 写回 `state: 'active'` 只有两条路：创建与随任务恢复（task-lifecycle.ts 的恢复路径）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const SRC = new URL('../src/', import.meta.url)
const files = readdirSync(SRC).filter(f => f.endsWith('.ts'))
const sourceOf = (f: string) => readFileSync(new URL(f, SRC), 'utf8')

/** 登记的 Room 整行写方：[文件, 写方所在函数 / 方法名]。 */
const WRITERS: readonly (readonly [string, string])[] = [
  ['room-writer.ts', 'setCoordinatorCarrier'],
  ['room-lifecycle.ts', 'renameRoom'],
  ['room-lifecycle.ts', 'setRoomLead'],
  // BUG-20261012008：归档 / 恢复只动 archived_at
  ['room-lifecycle.ts', 'archiveRoom'],
  ['room-lifecycle.ts', 'restoreRoom'],
  // F038：会话置顶只动 pinned
  ['room-lifecycle.ts', 'setPinned'],
  // F038：独立会话审批档只动 approval_tier
  ['room-lifecycle.ts', 'setApprovalTier'],
  ['room-lifecycle.ts', 'commitRoom'],
  ['room-lifecycle.ts', 'linkRoom'],
  ['auto-title.ts', 'autoTitleService'],
  ['task-lifecycle.ts', 'endRoom'],
  ['task-lifecycle.ts', 'reviveRoom'],
  // F043：独立会话的草稿目录记录只写一次（只动 scratch_path）
  ['scratch-workspace.ts', 'recordScratchPath'],
]

/** 包含该行的最近一个函数 / 方法声明名（往上找）。 */
function enclosing(lines: readonly string[], at: number): { name: string; body: string } {
  for (let i = at; i >= 0; i--) {
    const m = lines[i]!.match(/^\s*(?:export\s+)?(?:async\s+)?(?:function\s+)?#?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\(/u)
    if (m !== null && !/^\s*(if|for|while|return|await|const|let)\b/u.test(lines[i]!)) return { name: m[1]!, body: lines.slice(i, at + 1).join('\n') }
  }
  return { name: '', body: '' }
}

test('Room 整行写方都已登记且都在 serializeRoomWrite 链内', () => {
  const found: string[] = []
  for (const f of files) {
    const lines = sourceOf(f).split('\n')
    lines.forEach((line, i) => {
      if (!/\.put\('rooms',/u.test(line) || /^\s*(\*|\/\/)/u.test(line)) return
      const { name, body } = enclosing(lines, i)
      found.push(`${f}:${name}`)
      assert.ok(WRITERS.some(([wf, wn]) => wf === f && wn === name), `未登记的 Room 写方：${f}:${i + 1}（${name}）`)
      assert.ok(body.includes('serializeRoomWrite('), `${f}:${name} 的 Room 写不在 serializeRoomWrite 链内`)
    })
  }
  for (const [wf, wn] of WRITERS) assert.ok(found.includes(`${wf}:${wn}`), `登记的写方已不存在：${wf}:${wn}`)
})

test('Room 的创建只经 putIfAbsent（新建任务、新会话）', () => {
  const creators = files.filter(f => /putIfAbsent\([^)]*'rooms'/u.test(sourceOf(f))).sort()
  assert.deepEqual(creators, ['room-lifecycle.ts', 'tasks.ts'])
})

test("写回 state: 'active' 只在 Room 创建与随任务恢复的路径", () => {
  // 参与者也有 state: 'active'（带 participant_id），不算 Room。
  const roomActive = (f: string) => sourceOf(f).split('\n').some(l => l.includes("state: 'active'") && !l.includes('participant_id'))
  const hits = files.filter(roomActive).sort()
  // project-service.ts 写的是 Project 的 state，它不碰 Room。
  assert.deepEqual(hits, ['project-service.ts', 'room-lifecycle.ts', 'task-lifecycle.ts', 'tasks.ts'])
  const revive = sourceOf('task-lifecycle.ts').split('\n').filter(l => l.includes("state: 'active'"))
  assert.equal(revive.length, 1, '任务恢复路径只有一处写回 active')
})
