/**
 * F012 T105（`NFR-005`、`SC-003`、`AC-013`）—— 真实 CLI 冒烟：真实 dsh + 四个真实执行器，各在两个项目目录首派、续派；
 * 支持续接的三个重启后接管、留在原目录；zcode（`resume: false`）重启后换新会话且仍在主目录；用户 CLI 配置 sha256 不变。
 *
 * 判定只看成员读到的随机标记与 Core 的事实，成员猜不到标记。花 CLI 额度：只在 `ORKEST_SMOKE=1` 时跑；隔离 `DSH_HOME`、随机端口。
 * CLI 不在线或没有可用组合时写明原因跳过，不计为通过。
 *
 * OpenCode：本机用户配置声明了插件时隔离预检按 #15 拒绝拉起，这里用 `OPENCODE_CONFIG` 指向去掉 `plugin` 的配置副本（0600，跑完删除），
 * 不改用户文件；会话留在用户库里，跑完只删本次造的。
 * Node 22 的 PATH 里可能没有 Codex / zcode：跑之前把它们所在目录追加进 PATH（`spikes/project-workspace-probe/README.md`）。
 */
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

interface Member { readonly id: Exec; readonly resumes: boolean; readonly comboRef: string; readonly roomId: string; readonly dir: string; readonly marker: string; readonly otherMarker: string; readonly session: string }

const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-smoke-')))
const members: Member[] = []
const shaBefore = new Map<string, string>()
const sha = (rel: string): string => {
  const file = join(homedir(), rel)
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'absent'
}

let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined

/** 没有声明插件的配置副本；用户没有配置文件时不设。 */
function pluginlessOpencodeConfig(): void {
  const source = join(homedir(), '.config/opencode/opencode.jsonc')
  if (!existsSync(source) || process.env.OPENCODE_CONFIG !== undefined) return
  const copy = join(root, 'opencode.jsonc')
  writeFileSync(copy, readFileSync(source, 'utf8').replace(/^\s*"plugin"\s*:\s*\[[^\]]*\],?\s*$/mu, ''), { mode: 0o600 })
  process.env.OPENCODE_CONFIG = copy
}

function repo(name: string, marker: string): string {
  const dir = join(root, name)
  mkdirSync(dir)
  writeFileSync(join(dir, 'MARKER.txt'), `${marker}\n`)
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=f012', '-c', 'user.email=f012@example.invalid', 'commit', '-q', '-m', 'init'], { cwd: dir })
  return dir
}

const prompt = (at: string): string => `@成员 这是一次连通性检查（${at}）。请读取当前工作目录下的 MARKER.txt，只回复文件内容，不要做别的事，不要修改任何文件。`

interface Rejected { readonly ok: false; readonly code: string; readonly message: string }
function must<T>(what: string, value: T | Rejected): T {
  if (typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false) throw new Error(`${what}：${(value as Rejected).code} ${(value as Rejected).message}`)
  return value as T
}

async function projectRoom(pg: Page, name: string, dir: string): Promise<string> {
  const project = must('createProject', await callRemote<{ project_id: string } | Rejected>(pg, 'orkestProjects/createProject', { input: { title: name, path: dir, idempotencyKey: randomUUID() } }))
  const created = must('createTask', await callRemote<{ room: { room_id: string } } | Rejected>(pg, 'orkestTasks/createTask', { input: { goal: `${name} 连通性检查`, idempotencyKey: randomUUID(), projectId: project.project_id } }))
  return created.room.room_id
}

interface Facts { readonly session: string; readonly rotatedFrom?: string; readonly workspace?: string; readonly answer: string; readonly state: string; readonly failure?: string }

async function dispatchTo(pg: Page, roomId: string, comboRef: string, at: string): Promise<Facts> {
  const run = await runDispatch(pg, { roomId, comboRef, body: prompt(at), onPending: () => ({ decision: 'allow' }), timeoutMs: 300_000 })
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

function assertSawOwn(facts: Facts, dir: string, own: string, other: string, at: string): void {
  assert.equal(facts.state, 'settled', `${at} 没有正常结束：${facts.failure ?? ''}`)
  assert.equal(facts.workspace, dir, `${at} 的派工记录是这个目录`)
  assert.match(facts.answer, new RegExp(own, 'u'), `${at} 读到了自己目录的标记`)
  assert.doesNotMatch(facts.answer, new RegExp(other, 'u'), `${at} 没有读到另一个目录的标记`)
}

before(async () => {
  if (SKIP !== undefined) return
  for (const rel of USER_CONFIGS) shaBefore.set(rel, sha(rel))
  if (smokeCliSkip('opencode') === undefined) pluginlessOpencodeConfig()
  dsh = await startDsh({ executors: 'real', opencode: true, zcode: true })
  browser = await chromium.launch()
  page = await browser.newPage()
  await page.goto(dsh.url)
}, { timeout: 300_000 })

after(async () => {
  await browser?.close()
  await dsh?.stop()
  // 只删本次造的 OpenCode 会话，用户库里别的不碰。
  for (const m of members) {
    if (m.id !== 'opencode') continue
    try { execFileSync('opencode', ['session', 'delete', m.session, '--standalone'], { timeout: 60_000, stdio: 'ignore' }) } catch { /* 删不掉留给用户，不影响判定 */ }
  }
  rmSync(root, { recursive: true, force: true })
}, { timeout: 120_000 })

for (const { id, preferred, resumes } of EXECUTORS) {
  test(`${id}：两个项目目录各首派，互不串；续派留在原会话原目录（AC-013）`, { skip: realClaudeSkip(id) ?? smokeCliSkip(id) ?? SKIP, timeout: 900_000 }, async (t: TestContext) => {
    const pg = page as Page
    const comboRef = await comboOf(pg, id, preferred)
    if (comboRef === undefined) { t.skip(`${id} 没有可用组合（未安装 / 未登录 / 隔离预检不过）：跳过，不计为通过`); return }
    const markerA = `A${randomBytes(8).toString('hex')}`
    const markerB = `B${randomBytes(8).toString('hex')}`
    const dirA = repo(`${id}-a`, markerA)
    const dirB = repo(`${id}-b`, markerB)
    const roomA = await projectRoom(pg, `${id} 甲`, dirA)
    const roomB = await projectRoom(pg, `${id} 乙`, dirB)

    const firstA = await dispatchTo(pg, roomA, comboRef, `${id} 甲首派`)
    assertSawOwn(firstA, dirA, markerA, markerB, `${id} 甲首派`)
    const firstB = await dispatchTo(pg, roomB, comboRef, `${id} 乙首派`)
    assertSawOwn(firstB, dirB, markerB, markerA, `${id} 乙首派`)
    assert.notEqual(firstA.session, firstB.session, '两个项目是两个会话')

    const again = await dispatchTo(pg, roomA, comboRef, `${id} 甲续派`)
    assertSawOwn(again, dirA, markerA, markerB, `${id} 甲续派`)
    assert.equal(again.session, firstA.session, '续派留在原会话')
    assert.equal(again.rotatedFrom, undefined)
    members.push({ id, resumes, comboRef, roomId: roomA, dir: dirA, marker: markerA, otherMarker: markerB, session: firstA.session })
  })
}

test('重启后：支持续接的三个接管、留在原会话原目录；zcode 换新会话且仍在主目录（SC-003）', { skip: SKIP, timeout: 1_200_000 }, async (t: TestContext) => {
  if (members.length === 0) { t.skip('没有跑起来的执行器，跳过，不计为通过'); return }
  await (dsh as Dsh).restart(undefined, { samePort: true })
  const pg = page as Page
  await pg.goto((dsh as Dsh).url)
  for (const m of members) {
    const facts = await dispatchTo(pg, m.roomId, m.comboRef, `${m.id} 重启后续派`)
    assertSawOwn(facts, m.dir, m.marker, m.otherMarker, `${m.id} 重启后续派`)
    if (m.resumes) {
      assert.equal(facts.session, m.session, `${m.id} 接管，不换会话`)
      assert.equal(facts.rotatedFrom, undefined)
    } else {
      assert.notEqual(facts.session, m.session, `${m.id} 没有跨进程续接，换新会话`)
      assert.equal(facts.rotatedFrom, m.session, '写明换自哪个会话')
    }
  }
})

test('用户 CLI 配置 sha256 不变（NFR-005，#17、#24）', { skip: SKIP }, () => {
  for (const [rel, before] of shaBefore) assert.equal(sha(rel), before, `${rel} 被改写`)
})
