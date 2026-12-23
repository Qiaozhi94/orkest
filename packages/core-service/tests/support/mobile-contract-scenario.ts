/**
 * F044 T005 —— 契约快照的样例值：在**真实门面**（`createCoreFacade`，即 Remote 门面委派的那一层）上跑一段确定性的剧情，
 * 把各方法的返回值原样收下。种子固定：假时钟（`coreFixture` 起点 2026-09-23T10:00Z，按步推进）、幂等键与会话 id 固定、
 * 执行器是 `FakeExecutors`、事件时间戳固定。本机相关的值（临时目录、仓库路径、批量预览的随机 token）由 `normalize` 换成占位。
 */
import { mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import type { ApprovalSubject, ExecutorEvent, InputQuestion } from '@qiaozhi/orkest-contracts'
import { primaryRepoIdOf, projectCreationIdsOf } from '@qiaozhi/orkest-core-domain'

import { createCoreFacade } from '../../src/wiring.ts'
import type { CoreFacade } from '../../src/wiring-types.ts'
import type { ExecutionStreamItem } from '../../src/types.ts'
import { coreFactsOf } from '../../src/core-facts.ts'
import { encodeRoomCursor } from '../../src/room-follow.ts'
import { startTask } from '../../src/start-task.ts'
import { makeRunner, put, sh, tempDir } from '../../../workspace-snapshot/tests/helpers.ts'
import { coreFixture } from './core.ts'
import { FakeExecutors } from './fake-executors.ts'
import { fakeScratch } from './fake-scratch.ts'
import { PROJECT, projectSamples } from './mobile-contract-projects.ts'

export interface Sample { readonly label: string; readonly value: unknown }
export type Samples = Record<string, Sample[]>

const T0 = Date.UTC(2026, 8, 23, 10, 0, 0) // 与 coreFixture 假时钟同一起点（额度重置时刻用）
const bash = (callId: string, command: string): ApprovalSubject => ({ tool: 'Bash', call_id: callId, command, cwd: '/fixture/demo-repo', cwd_source: 'reported' })
const QUESTIONS: InputQuestion[] = [{ id: '缓存', question: '用哪种缓存？', multiSelect: false, options: [{ id: 'lru', label: 'LRU' }, { id: 'ttl', label: 'TTL' }] }]

async function until(check: () => boolean, label: string, ms = 5000): Promise<void> {
  for (let i = 0; i < ms / 5; i++) { if (check()) return; await new Promise(r => setTimeout(r, 5)) }
  throw new Error(`契约剧情等待超时：${label}`)
}

function isRejection(v: unknown): boolean { return typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false }
function ok<T>(v: T, what: string): Exclude<T, { ok: false }> {
  if (isRejection(v)) throw new Error(`契约剧情：${what} 被拒 ${JSON.stringify(v)}`)
  return v as Exclude<T, { ok: false }>
}

/** 把本机相关的值换成占位：路径前缀、随机 token。 */
export function normalize(value: unknown, replacements: readonly (readonly [string, string])[]): unknown {
  const text = JSON.stringify(value, (_k, v: unknown) => {
    if (typeof v !== 'string') return v
    let s = v
    for (const [from, to] of replacements) s = s.split(from).join(to)
    return s.replace(/^apb_[0-9a-f]{32}$/, 'apb_fixture')
  })
  return JSON.parse(text) as unknown
}

/** 临时目录统一放在一个父目录下（规整成 `/fixture`）；仓库名固定，`display_name` 因此确定。 */
function demoRepo(parent: string): string {
  const repo = join(parent, 'demo-repo')
  mkdirSync(repo)
  sh(repo, ['init', '-q', '-b', 'main'])
  put(repo, 'README.md', '# 示例\n\n安装：\n')
  put(repo, 'src/app.ts', 'export const answer = 42\n')
  sh(repo, ['add', '-A'])
  sh(repo, ['commit', '-q', '-m', 'init'])
  put(repo, 'README.md', '# 示例\n\n安装：npm i\n')
  put(repo, 'notes.md', '待办\n')
  return repo
}

async function facadeOf(parent: string) {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  for (const id of ['codex', 'claude-code']) executors.setCapabilities(id, { approvals: true, approvals_active: true, stop: true })
  executors.rateLimits.set('codex', [{ label: '5h', usedPercent: 42, resetsAt: T0 + 3_600_000 }, { label: 'weekly', usedPercent: 100, resetsAt: T0 + 86_400_000 * 2 }])
  const orig = executors.local.bind(executors)
  executors.local = async () => { const r = await orig(); return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: ['m1'] })) } }
  const snapshotRoot = join(parent, 'snapshots')
  const listeners = new Set<() => void>()
  // F044 T046：CoreFacts 的可选 profileDir（F046 T022）先不报、再报一个假路径，两种样例都进快照。
  const facts: { profileDir?: string } = {}
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: l => { listeners.add(l); return () => { listeners.delete(l) } }, fallbackWorkspace: '/fixture/workspace', scratch: fakeScratch(),
    now: f.now, startWindowMs: 1, snapshotRoot, gitRunner: () => makeRunner(),
    coreFacts: () => coreFactsOf({
      defaultApprovalTier: () => 'standard', keyPrefix: () => 'ATL', workspace: '/fixture/workspace',
      dataRoot: () => '/fixture/dsh-home/orkest/store', lockPath: () => '/fixture/dsh-home/orkest/instance.lock', build: () => ({ version: '0.0.0', commit: 'fixture' }),
      profileDir: () => facts.profileDir,
    }),
  })
  return { f, executors, core, facts, listeners, close: async () => { await core.close(); await f.close() } }
}

function collectStream(core: CoreFacade, executionId: string, ac: AbortController): ExecutionStreamItem[] {
  const items: ExecutionStreamItem[] = []
  void (async () => { for await (const item of core.executionEvents(executionId, ac.signal)) items.push(item) })()
  return items
}

/** 跑剧情，返回「契约名 → 样例」（已规整）。 */
export async function contractSamples(): Promise<Samples> {
  const parent = realpathSync(tempDir('mobile-contract'))
  const x = await facadeOf(parent)
  const { core, executors, f } = x
  const out: Samples = {}
  const add = (contract: string, label: string, value: unknown): void => { (out[contract] ??= []).push({ label, value }) }
  const ac = new AbortController()
  const repo = demoRepo(parent)
  const ids: (readonly [string, string])[] = []
  try {
    const combos = await core.combos()
    const refOf = (id: string): string => combos.find(c => c.executorId === id)!.comboRef
    const project = await projectSamples(core, repo, add)
    // 项目 id 由主目录路径派生（临时目录每次不同）：换成同一请求在 `/fixture/demo-repo` 上会得到的 id。
    const fixtureProject = projectCreationIdsOf(PROJECT.idempotencyKey, { title: PROJECT.title, description: PROJECT.description, path: '/fixture/demo-repo' }).project_id
    ids.push([project.projectId, fixtureProject], [project.repoId, primaryRepoIdOf(fixtureProject)])
    f.tick(60_000)

    // 新建任务（带项目）+ 首派给 Codex；首派前的拒绝（缺目标）。
    add('StartTaskResult', '拒绝：缺目标', await startTask({ tasks: core.tasks, dispatch: core.dispatch }, { goal: ' ', comboRef: refOf('codex'), idempotencyKey: 'k-start-empty' }))
    const started = ok(await startTask({ tasks: core.tasks, dispatch: core.dispatch }, { goal: '给缓存层补单测', comboRef: refOf('codex'), idempotencyKey: 'k-start', projectId: project.projectId }), 'startTask')
    add('StartTaskResult', '建任务并首派', started)
    const roomId = started.room.room_id
    const execOf = (dispatchId: string) => f.store.list('executions').find(e => e.dispatch_id === dispatchId)
    const codexDispatch = started.dispatches[0]!.dispatch_id
    const subscribed = (sessionId: string): boolean => executors.subscriptions.some(x => x.sessionId === sessionId)
    await until(() => execOf(codexDispatch) !== undefined && subscribed(execOf(codexDispatch)!.executor_session_id), 'Codex 交付并订阅事件')
    const codex = execOf(codexDispatch)!
    const stream = collectStream(core, codex.execution_id, ac)
    f.tick(1000)
    // 事件时刻须晚于执行的 started_at（`executionEvents` 按它过滤上一轮的回放）。
    const base = Date.parse(f.now())
    const stamp = (ms: number) => ({ at: base + ms, elapsedMs: ms })

    // Codex：正文、工具调用、两条审批。
    const emit = (sessionId: string, e: ExecutorEvent) => { executors.emit(sessionId, e) }
    emit(codex.executor_session_id, { kind: 'status', state: 'running', ...stamp(1) })
    emit(codex.executor_session_id, { kind: 'text', delta: '先跑一遍现有测试。', ...stamp(2) })
    emit(codex.executor_session_id, { kind: 'tool_use', callId: 'call-ls', name: 'Bash', input: { command: 'ls' }, ...stamp(3) })
    emit(codex.executor_session_id, { kind: 'tool_result', callId: 'call-ls', output: 'src\n', status: 'completed', ...stamp(4) })
    emit(codex.executor_session_id, { kind: 'approval_request', requestId: 'rA1', approvalKind: 'command_execution', detail: {}, subject: bash('call-test', 'npm test'), ...stamp(5) })
    emit(codex.executor_session_id, { kind: 'approval_request', requestId: 'rA2', approvalKind: 'command_execution', detail: {}, subject: bash('call-lint', 'npm run lint'), ...stamp(6) })
    await until(() => core.dispatch.pending.approvals().length === 2, '两条审批进账本')
    await until(() => stream.some(i => i.requestId === 'rA2'), '执行流收到第二条审批')

    // Claude Code：同一 Room 第二位成员，问一个问题。
    const sent = ok(await core.dispatch.send({ roomId, clientMessageId: 'm-claude', body: '@Claude 选缓存策略', mentions: [{ comboRef: refOf('claude-code') }], mode: 'discuss' }), 'send')
    const claudeDispatch = sent.dispatches[0]!.dispatch_id
    await until(() => execOf(claudeDispatch) !== undefined && subscribed(execOf(claudeDispatch)!.executor_session_id), 'Claude 交付并订阅事件')
    const claude = execOf(claudeDispatch)!
    emit(claude.executor_session_id, { kind: 'status', state: 'running', ...stamp(7) })
    emit(claude.executor_session_id, { kind: 'input_request', requestId: 'q1', prompt: '用哪种缓存？', questions: QUESTIONS, ...stamp(8) })
    emit(claude.executor_session_id, { kind: 'status', state: 'awaiting_input', ...stamp(9) })
    await until(() => core.dispatch.pending.inputs().length === 1 && core.actionInbox().some(e => e.code === 'waiting_input'), '提问进收件箱')
    await until(() => core.actionInbox().some(e => e.code === 'waiting_approval'), '审批进收件箱')

    for (const entry of core.actionInbox()) add('ActionInboxEntry', entry.code, entry)
    add('ApprovalCardInfo', 'rA1', await core.dispatch.approvalCardInfo({ executionId: codex.execution_id, requestId: 'rA1' }))
    add('Rejection', 'approvalCardInfo：执行不存在', await core.dispatch.approvalCardInfo({ executionId: 'exe_missing', requestId: 'r' }))
    const preview = ok(await core.dispatch.previewApprovalBatch({ all: true }), 'previewApprovalBatch')
    add('ApprovalBatchPreview', '全部任务', preview)
    add('ApprovalAnswer', '允许本次', await core.dispatch.answerApproval({ executionId: codex.execution_id, requestId: 'rA1', decision: 'allow', action: { kind: 'once' } }))
    add('ApprovalAnswer', '重复应答', await core.dispatch.answerApproval({ executionId: codex.execution_id, requestId: 'rA1', decision: 'deny' }))
    add('ApprovalBatchResult', '一项已答、一项拒绝', await core.dispatch.answerApprovalsBatch({
      token: preview.token, decision: 'deny', items: preview.items.map(i => ({ executionId: i.executionId, requestId: i.requestId })),
    }))
    add('InputAnswerResult', '作答', await core.dispatch.answerInput({ executionId: claude.execution_id, requestId: 'q1', action: 'accept', answers: { 缓存: 'lru' } }))
    add('InputAnswerResult', '重复作答（本次未生效）', await core.dispatch.answerInput({ executionId: claude.execution_id, requestId: 'q1', action: 'decline' }))
    add('Rejection', 'answerApproval：不在待答', await core.dispatch.answerApproval({ executionId: codex.execution_id, requestId: 'r-none', decision: 'allow' }))
    emit(codex.executor_session_id, { kind: 'text', delta: '测试全部通过。', ...stamp(10) })
    await until(() => stream.some(i => i.delta === '测试全部通过。'), '执行流收到收尾正文')
    for (const item of stream) add('ExecutionStreamItem', item.kind, item)
    f.tick(60_000)

    // 第二个任务：置顶；第三个任务：归档（先停再关预览给指纹）。
    const pinned = await core.tasks.createTask({ goal: '整理发布清单', idempotencyKey: 'k-pinned' })
    ok(await core.tasks.setFlags(pinned.task.task_id, { pinned: true }), 'setFlags')
    f.tick(60_000)
    const archived = await core.tasks.createTask({ goal: '旧的调研', idempotencyKey: 'k-archived' })
    const wind = ok(await core.lifecycle.previewWindDown({ scope: { taskId: archived.task.task_id }, action: 'archive' }), 'previewWindDown')
    ok(await core.lifecycle.archiveTask({ taskId: archived.task.task_id, fingerprint: wind.fingerprint, idempotencyKey: 'k-archive' }), 'archiveTask')
    f.tick(60_000)

    // 独立会话（startRoom），并置顶。
    const startRoomInput = { body: '@Claude 帮我看看这个报错', mentions: [{ comboRef: refOf('claude-code') }], clientMessageId: 'm-solo', idempotencyKey: 'k-solo', approvalTier: 'strict' as const }
    add('StartRoomInput', '独立会话', startRoomInput)
    const solo = ok(await core.lifecycle.startRoom(startRoomInput), 'startRoom')
    add('StartRoomResult', '独立会话 + 首派', solo)
    ok(await core.lifecycle.setRoomPinned({ roomId: solo.room.room_id, pinned: true }), 'setRoomPinned')
    await until(() => execOf(ok(solo.send, 'startRoom 首派').dispatches[0]!.dispatch_id) !== undefined, '独立会话交付')

    await core.dispatch.idle() // 在途的绑定写入落定后再取投影
    for (const row of core.projection.taskList()) add('TaskListRow', row.title, row)
    for (const row of core.projection.roomList()) add('RoomListRow', row.title, row)
    add('RoomView', '任务主会话', await core.roomView(roomId))
    add('StartOptions', '三个执行器在线', await core.startOptions())
    add('RuntimeView', '本机', await core.runtimeView())
    add('MemberSessionIds', '成员会话清单', { ids: core.projection.memberSessionIds() })
    add('CoreFacts', '缺省档 standard', core.coreFacts())
    x.facts.profileDir = '/fixture/dsh-home/profiles/orkest'
    add('CoreFacts', 'F046：带 profileDir（主机终端专用工作区在其下 orkest/host-terminal）', core.coreFacts())
    add('Rejection', 'readProjectFile：越出项目根', await core.projectFiles.readFile({ projectId: project.projectId, repoId: project.repoId, path: '../outside.txt' }))

    // F049（IR-003）：移动端 Room 投影（首帧 snapshot、更早分页 roomPage、增量 delta）
    const followAc = new AbortController()
    const followIter = core.followRoom(roomId, followAc.signal)[Symbol.asyncIterator]()
    const snapFrame = (await followIter.next()).value
    add('RoomFollowFrame', '首帧快照', snapFrame)

    const roomMessages = core.projection.messagesOf(roomId)
    const secondMsg = roomMessages[1]!
    const pageCursor = encodeRoomCursor({ at: secondMsg.created_at, id: secondMsg.message_id }, roomId)
    add('RoomPage', '更早一页', ok(core.roomPage({ roomId, before: pageCursor }), 'roomPage'))

    f.tick(1000)
    ok(await core.lifecycle.renameRoom({ roomId, title: '给缓存层补单测 · 跟进' }), 'renameRoom')
    emit(codex.executor_session_id, { kind: 'turn_completed', ...stamp(11) })
    await until(() => f.store.get('executions', codex.execution_id)?.observed_state === 'completed', 'Codex 结算用于增量样例')
    await core.dispatch.idle()
    for (const l of x.listeners) l()
    const deltaFrame = (await followIter.next()).value
    add('RoomFollowFrame', '增量更新', deltaFrame)
    followAc.abort()
    await followIter.return?.()
  } finally {
    ac.abort()
    await x.close()
    rmSync(parent, { recursive: true, force: true })
  }
  return normalize(out, [...ids, [parent, '/fixture'], [f.root, '/fixture/store']]) as Samples
}
