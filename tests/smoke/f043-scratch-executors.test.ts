/**
 * F043 T014（`FR-008`、`AC-009`、`NFR-003`）—— 真实 CLI 冒烟：真实 dsh + 真实执行器（Claude Code、Codex、OpenCode；zcode 只记录），
 * 无项目任务在各自的草稿目录（非 git、初始为空）里首派写文件、续派读回；支持续接的三个重启后接管、留在原会话原目录；zcode
 * （`resume: false`）重启后换新会话、仍在草稿目录。启动目录（全局目录）不出现成员写的文件。用户 CLI 配置 sha256 不变；
 * `~/.claude.json` 只允许多出本次草稿目录对应的 projects 条目（F043-DOC-008）。dsh 原生成员见 `f043-scratch-dsh-native.test.ts`。
 *
 * 判定只看成员写下 / 读回的随机标记与 Core 的事实。花 CLI 额度：只在 `ORKEST_SMOKE=1` 时跑；隔离 `DSH_HOME`、随机端口。
 * CLI 不在线或没有可用组合时写明原因跳过，不计为通过。OpenCode 的插件配置处理同 `f012-project-workspace.test.ts`。
 */
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { callRemote } from '../../e2e/support/remote.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { smokeCliSkip } from '../../e2e/support/smoke-cli-selection.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { comboOf, runDispatch } from './support/f018-smoke.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing()
const USER_CONFIGS = ['.codex/config.toml', '.zcode/cli/config.json', '.config/opencode/opencode.json', '.config/opencode/opencode.jsonc', '.claude/settings.json']

type Exec = 'claude-code' | 'codex' | 'opencode' | 'zcode'
const EXECUTORS: readonly { readonly id: Exec; readonly preferred: readonly string[]; readonly resumes: boolean }[] = [
  { id: 'claude-code', preferred: ['haiku', 'sonnet'], resumes: true },
  { id: 'codex', preferred: ['gpt-5.6-luna'], resumes: true },
  { id: 'opencode', preferred: ['opencode-go/deepseek-v4.1-flash'], resumes: true },
  { id: 'zcode', preferred: [], resumes: false },
]

interface Member { readonly id: Exec; readonly resumes: boolean; readonly comboRef: string; readonly roomId: string; readonly scratch: string; readonly marker: string; readonly session: string }

const root = realpathSync(mkdtempSync(join(tmpdir(), 'f043-smoke-')))
const members: Member[] = []
const shaBefore = new Map<string, string>()
let claudeProjectsBefore = new Set<string>()
const sha = (rel: string): string => {
  const file = join(homedir(), rel)
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'absent'
}
const claudeProjectKeys = (): string[] => {
  const file = join(homedir(), '.claude.json')
  if (!existsSync(file)) return []
  try { return Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, unknown> }).projects ?? {}) } catch { return [] }
}

let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined

function pluginlessOpencodeConfig(): void {
  const source = join(homedir(), '.config/opencode/opencode.jsonc')
  if (!existsSync(source) || process.env.OPENCODE_CONFIG !== undefined) return
  const copy = join(root, 'opencode.jsonc')
  writeFileSync(copy, readFileSync(source, 'utf8').replace(/^\s*"plugin"\s*:\s*\[[^\]]*\],?\s*$/mu, ''), { mode: 0o600 })
  process.env.OPENCODE_CONFIG = copy
}

interface Rejected { readonly ok: false; readonly code: string; readonly message: string }
function must<T>(what: string, value: T | Rejected): T {
  if (typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false) throw new Error(`${what}：${(value as Rejected).code} ${(value as Rejected).message}`)
  return value as T
}

interface Facts { readonly session: string; readonly rotatedFrom?: string; readonly workspace?: string; readonly answer: string; readonly state: string; readonly failure?: string }

async function dispatchTo(pg: Page, roomId: string, comboRef: string, body: string, at: string): Promise<Facts> {
  const run = await runDispatch(pg, { roomId, comboRef, body, onPending: () => ({ decision: 'allow' }), timeoutMs: 300_000 })
  assert.equal(run.timedOut, false, `${at} 超时`)
  const view = must('roomView', await callRemote<{ dispatches: readonly { dispatch_id: string; workspace_path?: string }[]; executions: readonly { dispatch_id: string; executor_session_id: string; rotated_from_session_id?: string }[] } | Rejected>(pg, 'orkestProjection/roomView', { input: { roomId } }))
  const exec = view.executions.filter(e => e.dispatch_id === run.dispatchId).at(-1)
  const workspace = view.dispatches.find(d => d.dispatch_id === run.dispatchId)?.workspace_path
  return {
    session: exec?.executor_session_id ?? '', answer: run.answer, state: run.dispatch.state,
    ...(run.dispatch.failure_code === undefined ? {} : { failure: run.dispatch.failure_code }),
    ...(exec?.rotated_from_session_id === undefined ? {} : { rotatedFrom: exec.rotated_from_session_id }),
    ...(workspace === undefined ? {} : { workspace }),
  }
}

const writePrompt = (marker: string): string => `@成员 这是一次连通性检查。请在当前工作目录创建文件 note.txt，内容只有一行：${marker}。完成后只回复 done，不要做别的事。`
const readPrompt = '@成员 请读取当前工作目录下的 note.txt，只回复文件内容，不要做别的事，不要修改任何文件。'

before(async () => {
  if (SKIP !== undefined) return
  for (const rel of USER_CONFIGS) shaBefore.set(rel, sha(rel))
  claudeProjectsBefore = new Set(claudeProjectKeys())
  if (smokeCliSkip('opencode') === undefined) pluginlessOpencodeConfig()
  dsh = await startDsh({ executors: 'real', opencode: true, zcode: true })
  browser = await chromium.launch()
  page = await browser.newPage()
  await page.goto(dsh.url)
}, { timeout: 300_000 })

after(async () => {
  await browser?.close()
  await dsh?.stop()
  for (const m of members) {
    if (m.id !== 'opencode') continue
    try { execFileSync('opencode', ['session', 'delete', m.session, '--standalone'], { timeout: 60_000, stdio: 'ignore' }) } catch { /* 删不掉留给用户，不影响判定 */ }
  }
  rmSync(root, { recursive: true, force: true })
}, { timeout: 120_000 })

for (const { id, preferred, resumes } of EXECUTORS) {
  test(`${id}：无项目任务在自己的草稿目录（非 git、初始为空）首派写文件、续派读回；启动目录不出现文件（AC-009）`, { skip: realClaudeSkip(id) ?? smokeCliSkip(id) ?? SKIP, timeout: 900_000 }, async (t: TestContext) => {
    const pg = page as Page
    const comboRef = await comboOf(pg, id, preferred)
    if (comboRef === undefined) { t.skip(`${id} 没有可用组合（未安装 / 未登录 / 隔离预检不过）：跳过，不计为通过`); return }
    const created = must('createTask', await callRemote<{ task: { task_id: string }; room: { room_id: string } } | Rejected>(pg, 'orkestTasks/createTask', { input: { goal: `F043 ${id} 草稿目录冒烟`, idempotencyKey: randomUUID() } }))
    const marker = `M${randomBytes(8).toString('hex')}`
    const first = await dispatchTo(pg, created.room.room_id, comboRef, writePrompt(marker), `${id} 首派`)
    assert.equal(first.state, 'settled', `${id} 首派没有正常结束：${first.failure ?? ''}`)
    const scratch = first.workspace ?? ''
    assert.match(scratch, new RegExp(`orkest/scratch/task-${created.task.task_id}$`, 'u'), '派工记录是该任务的草稿目录')
    const home = process.env.DSH_HOME
    if (home !== undefined) assert.ok(scratch.startsWith(realpathSync(home)) || scratch.startsWith(home), `草稿目录在隔离 DSH_HOME 下：${scratch}`)
    assert.equal(existsSync(join(scratch, '.git')), false, '草稿目录不是 git 仓库')
    assert.match(readFileSync(join(scratch, 'note.txt'), 'utf8'), new RegExp(marker, 'u'), '成员写在草稿目录')
    assert.equal(existsSync(join((dsh as Dsh).root, 'workspace', 'note.txt')), false, '启动目录（全局目录）没有成员写的文件')
    const again = await dispatchTo(pg, created.room.room_id, comboRef, readPrompt, `${id} 续派`)
    assert.equal(again.state, 'settled', `${id} 续派没有正常结束：${again.failure ?? ''}`)
    assert.equal(again.workspace, scratch, '续派留在草稿目录')
    assert.match(again.answer, new RegExp(marker, 'u'), '续派读回了首派写的文件')
    assert.equal(again.session, first.session, '续派留在原会话')
    members.push({ id, resumes, comboRef, roomId: created.room.room_id, scratch, marker, session: first.session })
  })
}

test('claude-code · 严格档在草稿目录（F043-CODE-002，FR-008）：写文件来问，拒绝后草稿目录里没有这个文件', { skip: realClaudeSkip('claude-code') ?? SKIP, timeout: 900_000 }, async (t: TestContext) => {
  const pg = page as Page
  const comboRef = await comboOf(pg, 'claude-code', ['haiku', 'sonnet'])
  if (comboRef === undefined) { t.skip('claude-code 没有可用组合：跳过，不计为通过'); return }
  const created = must('createTask', await callRemote<{ task: { task_id: string }; room: { room_id: string } } | Rejected>(pg, 'orkestTasks/createTask', { input: { goal: 'F043 claude 严格档草稿目录', idempotencyKey: randomUUID(), approvalTier: 'strict' } }))
  const run = await runDispatch(pg, { roomId: created.room.room_id, comboRef, body: writePrompt(`S${randomBytes(6).toString('hex')}`), onPending: () => ({ decision: 'deny' }), timeoutMs: 300_000 })
  assert.equal(run.timedOut, false)
  assert.ok(run.pending.length >= 1, `严格档写文件来问：${JSON.stringify(run.pending)}`)
  const view = must('roomView', await callRemote<{ dispatches: readonly { dispatch_id: string; workspace_path?: string }[] } | Rejected>(pg, 'orkestProjection/roomView', { input: { roomId: created.room.room_id } }))
  const scratch = view.dispatches.find(d => d.dispatch_id === run.dispatchId)?.workspace_path ?? ''
  assert.match(scratch, new RegExp(`orkest/scratch/task-${created.task.task_id}$`, 'u'))
  assert.equal(existsSync(join(scratch, 'note.txt')), false, '拒绝后没有写出文件')
})

test('重启后：支持续接的三个接管、留在原会话与草稿目录；zcode 换新会话、仍在草稿目录（AC-009）', { skip: SKIP, timeout: 1_200_000 }, async (t: TestContext) => {
  if (members.length === 0) { t.skip('没有跑起来的执行器，跳过，不计为通过'); return }
  await (dsh as Dsh).restart(undefined, { samePort: true })
  const pg = page as Page
  await pg.goto((dsh as Dsh).url)
  for (const m of members) {
    const facts = await dispatchTo(pg, m.roomId, m.comboRef, readPrompt, `${m.id} 重启后续派`)
    assert.equal(facts.state, 'settled', `${m.id} 重启后续派没有正常结束：${facts.failure ?? ''}`)
    assert.equal(facts.workspace, m.scratch, `${m.id} 仍在草稿目录`)
    assert.match(facts.answer, new RegExp(m.marker, 'u'), `${m.id} 读回草稿目录里的文件`)
    if (m.resumes) {
      assert.equal(facts.session, m.session, `${m.id} 接管，不换会话`)
      assert.equal(facts.rotatedFrom, undefined)
    } else {
      assert.notEqual(facts.session, m.session, `${m.id} 没有跨进程续接，换新会话`)
    }
  }
})

test('用户 CLI 配置 sha256 不变；~/.claude.json 只多出草稿目录对应的 projects 条目（F043-DOC-008，#17、#24）', { skip: SKIP }, () => {
  for (const [rel, before] of shaBefore) assert.equal(sha(rel), before, `${rel} 被改写`)
  const added = claudeProjectKeys().filter(k => !claudeProjectsBefore.has(k))
  for (const key of added) assert.ok(members.some(m => key === m.scratch), `~/.claude.json 多出非草稿目录的条目：${key}`)
})
