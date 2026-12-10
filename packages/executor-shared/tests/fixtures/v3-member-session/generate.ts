/**
 * F035 T001：生成 V3 成员会话夹具——用 BUG-20261005005 合入**之前**的旧映射，经 0.1.6 的真实 `dsh-session` 与
 * JSONL 持久化写盘（不手搓 JSON）。产物供 T002 离线修复、T003 dry-run、T011 升级后读回使用。
 *
 * 旧映射取自 {@link SOURCE_COMMIT}（`git show`，与 `git worktree` 另开目录取同一份源码；旧映射只有类型导入，可独立运行）。
 * 持久化取自 `DSH_MIRROR` 指向的 dsh 0.1.6 检出（JSONL 后端不在本仓依赖里），版本须与本仓 dsh 一致。
 *
 * 两个会话（每个都写成 `none` 与 `zstd` 两种压缩各一份，分属两个 root，上游不允许同一 root 混用压缩）：
 *  - A（纯旧映射）：第 1 轮以工具开场（工具前无 assistant 消息）、多工具；第 2 轮无工具；第 2 轮后改标题，
 *    `session/title.messageSeqs` 引用第 2 轮的用户消息（位于第 1 轮的插入点之后）；第 3 轮停止时仍有未返回的工具。
 *  - B（日用实例中途升级的真实情形）：第 1–2 轮旧映射写入后关闭；以当前（BUG-20261005005 之后的）映射接管续写第 3 轮，
 *    工具中途崩溃；再次接管时 0.1.6 的 `interruptedTurnClosers` 按声明块补闭合，产出带 `sourceEventSeqs` 的结果——
 *    它引用的 `tool/call` 位于第 1 轮的插入点之后。
 *  - C（BUG-20261005004 之前的接管）：第 1 轮写入后关闭；接管时映射器不接续轮号（`new` 而非 `resuming`，即该 Bug 修复前的行为），
 *    续写的一轮又记为第 1 轮、消息 id 与第 1 轮撞号；每轮后有 dsh 写的 `workspace/changes{turn}`（轮外的轮号坐标）。
 *    日用 35 个成员会话里有 5 个是这种情形（F035 T002 实测）。
 *
 * 用法：`DSH_MIRROR=~/projects/deepseek-harness node packages/executor-shared/tests/fixtures/v3-member-session/generate.ts`
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { SessionEventMapper as CurrentMapper, type MappedEvent } from '../../../src/mapping.ts'
import { restoredSessionOptions, turnClosers } from '../../../src/restore.ts'

/** BUG-20261005005 修复提交（092e31c）的父提交：旧映射的来源。 */
export const SOURCE_COMMIT = '092e31c^'
const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '../../../../..')
const CWD = '/fixture/workspace'
const EXECUTOR = 'claude-code'
const MODEL = 'claude-opus-fixture'

interface Mapper {
  beginTurn(prompt: string, source?: { readonly rpcId?: string }): readonly MappedEvent[]
  push(event: ExecutorEvent): readonly MappedEvent[]
}
interface Handle {
  read(offset?: number): Promise<{ readonly events: readonly unknown[]; readonly eventState: string }>
  append(events: readonly unknown[]): Promise<void>
  close(): Promise<void>
  readonly header: unknown
  readonly inheritedEventCount: number
}
interface Session {
  readonly header: unknown
  snapshotEvents(offset: number): readonly unknown[]
  append(type: string, data: unknown, opts?: { readonly surfaceOp: 'append' }): unknown
}
interface Host {
  persistence: { create(header: unknown): Promise<Handle>; open(id: string, access: 'write'): Promise<Handle>; flush(): Promise<void> }
  sessions: { create(id: string, opts: unknown): Session; prepare(id: string, opts: unknown): Session; enter(s: Session): () => void; announce(s: Session): void }
  dispose(): Promise<void>
}

const ev = (draft: Record<string, unknown>): ExecutorEvent => ({ at: 1, elapsedMs: 0, ...draft }) as unknown as ExecutorEvent

/** 写入器：事件经 `session.append` 进会话，由 JSONL 后端的 live 路由落盘（与生产同一路径）。 */
class Writer {
  private readonly session: Session
  constructor(session: Session) {
    this.session = session
  }

  write(mapped: readonly MappedEvent[]): void {
    for (const event of mapped) {
      if (event.surfaceOp === undefined) this.session.append(event.type, event.data)
      else this.session.append(event.type, event.data, { surfaceOp: event.surfaceOp })
    }
  }

  /** dsh workspace 插件在轮结束后记的改动标记（只带轮号）。 */
  workspaceChanges(turn: number): void {
    this.session.append('workspace/changes', { turn })
  }

  title(title: string, messageSeqs: readonly number[]): void {
    this.session.append('session/title', { title, messageSeqs, source: { kind: 'fallback' } })
  }

  /** 当前会话里第 `turnIndex` 条用户消息的事件序号。 */
  userSeq(turnIndex: number): number {
    const users = this.session.snapshotEvents(0).filter(e => (e as { type: string }).type === 'user/message')
    return (users[turnIndex] as { seq: number }).seq
  }
}

/** 取旧映射源码到临时目录并加载。 */
async function loadOldMapper(): Promise<new (options: { sessionId: string; executorId: string; model: string }) => Mapper> {
  const source = execFileSync('git', ['-C', REPO, 'show', `${SOURCE_COMMIT}:packages/executor-shared/src/mapping.ts`], { encoding: 'utf8' })
  if (source.includes("type: 'tool-call'")) throw new Error(`${SOURCE_COMMIT} 的映射已写工具声明块：不是修复前的旧映射`)
  const dir = mkdtempSync(join(tmpdir(), 'orkest-f035-old-mapping-'))
  const file = join(dir, 'mapping.ts')
  writeFileSync(file, source)
  try {
    return (await import(pathToFileURL(file).href) as { SessionEventMapper: new (o: unknown) => Mapper }).SessionEventMapper
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** 起一个镜像 dsh 0.1.6 宿主（Cordis、会话表、JSONL 后端同一份模块）。 */
async function host(mirror: string, root: string, compression: 'none' | 'zstd'): Promise<Host> {
  const jsonl = join(mirror, 'packages/session/session-persistence-jsonl')
  const require = createRequire(join(jsonl, 'lib/index.js'))
  const load = async <T>(spec: string): Promise<T> => import(pathToFileURL(require.resolve(spec)).href) as Promise<T>
  const { Context } = await load<{ Context: new () => { plugin(p: unknown, c?: unknown): Promise<unknown>; get(n: string): unknown; fiber: { dispose(): Promise<void> } } }>('@deepseek-ai/cordis')
  const { SessionStore } = await load<{ SessionStore: unknown }>('@deepseek-ai/dsh-session')
  const backend = (await import(pathToFileURL(join(jsonl, 'lib/index.js')).href) as { default: unknown }).default
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(backend, { root, compression })
  return {
    persistence: ctx.get('sessionPersistence') as Host['persistence'],
    sessions: ctx.get('sessions') as Host['sessions'],
    dispose: () => ctx.fiber.dispose(),
  }
}

/** 新建会话并返回写入器（与生产的「建会话 → create(header) → 回填 seed」同序）。 */
async function createSession(h: Host, id: string): Promise<{ writer: Writer; handle: Handle }> {
  const session = h.sessions.create(id, { meta: { cwd: CWD } })
  const handle = await h.persistence.create(session.header)
  const seed = session.snapshotEvents(0)
  if (seed.length > 0) await handle.append(seed)
  return { writer: new Writer(session), handle }
}

/** 接管已落盘的会话（takeover.ts 的恢复事务：读 → 补闭合 → prepare → 补写尾巴）。 */
async function takeOver(h: Host, id: string): Promise<{ writer: Writer; handle: Handle; events: readonly unknown[] }> {
  const handle = await h.persistence.open(id, 'write')
  const cold = await handle.read(0)
  const closers = turnClosers(cold.events)
  if (closers.length > 0) await handle.append(closers)
  const session = h.sessions.prepare(id, restoredSessionOptions(handle, cold, closers))
  const suffix = session.snapshotEvents(cold.events.length + closers.length)
  if (suffix.length > 0) await handle.append(suffix)
  h.sessions.enter(session)
  h.sessions.announce(session)
  const writer = new Writer(session)
  return { writer, handle, events: session.snapshotEvents(0) }
}

type OldMapper = Awaited<ReturnType<typeof loadOldMapper>>

/** 一个阶段一个宿主进程：生产里接管发生在重启后的新进程，会话表是空的。 */
async function phase(boot: () => Promise<Host>, run: (h: Host) => Promise<void>): Promise<void> {
  const h = await boot()
  try {
    await run(h)
  } finally {
    await h.dispose()
  }
}

async function sessionA(h: Host, Old: OldMapper): Promise<void> {
  const id = 'ses_f035_fixture_a'
  const { writer, handle } = await createSession(h, id)
  const m = new Old({ sessionId: id, executorId: EXECUTOR, model: MODEL })
  const push = (draft: Record<string, unknown>): void => writer.write(m.push(ev(draft)))
  // 第 1 轮：以工具开场（本 step 无 assistant 消息），再一段文字后第二个工具，最后文字收尾。
  writer.write(m.beginTurn('列出 src 并读 README', { rpcId: 'exec-a1' }))
  writer.title('列出 src 并读 README', [writer.userSeq(0)])
  push({ kind: 'tool_use', callId: 'a-c1', name: 'Bash', input: { command: 'ls src' } })
  push({ kind: 'tool_result', callId: 'a-c1', output: 'index.ts\nmapping.ts', status: 'completed' })
  push({ kind: 'text', delta: '目录里有两个文件，接着读 README。' })
  push({ kind: 'tool_use', callId: 'a-c2', name: 'Read', input: { file_path: 'README.md' } })
  push({ kind: 'tool_result', callId: 'a-c2', output: '# fixture', status: 'completed' })
  push({ kind: 'text', delta: 'README 只有标题。' })
  push({ kind: 'turn_completed' })
  // 第 2 轮：无工具。
  writer.write(m.beginTurn('总结一下', { rpcId: 'exec-a2' }))
  push({ kind: 'thinking', delta: '只需要复述。' })
  push({ kind: 'text', delta: '两个源文件，README 为空壳。' })
  push({ kind: 'turn_completed' })
  // 改标题：引用第 2 轮的用户消息（在第 1 轮插入点之后，修复须重映射）。
  writer.title('列出 src、读 README 并总结', [writer.userSeq(0), writer.userSeq(1)])
  // 第 3 轮：一个工具返回，另一个在停止时仍未返回。
  writer.write(m.beginTurn('跑测试', { rpcId: 'exec-a3' }))
  push({ kind: 'text', delta: '先构建再测试。' })
  push({ kind: 'tool_use', callId: 'a-c3', name: 'Bash', input: { command: 'npm run build' } })
  push({ kind: 'tool_result', callId: 'a-c3', output: 'ok', status: 'completed' })
  push({ kind: 'tool_use', callId: 'a-c4', name: 'Bash', input: { command: 'npm test' } })
  push({ kind: 'status', state: 'stopped' })
  await h.persistence.flush()
  await handle.close()
}

async function sessionB(boot: () => Promise<Host>, Old: OldMapper): Promise<void> {
  const id = 'ses_f035_fixture_b'
  const options = { sessionId: id, executorId: EXECUTOR, model: MODEL }
  await phase(boot, async h => {
    const { writer, handle } = await createSession(h, id)
    const m = new Old(options)
    const push = (draft: Record<string, unknown>): void => writer.write(m.push(ev(draft)))
    writer.write(m.beginTurn('检查依赖版本', { rpcId: 'exec-b1' }))
    writer.title('检查依赖版本', [writer.userSeq(0)])
    push({ kind: 'text', delta: '看 package.json。' })
    push({ kind: 'tool_use', callId: 'b-c1', name: 'Read', input: { file_path: 'package.json' } })
    push({ kind: 'tool_result', callId: 'b-c1', output: '{"name":"x"}', status: 'completed' })
    push({ kind: 'tool_use', callId: 'b-c2', name: 'Bash', input: { command: 'pnpm ls' } })
    push({ kind: 'tool_result', callId: 'b-c2', output: 'x@1.0.0', status: 'failed' })
    push({ kind: 'turn_completed' })
    writer.write(m.beginTurn('为什么失败', { rpcId: 'exec-b2' }))
    push({ kind: 'text', delta: 'pnpm ls 在没有锁文件时报错。' })
    push({ kind: 'turn_completed' })
    await h.persistence.flush()
    await handle.close()
  })
  await phase(boot, async h => {
    // 日用实例升级到 BUG-20261005005 之后的版本：接管后以当前映射续写，第 3 轮工具中途崩溃（不关轮、不 close）。
    const { writer, handle, events } = await takeOver(h, id)
    const m = CurrentMapper.resuming(options, events)
    const push = (draft: Record<string, unknown>): void => writer.write(m.push(ev(draft)))
    writer.write(m.beginTurn('补一个锁文件再试', { rpcId: 'exec-b3' }))
    push({ kind: 'text', delta: '先装依赖。' })
    push({ kind: 'tool_use', callId: 'b-c3', name: 'Bash', input: { command: 'pnpm install' } })
    push({ kind: 'tool_result', callId: 'b-c3', output: 'done', status: 'completed' })
    push({ kind: 'tool_use', callId: 'b-c4', name: 'Bash', input: { command: 'pnpm ls' } })
    await h.persistence.flush()
    await handle.close()
  })
  await phase(boot, async h => {
    // 崩溃后再次接管：0.1.6 的补闭合按声明块认出 b-c4，补写带 sourceEventSeqs 的结果。
    const { handle } = await takeOver(h, id)
    await h.persistence.flush()
    await handle.close()
  })
}

async function sessionC(boot: () => Promise<Host>, Old: OldMapper): Promise<void> {
  const id = 'ses_f035_fixture_c'
  const options = { sessionId: id, executorId: EXECUTOR, model: MODEL }
  await phase(boot, async h => {
    const { writer, handle } = await createSession(h, id)
    const m = new Old(options)
    const push = (draft: Record<string, unknown>): void => writer.write(m.push(ev(draft)))
    writer.write(m.beginTurn('看一下 git 状态', { rpcId: 'exec-c1' }))
    writer.title('看一下 git 状态', [writer.userSeq(0)])
    push({ kind: 'tool_use', callId: 'c-c1', name: 'Bash', input: { command: 'git status' } })
    push({ kind: 'tool_result', callId: 'c-c1', output: 'clean', status: 'completed' })
    push({ kind: 'text', delta: '工作区干净。' })
    push({ kind: 'turn_completed' })
    writer.workspaceChanges(1)
    await h.persistence.flush()
    await handle.close()
  })
  await phase(boot, async h => {
    // BUG-20261005004 修复前：接管后映射器从 0 起，续写的一轮又是第 1 轮。
    const { writer, handle } = await takeOver(h, id)
    const m = new Old(options)
    const push = (draft: Record<string, unknown>): void => writer.write(m.push(ev(draft)))
    writer.write(m.beginTurn('再看一下最近的提交', { rpcId: 'exec-c2' }))
    push({ kind: 'text', delta: '看 log。' })
    push({ kind: 'tool_use', callId: 'c-c2', name: 'Bash', input: { command: 'git log -1' } })
    push({ kind: 'tool_result', callId: 'c-c2', output: 'abc123', status: 'completed' })
    push({ kind: 'turn_completed' })
    writer.workspaceChanges(1)
    await h.persistence.flush()
    await handle.close()
  })
}

async function main(): Promise<void> {
  const mirror = process.env.DSH_MIRROR
  if (mirror === undefined) throw new Error('需要 DSH_MIRROR 指向 dsh 0.1.6 源码检出（JSONL 后端已构建）')
  const theirs = (JSON.parse(readFileSync(join(mirror, 'packages/session/session-persistence-jsonl/package.json'), 'utf8')) as { version: string }).version
  const ours = (createRequire(import.meta.url)('@deepseek-ai/dsh-session-persistence/package.json') as { version: string }).version
  if (theirs !== ours || !existsSync(join(mirror, 'packages/session/session-persistence-jsonl/lib/index.js'))) {
    throw new Error(`镜像 JSONL 后端（${theirs}）须与本仓 dsh（${ours}）同版本且已构建`)
  }
  const Old = await loadOldMapper()
  for (const compression of ['none', 'zstd'] as const) {
    const root = join(HERE, compression)
    rmSync(root, { recursive: true, force: true })
    const boot = (): Promise<Host> => host(mirror, root, compression)
    await phase(boot, h => sessionA(h, Old))
    await sessionB(boot, Old)
    await sessionC(boot, Old)
    // 写所有权租约文件只在进程存活期间有意义，不入库。
    for (const entry of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (entry.endsWith('session.lock')) rmSync(join(root, entry))
    }
  }
  const commit = execFileSync('git', ['-C', REPO, 'rev-parse', SOURCE_COMMIT], { encoding: 'utf8' }).trim()
  writeFileSync(join(HERE, 'SOURCE'), `old-mapping-commit: ${commit}\ndsh: ${ours}\n`)
}

await main()
