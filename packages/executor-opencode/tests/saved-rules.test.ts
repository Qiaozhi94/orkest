/**
 * F040-CODE-027 —— 用户在 OpenCode 里保存的「总是允许」：拉起前与每轮之前只读查询该工作目录所属 project 的规则。
 * 夹具是临时目录里按 2.1.1 表结构建的库（测试自己写夹具库；被测代码只读打开），从不碰用户的 OpenCode 库。
 * - 没有规则 → 不提示；标准档有规则 → 结论事件（Room 提示一行）；严格档有规则 → 不可用（拉起前与续派都拦）；
 * - 读不出（库坏、表不对、目录没记录过）→ 未知（提示、不阻塞）；库文件不存在 / `:memory:` → 没有规则；
 * - 结构：库只经 `openReadOnly` 打开，固定 `readOnly: true`，SQL 只有 SELECT。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { ExecutorServiceError, savedAllowRulesOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { OpencodeProfile, clearCommandsOf, createOpencodeAdapter, openReadOnly, opencodeDbPath, readSavedAllowRules, savedRulesGate, savedRulesUnavailable } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'

interface World { readonly home: string; readonly db: string; readonly repo: string; readonly env: Record<string, string> }

/** 家目录 + 数据目录里的夹具库 + 一个 git 工作目录（子目录作工作区）；`rules` 写进该 project。 */
function world(rules: readonly [string, string][] = [], options: { record?: boolean } = {}): World {
  const home = mkdtempSync(join(tmpdir(), 'c027-home-'))
  const data = join(home, 'data')
  mkdirSync(join(data, 'opencode'), { recursive: true })
  const repo = join(home, 'repo')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(join(repo, 'pkg'), { recursive: true })
  const db = join(data, 'opencode', 'opencode.db')
  const w = new DatabaseSync(db)
  w.exec('CREATE TABLE project (id text PRIMARY KEY, worktree text NOT NULL, vcs text); CREATE TABLE project_directory (project_id text NOT NULL, directory text NOT NULL, type text, PRIMARY KEY (project_id, directory)); CREATE TABLE permission (id text PRIMARY KEY, project_id text NOT NULL, action text NOT NULL, resource text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)')
  w.prepare('INSERT INTO project VALUES (?, ?, ?)').run('global', '/', null)
  w.prepare('INSERT INTO project VALUES (?, ?, ?)').run('p-other', join(home, 'other'), 'git')
  w.prepare('INSERT INTO permission VALUES (?, ?, ?, ?, 1, 1)').run('psv_o', 'p-other', 'shell', 'rm *')
  if (options.record !== false) {
    w.prepare('INSERT INTO project VALUES (?, ?, ?)').run('p-repo', '/moved/elsewhere', 'git')
    w.prepare('INSERT INTO project_directory VALUES (?, ?, ?)').run('p-repo', repo, null)
  }
  rules.forEach(([action, resource], i) => { w.prepare('INSERT INTO permission VALUES (?, ?, ?, ?, ?, ?)').run(`psv_${String(i)}`, 'p-repo', action, resource, i, i) })
  w.close()
  return { home, db, repo, env: { XDG_DATA_HOME: data } }
}

const query = (w: World, workspace = join(w.repo, 'pkg')) => readSavedAllowRules({ workspace, env: w.env, home: w.home })
const snapshot = (dir: string): string => readdirSync(dir).sort().map(name => `${name}:${String(statSync(join(dir, name)).size)}:${String(statSync(join(dir, name)).mtimeMs)}`).join('|')

test('CODE-027：没有已保存的规则 → none（不提示）；别的 project 的规则不算', async () => {
  assert.deepEqual(await query(world()), { status: 'none' })
})

test('CODE-027：工作目录（版本库子目录）所属 project 的规则 → found；只保留影响审批的动作，旧名照别名归并', async () => {
  const w = world([['shell', 'npm test'], ['read', '*'], ['bash', 'git *'], ['edit', 'src/*'], ['shell', 'npm test']])
  assert.deepEqual(await query(w), { status: 'found', rules: [{ action: 'shell', resource: 'npm test', ids: ['psv_0', 'psv_4'] }, { action: 'bash', resource: 'git *', ids: ['psv_2'] }, { action: 'edit', resource: 'src/*', ids: ['psv_3'] }] })
})

test('CODE-027：标准档有规则 → 照常拉起，每轮结论事件记到该轮；严格档有规则 → 拉起前不可用（原因列出规则、叫用户去 OpenCode 清除）', async () => {
  const w = world([['shell', 'npm test']])
  const gate = await savedRulesGate({ workspace: w.repo, env: w.env, home: w.home, tier: 'standard' })
  const saved = savedAllowRulesOf({ ...(await gate(undefined)), at: 0, elapsedMs: 0 } as ExecutorEvent)
  assert.deepEqual(saved, { status: 'found', rules: [{ action: 'shell', resource: 'npm test' }] }, '事件不带规则 id')
  await assert.rejects(gate('strict'), (error: unknown) => error instanceof ExecutorServiceError && error.code === 'protocol' && /shell `npm test`/u.test(error.message), '续派带严格档同样拦')
  await assert.rejects(savedRulesGate({ workspace: w.repo, env: w.env, home: w.home, tier: 'strict' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'protocol')
    assert.match(error.message, /你在 OpenCode 里为本项目保存过「总是允许」：shell `npm test`。严格档要求每次调用都经审批，这些调用不会出审批卡。请在终端运行下面的命令清除后再派工/u)
    assert.match(error.message, /`opencode api --standalone permission\.saved\.remove --param id=psv_0（2\.x）`；`opencode db "DELETE FROM permission WHERE id = 'psv_0'"（1\.x）`/u, '主版本未知时两种命令都给')
    return true
  })
  const empty = world()
  assert.equal(typeof (await savedRulesGate({ workspace: empty.repo, env: empty.env, home: empty.home, tier: 'strict' })), 'function', '严格档没有规则照常')
})

test('CODE-027：读不出 → unknown（不抛、不阻塞，严格档也照常拉起）——库坏 / 表不对 / 目录没记录过 / 打开出错', async () => {
  const broken = world()
  writeFileSync(broken.db, 'not a sqlite database at all, just text padding'.repeat(200))
  assert.equal((await query(broken)).status, 'unknown')
  const noTable = world()
  const w = new DatabaseSync(noTable.db)
  w.exec('DROP TABLE permission')
  w.close()
  assert.match((await query(noTable) as { reason: string }).reason, /读不出 OpenCode 库/u)
  const unrecorded = world([['shell', '*']], { record: false })
  assert.match((await query(unrecorded) as { reason: string }).reason, /OpenCode 还没记录过目录 .*repo，无法确定它对应的项目/u)
  const failing = await readSavedAllowRules({ workspace: unrecorded.repo, env: unrecorded.env, home: unrecorded.home, open: () => Promise.reject(new Error('EACCES')) })
  assert.deepEqual(failing, { status: 'unknown', reason: '读不出 OpenCode 库：EACCES' })
  const gate = await savedRulesGate({ workspace: broken.repo, env: broken.env, home: broken.home, tier: 'strict' })
  assert.equal(savedAllowRulesOf({ ...(await gate(undefined)), at: 0, elapsedMs: 0 } as ExecutorEvent)?.status, 'unknown')
})

test('CODE-027：库路径照 OpenCode——OPENCODE_DB 绝对 / 相对（数据目录下）/ :memory:，XDG_DATA_HOME；库文件不存在 → none', async () => {
  assert.equal(opencodeDbPath({}, '/h'), '/h/.local/share/opencode/opencode.db')
  assert.equal(opencodeDbPath({ XDG_DATA_HOME: '/x' }, '/h'), '/x/opencode/opencode.db')
  assert.equal(opencodeDbPath({ OPENCODE_DB: 'alt.db' }, '/h'), '/h/.local/share/opencode/alt.db')
  assert.equal(opencodeDbPath({ OPENCODE_DB: '/abs/o.db' }, '/h'), '/abs/o.db')
  assert.equal(opencodeDbPath({ OPENCODE_DB: ':memory:' }, '/h'), undefined)
  const w = world([['shell', '*']])
  assert.deepEqual(await readSavedAllowRules({ workspace: w.repo, env: { ...w.env, OPENCODE_DB: ':memory:' }, home: w.home }), { status: 'none' })
  assert.deepEqual(await readSavedAllowRules({ workspace: w.repo, env: { XDG_DATA_HOME: join(w.home, 'nowhere') }, home: w.home }), { status: 'none' })
})

test('CODE-027：只读——查询前后库目录（文件集合、大小、mtime）不变；只读句柄写不进去', async () => {
  const w = world([['shell', 'npm test']])
  const dir = join(w.home, 'data', 'opencode')
  const before = snapshot(dir)
  await query(w)
  assert.equal(snapshot(dir), before, '不建 -wal / -shm、不改库文件')
  const db = await openReadOnly(w.db)
  assert.throws(() => db.all("INSERT INTO permission VALUES ('x', 'p-repo', 'shell', '*', 1, 1)"), /readonly/iu)
  db.close()
})

test('CODE-027 结构：OpenCode 库只经 openReadOnly 打开（readOnly: true），整个包只有这一处碰 node:sqlite，SQL 只有 SELECT', () => {
  const src = (name: string): string => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8')
  const files = (dir: string): string[] => readdirSync(new URL(`../src/${dir}`, import.meta.url), { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(`${dir}${e.name}/`) : e.name.endsWith('.ts') ? [`${dir}${e.name}`] : [])
  const touching = files('').filter(name => /node:sqlite|DatabaseSync/u.test(src(name)))
  assert.deepEqual(touching, ['saved-rules.ts'])
  const code = src('saved-rules.ts')
  assert.deepEqual(code.match(/new DatabaseSync\([^)]*\)/gu), ['new DatabaseSync(path, { readOnly: true, timeout: 1000 })'])
  const sql = [...code.matchAll(/db\.all\('([^']*)'/gu)].map(m => m[1] ?? '')
  assert.equal(sql.length, 3)
  for (const statement of sql) assert.match(statement, /^SELECT /u)
  assert.doesNotMatch(code, /\.exec\(|INSERT|UPDATE|DELETE|CREATE|PRAGMA|ATTACH/u)
})

test('CODE-027 档案：1.x 拉起计划带每轮检查；严格档有规则 → prepareLaunch 拒绝且不跑 agent list（先查后备计划）', async () => {
  const w = world([['shell', 'npm test']])
  const runner = new FakeRunner()
  const profile = new OpencodeProfile({ runner, home: w.home, hostEnv: w.env })
  await assert.rejects(profile.prepareLaunch({ workspace: w.repo, approvalTier: 'strict' }), (error: unknown) => error instanceof ExecutorServiceError && /shell `npm test`/u.test(error.message))
  assert.equal(runner.runs.filter(r => r.argv.includes('agent')).length, 0)
  const plan = await profile.prepareLaunch({ workspace: w.repo, approvalTier: 'standard' })
  assert.equal(typeof plan.beforeTurn, 'function')
  assert.equal(savedAllowRulesOf({ ...(await plan.beforeTurn?.(undefined)), at: 0, elapsedMs: 0 } as ExecutorEvent)?.status, 'found')
})

test('BUG-20261023002：清除命令按主版本给（2.x `opencode api --standalone … remove`，1.x `opencode db "DELETE …"`），id 只放行 OpenCode 生成的形状', () => {
  const rules = [{ action: 'shell', resource: 'npm test', ids: ['psv_a1', 'psv_a1', "x'; DROP TABLE permission; --"] }, { action: 'edit', resource: '*', ids: ['psv_b2'] }]
  assert.deepEqual(clearCommandsOf(rules, 2), ['opencode api --standalone permission.saved.remove --param id=psv_a1', 'opencode api --standalone permission.saved.remove --param id=psv_b2'])
  assert.deepEqual(clearCommandsOf(rules, 1), [`opencode db "DELETE FROM permission WHERE id = 'psv_a1'"`, `opencode db "DELETE FROM permission WHERE id = 'psv_b2'"`])
  assert.deepEqual(clearCommandsOf([{ action: 'shell', resource: '*' }], 2), [])
  assert.match(savedRulesUnavailable([{ action: 'shell', resource: '*' }], 2).message, /permission\.saved\.list` 查 id/u, '给不出 id 时说明怎么查')
})

test('BUG-20261023002 档案：严格档拒绝原因带本机主版本的清除命令（1.x 档案 → opencode db）', async () => {
  const w = world([['shell', 'npm test']])
  const profile = new OpencodeProfile({ runner: new FakeRunner(), home: w.home, hostEnv: w.env })
  await assert.rejects(profile.prepareLaunch({ workspace: w.repo, approvalTier: 'strict' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.match(error.message, /`opencode db "DELETE FROM permission WHERE id = 'psv_0'"`/u)
    assert.doesNotMatch(error.message, /opencode api/u)
    return true
  })
})

test('CODE-027 适配器：交付档经 open 传到档案（严格档有规则 → open 拒绝、不拉起）；标准档首轮之前记结论、再发 prompt', async () => {
  const w = world([['shell', 'npm test']])
  const runner = new FakeRunner()
  const { adapter } = createOpencodeAdapter({ runner, home: w.home, hostEnv: w.env })
  await assert.rejects(adapter.open({ executionId: 'e0', workspace: w.repo, prompt: 'hi', approvalTier: 'strict' }), (error: unknown) => error instanceof ExecutorServiceError && /shell `npm test`/u.test(error.message))
  assert.equal(runner.spawns.length, 0)
  const events = drain((await adapter.open({ executionId: 'e1', workspace: w.repo, prompt: 'hi', approvalTier: 'standard' })).events)
  await waitFor(() => (runner.spawns[0]?.proc.requests('session/prompt').length ?? 0) === 1)
  const saved = events.map(e => savedAllowRulesOf(e)).find(v => v !== undefined)
  assert.deepEqual(saved, { status: 'found', rules: [{ action: 'shell', resource: 'npm test' }] }, '事件不带规则 id')
})
