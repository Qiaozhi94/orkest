/**
 * F053 T015（`NFR-001`、`AC-009`）—— 真实 CLI 冒烟：项目独立会话在项目主目录里首派、续派同会话，转成任务后续派仍是原会话、原目录。
 *
 * 真实 dsh（隔离 `DSH_HOME`、随机端口）+ 真实 Core；Claude Code 是真实 CLI（花额度），dsh 原生成员用脚本化 provider
 * （`e2e/support/fake-llm.ts`，不调真实模型）。判定只看成员读到的随机标记与 Core 的事实。只在 `ORKEST_SMOKE=1` 时跑；
 * CLI 不在线或没有可用组合时写明原因跳过，不计为通过。用户 CLI 配置 sha256 前后不变（#17、#24）。
 */
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { fakeRoute, llmMarker, startFakeLlm } from '../../e2e/support/fake-llm.ts'
import type { FakeLlm } from '../../e2e/support/fake-llm.ts'
import { NATIVE_IMPL } from '../../e2e/support/native.ts'
import { createProjectDirect } from '../../e2e/support/project-f042.ts'
import { callRemote } from '../../e2e/support/remote.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { comboOf, runDispatch } from './support/f018-smoke.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing()
const USER_CONFIGS = ['.codex/config.toml', '.claude/settings.json']

const root = realpathSync(mkdtempSync(join(tmpdir(), 'f053-smoke-')))
const shaBefore = new Map<string, string>()
const sha = (rel: string): string => {
  const file = join(homedir(), rel)
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'absent'
}

let llm: FakeLlm | undefined
let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined
const P = (): Page => page as Page

interface Rejected { readonly ok: false; readonly code: string; readonly message: string }
function must<T>(what: string, value: T | Rejected): T {
  if (typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false) throw new Error(`${what}：${(value as Rejected).code} ${(value as Rejected).message}`)
  return value as T
}

interface View { readonly dispatches: readonly { dispatch_id: string; state: string; failure_code?: string; workspace_path?: string }[]; readonly executions: readonly { dispatch_id: string; executor_session_id?: string; rotated_from_session_id?: string }[] }
interface Facts { readonly session: string; readonly rotatedFrom?: string; readonly workspace?: string; readonly answer: string; readonly state: string; readonly failure?: string }

async function dispatchTo(roomId: string, comboRef: string, body: string, at: string): Promise<Facts> {
  const run = await runDispatch(P(), { roomId, comboRef, body, onPending: () => ({ decision: 'allow' }), timeoutMs: 300_000 })
  assert.equal(run.timedOut, false, `${at} 超时`)
  const view = must('roomView', await callRemote<View | Rejected>(P(), 'orkestProjection/roomView', { input: { roomId } }))
  const exec = view.executions.filter(e => e.dispatch_id === run.dispatchId).at(-1)
  const workspace = view.dispatches.find(d => d.dispatch_id === run.dispatchId)?.workspace_path
  return {
    session: exec?.executor_session_id ?? '', answer: run.answer, state: run.dispatch.state,
    ...(run.dispatch.failure_code === undefined ? {} : { failure: run.dispatch.failure_code }),
    ...(exec?.rotated_from_session_id === undefined ? {} : { rotatedFrom: exec.rotated_from_session_id }),
    ...(workspace === undefined ? {} : { workspace }),
  }
}

/** 建项目（主目录带随机标记文件）并在会话面经 Remote 建一个属于它的独立会话（首条消息就是首派）。 */
async function projectRoom(name: string, comboRef: string, body: string): Promise<{ readonly projectId: string; readonly main: string; readonly roomId: string; readonly marker: string; readonly first: Facts }> {
  const main = join(root, name)
  mkdirSync(main)
  const marker = `M${randomBytes(8).toString('hex')}`
  writeFileSync(join(main, 'MARKER.txt'), `${marker}\n`)
  const project = await createProjectDirect(P(), `F053 ${name}`, main)
  const started = must('startRoom', await callRemote<{ room: { room_id: string; project_id?: string }; send: { ok: boolean; dispatches?: readonly { dispatch_id: string }[] } } | Rejected>(P(), 'orkestRooms/startRoom', {
    input: { body, mentions: [{ comboRef }], mode: 'implement', clientMessageId: randomUUID(), idempotencyKey: randomUUID(), projectId: project.project_id },
  }))
  assert.equal(started.room.project_id, project.project_id, '会话记录带项目')
  const dispatchId = started.send.dispatches?.[0]?.dispatch_id
  assert.ok(dispatchId !== undefined, JSON.stringify(started.send))
  const deadline = Date.now() + 300_000
  let first: Facts | undefined
  while (Date.now() < deadline) {
    const view = must('roomView', await callRemote<View | Rejected>(P(), 'orkestProjection/roomView', { input: { roomId: started.room.room_id } }))
    const d = view.dispatches.find(x => x.dispatch_id === dispatchId)
    if (d !== undefined && (d.state === 'settled' || d.state === 'failed')) {
      const exec = view.executions.filter(e => e.dispatch_id === dispatchId).at(-1)
      first = { session: exec?.executor_session_id ?? '', answer: '', state: d.state, ...(d.failure_code === undefined ? {} : { failure: d.failure_code }), ...(d.workspace_path === undefined ? {} : { workspace: d.workspace_path }) }
      break
    }
    await new Promise(r => setTimeout(r, 2_000))
  }
  assert.ok(first !== undefined, `${name} 首派超时`)
  return { projectId: project.project_id, main: realpathSync(main), roomId: started.room.room_id, marker, first }
}

async function convertAndContinue(roomId: string, comboRef: string, body: string, at: string): Promise<{ readonly taskProject?: string; readonly facts: Facts }> {
  const linked = must('linkToNewTask', await callRemote<{ task: { task_id: string; project_id?: string } } | Rejected>(P(), 'orkestRooms/linkToNewTask', { input: { roomId, goal: `F053 ${at}`, idempotencyKey: randomUUID() } }))
  const facts = await dispatchTo(roomId, comboRef, body, `${at} 转成任务后续派`)
  return { ...(linked.task.project_id === undefined ? {} : { taskProject: linked.task.project_id }), facts }
}

before(async () => {
  if (SKIP !== undefined) return
  for (const rel of USER_CONFIGS) shaBefore.set(rel, sha(rel))
  llm = await startFakeLlm()
  dsh = await startDsh({ executors: 'real', dshNative: true, nativeRoute: fakeRoute(llm.baseURL) })
  browser = await chromium.launch()
  page = await browser.newPage()
  await P().goto(dsh.url)
  await P().waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 60_000 })
}, { timeout: 300_000 })

after(async () => {
  await browser?.close()
  await dsh?.stop()
  await llm?.close()
  rmSync(root, { recursive: true, force: true })
}, { timeout: 120_000 })

const readPrompt = '@成员 请读取当前工作目录下的 MARKER.txt，只回复文件内容，不要做别的事，不要修改任何文件。'

test('claude-code：项目独立会话首派在主目录、续派同会话，转成任务后续派仍是原会话原目录（AC-009）', { skip: realClaudeSkip('claude-code') ?? SKIP, timeout: 900_000 }, async (t: TestContext) => {
  const comboRef = await comboOf(P(), 'claude-code', ['haiku', 'sonnet'])
  if (comboRef === undefined) { t.skip('claude-code 没有可用组合（未安装 / 未登录）：跳过，不计为通过'); return }
  const r = await projectRoom('claude', comboRef, readPrompt)
  assert.equal(r.first.state, 'settled', `首派没有正常结束：${r.first.failure ?? ''}`)
  assert.equal(r.first.workspace, r.main, '首派在项目主目录')
  const again = await dispatchTo(r.roomId, comboRef, readPrompt, 'claude 续派')
  assert.equal(again.state, 'settled', `续派没有正常结束：${again.failure ?? ''}`)
  assert.match(again.answer, new RegExp(r.marker, 'u'), '成员读到主目录里的标记')
  assert.equal(again.workspace, r.main)
  assert.equal(again.session, r.first.session, '续派留在原会话')
  const { taskProject, facts } = await convertAndContinue(r.roomId, comboRef, readPrompt, 'claude')
  assert.equal(taskProject, r.projectId, '新任务带会话的项目')
  assert.equal(facts.state, 'settled', `转成任务后续派没有正常结束：${facts.failure ?? ''}`)
  assert.equal(facts.workspace, r.main, '仍在项目主目录')
  assert.equal(facts.session, r.first.session, '转成任务后不换会话')
  assert.equal(facts.rotatedFrom, undefined)
  assert.match(facts.answer, new RegExp(r.marker, 'u'))
})

test('dsh 原生：项目独立会话首派用相对路径写进主目录、续派同会话，转成任务后续派仍是原会话原目录（AC-009）', { skip: SKIP, timeout: 600_000 }, async () => {
  const L = llm as FakeLlm
  L.script('f53-write', [{ tool: '^bash$', args: { description: 'write note', command: 'printf F53-NATIVE > note.txt' } }, { text: '写好了' }])
  const r = await projectRoom('native', NATIVE_IMPL, `${llmMarker('f53-write')} 写文件`)
  assert.equal(r.first.state, 'settled', `首派没有正常结束：${r.first.failure ?? ''}`)
  assert.equal(r.first.workspace, r.main, '首派在项目主目录')
  assert.equal(readFileSync(join(r.main, 'note.txt'), 'utf8'), 'F53-NATIVE', '成员的 cwd 是项目主目录（相对路径写进了它）')
  L.script('f53-convert', [{ tool: '^bash$', args: { description: 'append', command: "printf '%s' -LINKED >> note.txt" } }, { text: '续上了' }])
  const { taskProject, facts } = await convertAndContinue(r.roomId, NATIVE_IMPL, `${llmMarker('f53-convert')} 续派`, 'native')
  assert.equal(taskProject, r.projectId, '新任务带会话的项目')
  assert.equal(facts.state, 'settled', `转成任务后续派没有正常结束：${facts.failure ?? ''}`)
  assert.equal(facts.workspace, r.main)
  assert.equal(facts.session, r.first.session, '转成任务后不换会话')
  assert.equal(readFileSync(join(r.main, 'note.txt'), 'utf8'), 'F53-NATIVE-LINKED')
})

test('用户 CLI 配置 sha256 不变（#17、#24）', { skip: SKIP }, () => {
  for (const [rel, before] of shaBefore) assert.equal(sha(rel), before, `${rel} 被改写`)
})
