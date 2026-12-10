/**
 * F052 T032（`FR-009`, `FR-014`, `AC-007`；design §3「复核记录」、§7 第 2 条，#50）—— 期望行快照的重采门禁。
 *
 * 快照 `expected-rows.json` 的核验口径是「与快照一致」，不是「安全」：重采时直接拿新版本的 dump 当快照，新出现的危险行
 * （0.2.2 的 `tool-working-directory`、`agent-team` / `tool-agent-team`）就被一并认下，核验照样通过。所以旁设复核记录
 * `expected-rows.review.json`，本测试断言：
 * 1. 快照的每个版本键都有复核记录；
 * 2. 按 (id, 包名) 算出的「相对上一版本新增 / 换包的行」与记录里的 `added` **逐一相等**、每条都有理由；消失的行与 `removed` 相等；
 * 3. 快照（每个版本、每一档）与 `DISABLED_ROWS` 交集为空；
 * 4. 关闭名单里的每一行在真实 dump 夹具里都**在**（不留死补丁）且为关闭（不在启用集合）；
 * 5. 记录里的上一版本行集合与 git 历史里的那份快照相同，且该提交是 HEAD 的祖先。**只有**不在 git 工作树里或浅克隆时跳过，
 *    其余 git 错误（提交号 / 路径写错、提交不在本分支历史里）一律判红（F052-CODE-002：原先吞掉一切错误，写一个不存在的提交即可绕过）。
 *    ci:local 的副本目录不是 git 工作树：`tools/ci-local.sh` 导出 `ORKEST_SOURCE_GIT_DIR`（源工作树的 git 目录），本测试经
 *    `git --git-dir` 读对象，副本本身不变成 git 仓库（不影响其它步骤）；设了该变量就不再允许跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

import { DISABLED_ROWS, loadRowsSnapshot, parseDump } from '../src/index.ts'
import type { RowsSnapshot } from '../src/index.ts'
import { fixture } from './support/fake-dsh.ts'

interface VersionReview {
  readonly base: { readonly version: string; readonly source: string; readonly rows: Readonly<Record<string, string>> }
  readonly added: Readonly<Record<string, string>>
  readonly removed: readonly string[]
  readonly removed_reasons?: Readonly<Record<string, string>>
}

function loadReview(): Readonly<Record<string, VersionReview>> {
  const raw = JSON.parse(readFileSync(new URL('../expected-rows.review.json', import.meta.url), 'utf8')) as Record<string, unknown>
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !key.startsWith('$'))) as Record<string, VersionReview>
}

const TIERS = ['standard', 'auto'] as const

/** 某版本各档启用行的并集（id → 包名；同 id 在不同档包名不同即抛）。 */
function enabledOf(snapshot: RowsSnapshot, version: string): Map<string, string> {
  const out = new Map<string, string>()
  const snap = snapshot[version]
  assert.ok(snap, version)
  for (const tier of TIERS) {
    for (const [id, name] of Object.entries(snap[tier] ?? {})) {
      assert.equal(out.get(id) ?? name, name, `${version}：${id} 在不同档包名不同`)
      out.set(id, name)
    }
  }
  return out
}

/** 相对 base 新增或换包的行 id、消失的行 id（排序）。 */
function diffOf(current: ReadonlyMap<string, string>, base: Readonly<Record<string, string>>): { added: string[]; removed: string[] } {
  return {
    added: [...current].filter(([id, name]) => base[id] !== name).map(([id]) => id).sort(),
    removed: Object.keys(base).filter(id => !current.has(id)).sort(),
  }
}

/** 门禁本体（测试与变异用例共用）：返回全部违例。 */
function violationsOf(snapshot: RowsSnapshot, review: Readonly<Record<string, VersionReview>>, disabled: readonly string[]): string[] {
  const out: string[] = []
  for (const version of Object.keys(snapshot)) {
    const record = review[version]
    if (record === undefined) { out.push(`${version}：没有复核记录`); continue }
    const current = enabledOf(snapshot, version)
    const { added, removed } = diffOf(current, record.base.rows)
    const recorded = Object.keys(record.added).sort()
    for (const id of added.filter(a => !recorded.includes(a))) out.push(`${version}：新增行 ${id} 未登记复核理由`)
    for (const id of recorded.filter(r => !added.includes(r))) out.push(`${version}：复核记录登记了 ${id}，但它不是相对 ${record.base.version} 的新增行`)
    for (const [id, reason] of Object.entries(record.added)) if (reason.trim().length < 10) out.push(`${version}：${id} 的复核理由过短`)
    if (JSON.stringify([...record.removed].sort()) !== JSON.stringify(removed)) out.push(`${version}：消失的行 ${removed.join('、') || '（无）'} 与记录 ${[...record.removed].sort().join('、') || '（无）'} 不等`)
    for (const id of disabled.filter(d => current.has(d))) out.push(`${version}：快照与 DISABLED_ROWS 交集 ${id}`)
  }
  return out
}

test('F052 T032：快照的每个版本键都有复核记录；新增 / 换包的行与记录逐一相等且都有理由；消失的行与记录相等；快照 ∩ DISABLED_ROWS = ∅', () => {
  const snapshot = loadRowsSnapshot()
  const review = loadReview()
  assert.deepEqual(violationsOf(snapshot, review, DISABLED_ROWS), [])
  const record = review['0.2.2-rc.5']
  assert.ok(record)
  assert.deepEqual(Object.keys(record.added).sort(), ['deepseek-account', 'remote-access', 'tool-executor-native', 'web-deepseek-api', 'working-directory'])
  assert.deepEqual(record.removed, ['fs-observation-policy'])
  assert.match(record.added['web-deepseek-api'] ?? '', /照上游保留/u)
  assert.match(record.added['web-deepseek-api'] ?? '', /非 DeepSeek .*web_search.*按次计费/u, 'web-deepseek-api 写明计费差异（FR-014）')
})

test('F052 T032 变异：快照里塞一行 tool-agent-team（或别的新行）而不写复核记录即红——报出未登记的新增行与 DISABLED_ROWS 交集', () => {
  const snapshot = loadRowsSnapshot()
  const snap = snapshot['0.2.2-rc.5']
  assert.ok(snap)
  const planted: RowsSnapshot = { '0.2.2-rc.5': { ...snap, standard: { ...snap.standard, 'tool-agent-team': '@deepseek-ai/dsh-tool-agent-team' }, auto: { ...snap.auto, 'tool-agent-team': '@deepseek-ai/dsh-tool-agent-team' } } }
  assert.deepEqual(violationsOf(planted, loadReview(), DISABLED_ROWS), ['0.2.2-rc.5：新增行 tool-agent-team 未登记复核理由', '0.2.2-rc.5：快照与 DISABLED_ROWS 交集 tool-agent-team'])
  // 不在关闭名单里的新行（如下次升级新增的某个工具行）同样要登记。
  const other: RowsSnapshot = { '0.2.2-rc.5': { ...snap, standard: { ...snap.standard, 'tool-new-thing': '@deepseek-ai/dsh-tool-new-thing' } } }
  assert.deepEqual(violationsOf(other, loadReview(), DISABLED_ROWS), ['0.2.2-rc.5：新增行 tool-new-thing 未登记复核理由'])
  // 同 id 换包也算新增（按 (id, 包名)）。
  const renamed: RowsSnapshot = { '0.2.2-rc.5': { ...snap, standard: { ...snap.standard, 'tool-bash': '@deepseek-ai/dsh-tool-bash-persistent' }, auto: { ...snap.auto, 'tool-bash': '@deepseek-ai/dsh-tool-bash-persistent' } } }
  assert.deepEqual(violationsOf(renamed, loadReview(), DISABLED_ROWS), ['0.2.2-rc.5：新增行 tool-bash 未登记复核理由'])
  // 新版本键没有记录。
  assert.deepEqual(violationsOf({ ...snapshot, '0.2.3': snap }, loadReview(), DISABLED_ROWS), ['0.2.3：没有复核记录'])
  // 有行消失而记录没写（上一版本有的 tool-web 不见了）；记录登记了快照里已经没有的新增行。
  const { 'tool-web': _gone, 'web-deepseek-api': _new, ...rest } = snap.standard
  void _gone; void _new
  assert.deepEqual(violationsOf({ '0.2.2-rc.5': { standard: rest, auto: rest, config: snap.config } }, loadReview(), DISABLED_ROWS), [
    '0.2.2-rc.5：复核记录登记了 web-deepseek-api，但它不是相对 0.2.1-alpha.1 的新增行',
    '0.2.2-rc.5：消失的行 fs-observation-policy、tool-web 与记录 fs-observation-policy 不等',
  ])
})

test('F052 T032：关闭名单里的每一行都在真实 0.2.2 dump 夹具里（不留死补丁）且为关闭，不在启用集合；夹具的启用集合与快照相等', () => {
  const snap = loadRowsSnapshot()['0.2.2-rc.5']
  assert.ok(snap)
  for (const tier of ['standard', 'auto'] as const) {
    const rows = parseDump(fixture(`member-dump-${tier}.yml`, '/h'))
    for (const id of DISABLED_ROWS) {
      const hits = rows.filter(r => r.id === id)
      assert.equal(hits.length, 1, `${tier}：${id} 在 dump 里恰好一行（不在 = 死补丁，上游删了它）`)
      assert.equal(hits[0]?.disabled, true, `${tier}：${id} 为关闭`)
    }
    const enabled = Object.fromEntries(rows.filter(r => !r.disabled).map(r => [r.id, r.name]))
    assert.deepEqual(enabled, snap[tier], tier)
  }
})

const PKG_DIR = new URL('..', import.meta.url).pathname
/** ci:local 导出的源工作树 git 目录（副本不是 git 工作树）；没设则在包目录里按工作树找。 */
const SOURCE_GIT_DIR = process.env.ORKEST_SOURCE_GIT_DIR?.trim() || undefined
type Git = (args: readonly string[]) => string
const git: Git = args => execFileSync('git', SOURCE_GIT_DIR === undefined ? [...args] : ['--git-dir', SOURCE_GIT_DIR, ...args], { cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** 能不能核历史：只有「不在 git 工作树里」或「浅克隆」返回跳过原因；设了 ORKEST_SOURCE_GIT_DIR 时前者不算（必须能读）。其余情况返回 undefined（要核）。 */
function historySkipOf(run: Git): string | undefined {
  if (SOURCE_GIT_DIR === undefined) {
    let inside: string
    try { inside = run(['rev-parse', '--is-inside-work-tree']) } catch { return '不在 git 工作树里（ci:local 副本由 ORKEST_SOURCE_GIT_DIR 指向源 git 目录）' }
    if (inside !== 'true') return '不在 git 工作树里'
  }
  // 这一步出错（git 目录不可读等）不吞：抛出即红。
  if (run(['rev-parse', '--is-shallow-repository']) === 'true') return '浅克隆，拿不到历史对象'
  if (SOURCE_GIT_DIR === undefined && !existsSync(new URL('../../../docs/features', import.meta.url))) {
    return '公开仓独立快照历史，不含私有仓旧提交对象'
  }
  return undefined
}

/** 历史核对本体（测试与变异用例共用）：返回全部违例；git 报错一律转成违例，不跳过。 */
function historyViolationsOf(record: VersionReview, run: Git): string[] {
  // 路径到第一个空白或全角 / 半角左括号为止（source 后面跟着中文说明；原先 `\S+` 把「（标准档…）」也吞进路径，git show 必然失败又被吞成跳过——这条核对从未真正跑过）。
  const at = /^git ([0-9a-f]{7,40}):([^\s（(]+)/u.exec(record.base.source)
  if (at === null) return [`base.source 没写明 git 提交与路径：${record.base.source}`]
  const [, commit, path] = at as unknown as [string, string, string]
  const out: string[] = []
  try { run(['merge-base', '--is-ancestor', commit, 'HEAD']) } catch (e) { out.push(`base 提交 ${commit} 不是 HEAD 的祖先或不存在（${String((e as { stderr?: unknown }).stderr ?? e).trim()}）`) }
  let text: string
  try { text = run(['show', `${commit}:${path}`]) } catch (e) { out.push(`读不出 ${commit}:${path}（${String((e as { stderr?: unknown }).stderr ?? e).trim()}）`); return out }
  const historic = (JSON.parse(text) as Record<string, { standard: Record<string, string>; auto: Record<string, string> } | undefined>)[record.base.version]
  if (historic === undefined) return [...out, `${commit}:${path} 里没有 ${record.base.version} 键`]
  if (JSON.stringify(record.base.rows) !== JSON.stringify(historic.standard)) out.push(`base.rows 与 ${commit} 的 ${record.base.version} 标准档不同`)
  if (JSON.stringify(historic.auto) !== JSON.stringify(historic.standard)) out.push(`${commit} 的 ${record.base.version} 标准 / 自动两档不同（base 共用一份不成立）`)
  return out
}

test('F052 T032：复核记录里的上一版本行集合与 git 历史里的那份快照相同、base 提交是 HEAD 的祖先（只在非 git 工作树 / 浅克隆时跳过）', t => {
  const record = loadReview()['0.2.2-rc.5']
  assert.ok(record)
  const skip = historySkipOf(git)
  if (skip !== undefined) { t.skip(skip); return }
  assert.deepEqual(historyViolationsOf(record, git), [])
})

test('F052-CODE-002 变异：base.source 写成不存在的提交 / 错误路径 / 改动 base.rows 即红（不当成浅克隆跳过）', t => {
  const record = loadReview()['0.2.2-rc.5']
  assert.ok(record)
  const skip = historySkipOf(git)
  if (skip !== undefined) { t.skip(skip); return }
  const bogus = historyViolationsOf({ ...record, base: { ...record.base, source: 'git 0123456789abcdef0123456789abcdef01234567:packages/executor-dsh-native/expected-rows.json' } }, git)
  assert.ok(bogus.some(v => v.includes('不是 HEAD 的祖先或不存在')), bogus.join('\n'))
  assert.ok(bogus.some(v => v.includes('读不出')), bogus.join('\n'))
  const commit = /^git ([0-9a-f]+):/u.exec(record.base.source)?.[1] ?? ''
  assert.deepEqual(historyViolationsOf({ ...record, base: { ...record.base, source: `git ${commit}:packages/executor-dsh-native/no-such.json` } }, git).map(v => v.slice(0, 4)), ['读不出 '])
  assert.deepEqual(historyViolationsOf({ ...record, base: { ...record.base, rows: { ...record.base.rows, 'tool-agent-team': '@deepseek-ai/dsh-tool-agent-team' } } }, git), [`base.rows 与 ${commit} 的 0.2.1-alpha.1 标准档不同`])
  // 只有 rev-parse 判定为非工作树 / 浅克隆才跳过；别的 git 错误照样抛（不被吞成跳过）。
  if (SOURCE_GIT_DIR === undefined) assert.equal(historySkipOf(() => { throw new Error('not a git repository') }), '不在 git 工作树里（ci:local 副本由 ORKEST_SOURCE_GIT_DIR 指向源 git 目录）')
  assert.equal(historySkipOf(args => (args.includes('--is-shallow-repository') ? 'true' : 'true')), '浅克隆，拿不到历史对象')
  assert.throws(() => historySkipOf(args => { if (args.includes('--is-shallow-repository')) throw new Error('fatal: bad git dir'); return 'true' }), /bad git dir/u)
})
