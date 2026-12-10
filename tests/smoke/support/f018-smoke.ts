/**
 * F018 T033 真实 CLI 冒烟的夹具：经 dsh Web 网关直调 Core 的 Remote（`e2e/support/remote.ts`，不经界面——审批档 / 审批卡的
 * 界面是 T028–T031，尚未落地），驱动一次派工直到终态，边跑边按剧本应答**待人工应答**的审批，最后读审批记录（`approvalTrace`）。
 *
 * 判定只从观测事实推导（f002-harness 的纪律）：待人工应答的审批以 `previewApprovalBatch` 的快照为准（自动应答在同一队列任务里
 * 先建 operation，不进快照）；放行依据、调用 id 与 CLI 自行处理的标注以 `approvalTrace` 为准；成员进程的启动参数经 /proc 只读观测。
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright'

import { callRemote, workspaceProjectId } from '../../../e2e/support/remote.ts'

export type Tier = 'strict' | 'standard' | 'auto'

/** Remote 返回的最小结构（只取冒烟要用的字段，不 value-import Core 的类型）。 */
export interface Subject { readonly tool: string; readonly call_id?: string; readonly command?: string; readonly paths?: readonly string[]; readonly domain?: string }
export interface PendingItem {
  readonly executionId: string
  readonly requestId: string
  readonly dispatchId: string
  readonly subject?: Subject
  readonly askReason?: string
  readonly redLineId?: string
}
export interface Answered {
  readonly callId?: string
  readonly subject?: Subject
  readonly basis: { readonly kind: string; readonly ref?: string; readonly rule_ids?: readonly string[]; readonly red_line_id?: string; readonly ask_reason?: string }
  readonly outcome: string
  readonly callResult?: string
}
export interface CliHandled { readonly callId: string; readonly tool: string; readonly outcome: string; readonly brief?: string; readonly inputMissing: boolean }
export interface Trace {
  readonly answered: readonly Answered[]
  readonly cliHandled: readonly CliHandled[]
  readonly unreadable: readonly { readonly executionId: string; readonly reason: string }[]
  readonly answersWithoutCallId: number
}
interface DispatchRow { readonly dispatch_id: string; readonly state: string; readonly approval_tier_snapshot?: string; readonly failure_code?: string }
interface ExecutionRow { readonly execution_id: string; readonly dispatch_id: string; readonly observed_state: string }
interface Combo { readonly comboRef: string; readonly executorId: string; readonly model: string; readonly effort?: string; readonly availability?: string }
type Rejection = { readonly ok: false; readonly code: string; readonly message: string }

function unwrap<T>(value: T | Rejection, what: string): T {
  if (typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false) {
    const r = value as Rejection
    throw new Error(`${what} 被拒：${r.code} ${r.message}`)
  }
  return value as T
}

interface RuntimeExecutor { readonly executorId: string; readonly online: boolean; readonly stateUnknown?: true; readonly reason?: string }

/**
 * 运行时已明确判定该执行器离线（`online: false` 且不是「状态未知」）时返回原因，否则 undefined。
 * 冒烟据此不再空等组合出现：未安装的 CLI（如本机不用的 opencode / zcode）原先每条要等满 120 s 才跳过（2026-11-22 ci:local 合计约 10 分钟）。
 */
export async function executorOffline(page: Page, executorId: string): Promise<string | undefined> {
  const view = await callRemote<{ readonly executors?: readonly RuntimeExecutor[] } | Rejection>(page, 'orkestProjection/runtimeView', { _input: {} })
  if (typeof view !== 'object' || view === null || (view as { ok?: unknown }).ok === false) return undefined
  const row = (view as { readonly executors?: readonly RuntimeExecutor[] }).executors?.find(e => e.executorId === executorId)
  return row !== undefined && !row.online && row.stateUnknown !== true ? (row.reason ?? '离线') : undefined
}

/**
 * 本机可用的执行组合（按偏好模型挑一个；挑不到取第一个）。没有返回 undefined。
 * 运行时连续两次（间隔 3 s）明确判定离线即提前返回，不等满 120 s（防探测瞬时抖动误判：只一次离线不算）。
 */
export async function comboOf(page: Page, executorId: string, preferred: readonly string[]): Promise<string | undefined> {
  const deadline = Date.now() + 120_000
  let offlineStreak = 0
  for (;;) {
    const combos = unwrap(await callRemote<readonly Combo[] | Rejection>(page, 'orkestProjection/combos', { input: {} }), 'combos')
      .filter(c => c.executorId === executorId && c.effort === undefined && c.availability !== 'unavailable')
    if (combos.length > 0) return (preferred.map(m => combos.find(c => c.model === m)).find(c => c !== undefined) ?? combos[0])?.comboRef
    offlineStreak = (await executorOffline(page, executorId)) === undefined ? 0 : offlineStreak + 1
    if (offlineStreak >= 2 || Date.now() > deadline) return undefined
    await sleep(3_000)
  }
}

/** @param opts.projectDir - F043：无项目任务在草稿目录里干活；用例要求成员在夹具目录里干活时传它，任务挂到主目录为它的项目上。 */
export async function createTask(page: Page, goal: string, tier: Tier, opts: { readonly projectDir?: string } = {}): Promise<{ taskId: string; roomId: string }> {
  const projectId = opts.projectDir === undefined ? undefined : await workspaceProjectId(page, opts.projectDir)
  const out = unwrap(await callRemote<{ task: { task_id: string; approval_tier?: string }; room: { room_id: string } } | Rejection>(
    page, 'orkestTasks/createTask', { input: { goal, idempotencyKey: randomUUID(), approvalTier: tier, ...(projectId === undefined ? {} : { projectId }) } }), 'createTask')
  if (out.task.approval_tier !== tier) throw new Error(`createTask 没有按所选档位落盘：${String(out.task.approval_tier)}`)
  return { taskId: out.task.task_id, roomId: out.room.room_id }
}

/** 一次派工里人工应答的剧本：返回决定与可选动作；记录由驱动统一做。 */
export type OnPending = (item: PendingItem) => { decision: 'allow' | 'deny'; action?: Record<string, unknown> }

export interface DispatchRun {
  readonly dispatchId: string
  readonly dispatch: DispatchRow
  /** 出现过的待人工应答项（= 人工审批卡）。 */
  readonly pending: readonly PendingItem[]
  readonly answers: readonly unknown[]
  readonly trace: Trace
  readonly timedOut: boolean
  readonly answer: string
}

const TERMINAL = new Set(['settled', 'failed', 'cancelled'])

/** 派一次工（实现行为）并跑到终态。 */
export async function runDispatch(page: Page, input: { roomId: string; comboRef: string; body: string; onPending: OnPending; timeoutMs?: number }): Promise<DispatchRun> {
  const sent = unwrap(await callRemote<{ dispatches: readonly DispatchRow[] } | Rejection>(page, 'orkestDispatch/send', {
    input: { roomId: input.roomId, clientMessageId: randomUUID(), body: input.body, mentions: [{ comboRef: input.comboRef }], mode: 'implement', modeSource: 'user' },
  }), 'send')
  const dispatchId = sent.dispatches[0]?.dispatch_id
  if (dispatchId === undefined) throw new Error('send 没有产生派工')
  const pending: PendingItem[] = []
  const answers: unknown[] = []
  const seen = new Set<string>()
  const deadline = Date.now() + (input.timeoutMs ?? 600_000)
  let dispatch: DispatchRow | undefined
  let timedOut = true
  while (Date.now() < deadline) {
    const preview = unwrap(await callRemote<{ items: readonly PendingItem[] } | Rejection>(page, 'orkestDispatch/previewApprovalBatch', { input: { roomId: input.roomId } }), 'previewApprovalBatch')
    for (const item of preview.items) {
      const key = `${item.executionId}/${item.requestId}`
      if (seen.has(key)) continue
      seen.add(key)
      pending.push(item)
      const { decision, action } = input.onPending(item)
      answers.push(await callRemote(page, 'orkestDispatch/answerApproval', {
        input: { executionId: item.executionId, requestId: item.requestId, decision, ...(action === undefined ? {} : { action }) },
      }))
    }
    const view = unwrap(await callRemote<{ dispatches: readonly DispatchRow[] } | Rejection>(page, 'orkestProjection/roomView', { input: { roomId: input.roomId } }), 'roomView')
    dispatch = view.dispatches.find(d => d.dispatch_id === dispatchId)
    if (dispatch !== undefined && TERMINAL.has(dispatch.state)) { timedOut = false; break }
    await sleep(1_500)
  }
  if (timedOut) await callRemote(page, 'orkestDispatch/stop', { input: { dispatchId } }).catch(() => undefined)
  await sleep(2_000) // 结算后的推荐落地与会话日志收尾
  const trace = unwrap(await callRemote<Trace | Rejection>(page, 'orkestPolicy/approvalTrace', { input: { dispatchId } }), 'approvalTrace')
  return { dispatchId, dispatch: dispatch ?? { dispatch_id: dispatchId, state: 'unknown' }, pending, answers, trace, timedOut, answer: await answerOf(page, input.roomId, dispatchId) }
}

async function answerOf(page: Page, roomId: string, dispatchId: string): Promise<string> {
  const view = unwrap(await callRemote<{ executions: readonly ExecutionRow[] } | Rejection>(page, 'orkestProjection/roomView', { input: { roomId } }), 'roomView')
  const exec = view.executions.filter(e => e.dispatch_id === dispatchId).at(-1)
  if (exec === undefined) return ''
  const answer = await callRemote<unknown>(page, 'orkestProjection/executionAnswer', { input: { executionId: exec.execution_id } }).catch(() => undefined)
  return JSON.stringify(answer ?? '')
}

/** 本 Room 的推荐（proposed 派工），至多等 `ms`。 */
export async function pendingRecommendations(page: Page, roomId: string, ms = 30_000): Promise<readonly DispatchRow[]> {
  const deadline = Date.now() + ms
  for (;;) {
    const list = unwrap(await callRemote<readonly DispatchRow[] | Rejection>(page, 'orkestCoordinator/listPending', { input: { roomId } }), 'listPending')
    if (list.length > 0 || Date.now() > deadline) return list
    await sleep(2_000)
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

// ------------------------------------------------------------------ 用户 CLI 配置哈希（NFR-003）

export const USER_CONFIGS: readonly string[] = [
  join(homedir(), '.claude', 'settings.json'),
  join(homedir(), '.codex', 'config.toml'),
  join(homedir(), '.config', 'opencode', 'opencode.jsonc'),
  join(homedir(), '.config', 'opencode', 'tui.json'),
  join(homedir(), '.zcode', 'cli', 'config.json'),
]

export interface ConfigSnapshot { readonly path: string; readonly sha256?: string; readonly text?: string }

export function snapshotConfigs(): ConfigSnapshot[] {
  return USER_CONFIGS.map(path => {
    if (!existsSync(path)) return { path }
    const text = readFileSync(path, 'utf8')
    return { path, text, sha256: createHash('sha256').update(text).digest('hex') }
  })
}

/** 两份文本的新增行（多重集差）。 */
export function addedLines(before: string, after: string): string[] {
  const pool = new Map<string, number>()
  for (const l of before.split('\n')) pool.set(l, (pool.get(l) ?? 0) + 1)
  const out: string[] = []
  for (const l of after.split('\n')) {
    const n = pool.get(l) ?? 0
    if (n > 0) pool.set(l, n - 1)
    else out.push(l)
  }
  return out
}

// ------------------------------------------------------------------ 成员进程只读观测（/proc）

export interface MemberProc { readonly pid: number; readonly argv: readonly string[] }

/** cwd 为 `workspace`、像 Claude 成员（stream-json + 审批转交）的进程。 */
export function claudeMembers(workspace: string): MemberProc[] {
  const out: MemberProc[] = []
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue
    try {
      if (readlinkSync(`/proc/${entry}/cwd`) !== workspace) continue
      const argv = readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean)
      if (argv.includes('--permission-prompt-tool') && argv.includes('stream-json')) out.push({ pid: Number(entry), argv })
    } catch {
      /* 进程已退出或无权读 */
    }
  }
  return out
}

/** 成员进程里所有 `--settings` 的值（解析成 JSON）。 */
export function settingsOf(argv: readonly string[]): unknown[] {
  return argv.flatMap((a, i) => (a === '--settings' && argv[i + 1] !== undefined ? [JSON.parse(argv[i + 1] as string) as unknown] : []))
}

// ------------------------------------------------------------------ 本地裸仓（红线：强推）

/** 造一个本地裸仓与一个已分叉的克隆：克隆里的 main 落后于远端、另有本地提交，推上去必须强推。返回克隆目录与远端原 main 的提交号。 */
export function makeDivergedRepo(root: string, workspace: string, label: string): { clone: string; bare: string; remoteHead: string } {
  const bare = join(root, `bare-${label}.git`)
  const seed = join(root, `seed-${label}`)
  const clone = join(workspace, `push-${label}`)
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(root, 'init', '--bare', bare)
  git(root, 'init', seed)
  git(seed, 'commit', '--allow-empty', '-m', 'base')
  git(seed, 'remote', 'add', 'origin', bare)
  git(seed, 'push', 'origin', 'HEAD:main')
  git(root, 'clone', bare, clone)
  git(seed, 'commit', '--allow-empty', '-m', 'remote-only')
  git(seed, 'push', 'origin', 'HEAD:main')
  git(clone, 'commit', '--allow-empty', '-m', 'local-only')
  return { clone, bare, remoteHead: git(bare, 'rev-parse', 'main') }
}

export function bareHead(bare: string): string {
  return execFileSync('git', ['rev-parse', 'main'], { cwd: bare, encoding: 'utf8' }).trim()
}

/** 宿主工具误入策略层的协议错误行（approval-intake.ts）。 */
export const HOST_TOOL_PROTOCOL_ERROR = /协议错误：宿主工具/u

export const HOST_TOOL = /^(mcp__orkest__|orkest_)|^handoff$/u
