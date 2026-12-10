/**
 * F018 T016（FR-008 / TR-002 / IR-005 / AC-006）——工具结果的终态与入参补充在会话日志里保真。
 *
 * 读时派生（core-service T026）只看落盘的东西：错误标志、补写常量正文、入参补充。三处任何一处丢了，
 * 「CLI 自行处理的调用」就会被误判（失败记成已执行、关轮补写记成未成功、晚到的入参显示「未记录」），
 * 而执行期一切正常。所以这里不止测映射器的产出，还要**经真实 Session 写入、再走读盘校验与恢复读回**：
 * 写出读盘会被判损坏的事件，同样是静默的（BUG-20261005005 的教训）。
 *
 * 真实 JSONL 后端只在 `DSH_MIRROR` 指向同版本的 dsh 源码检出时跑（与 core-ui 的镜像比对同一口径）；
 * 不设时由同版本的 `Session.append` 校验 + `validateStoredEvents`（JSONL 读盘用的同一个校验器）+ 恢复兜底。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import { SessionStore } from '@deepseek-ai/dsh-session'
import { validateStoredEvents } from '@deepseek-ai/dsh-session-persistence'
import { TOOL_INPUT_META_KEY, UNRETURNED_TOOL_RESULT_TEXT, type ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { SessionEventMapper, UNRETURNED_TOOL_RESULT_TEXT as REEXPORTED, type MappedEvent } from '../src/mapping.ts'
import { restoredSessionOptions, turnClosers } from '../src/restore.ts'
import { assertV4Lifecycle } from './support/v4-lifecycle.ts'

const SESSION_ID = 'ses_status'
const OPTIONS = { sessionId: SESSION_ID, executorId: 'opencode', model: 'm' }
const RAW = { stdout: 'same output' }

type Draft = Record<string, unknown> & { kind: ExecutorEvent['kind'] }
const ev = (draft: Draft): ExecutorEvent => ({ at: 1, elapsedMs: 0, ...draft }) as unknown as ExecutorEvent

/**
 * 一轮里同一 `rawOutput` 的三种终态、一个入参晚到的调用、一个停止时仍未返回的调用（也带入参补充）。
 * @returns 映射器按 append 顺序产出的全部会话事件。
 */
function script(): MappedEvent[] {
  const mapper = new SessionEventMapper(OPTIONS)
  const out: MappedEvent[] = [...mapper.beginTurn('跑一轮', { rpcId: 'exec-1' })]
  const push = (draft: Draft): void => { out.push(...mapper.push(ev(draft))) }
  push({ kind: 'tool_use', callId: 'ok', name: 'bash', input: { command: 'make' } })
  push({ kind: 'tool_result', callId: 'ok', output: RAW, status: 'completed' })
  push({ kind: 'tool_use', callId: 'bad', name: 'bash', input: { command: 'make' } })
  push({ kind: 'tool_result', callId: 'bad', output: RAW, status: 'failed' })
  push({ kind: 'tool_use', callId: 'cut', name: 'bash', input: { command: 'make' } })
  push({ kind: 'tool_result', callId: 'cut', output: RAW, status: 'cancelled' })
  // OpenCode 入参晚到：首帧 input = {}，完整入参随后补充（探针 O3）。
  push({ kind: 'tool_use', callId: 'late', name: 'bash', input: {} })
  push({ kind: 'tool_input', callId: 'late', input: { command: 'rm -rf build' } })
  push({ kind: 'tool_result', callId: 'late', output: RAW, status: 'completed' })
  // 未声明的调用来补充：没有可挂的结果，不落盘（也不得抛错打断事件泵）。
  push({ kind: 'tool_input', callId: 'ghost', input: { command: 'x' } })
  push({ kind: 'tool_use', callId: 'hang', name: 'bash', input: {} })
  push({ kind: 'tool_input', callId: 'hang', input: { command: 'sleep 100' } })
  push({ kind: 'status', state: 'stopped' })
  return out
}

interface StoredResult { readonly isError: boolean; readonly text: string; readonly meta: unknown }

/** 本用例用到的 `Session` 面（上游的事件类型参数按事件类型收窄，逐条写 cast 不如收成结构视图）。 */
interface AppendableSession {
  readonly header: unknown
  snapshotEvents(from: never): readonly unknown[]
  append(type: string, data: unknown, opts?: { readonly surfaceOp: 'append' }): unknown
}

/** 按 `MappedEvent` 逐条 append（与 `agent.ts` 的写法一致：只有消息类带 surfaceOp）。 */
function appendAll(session: AppendableSession, mapped: readonly MappedEvent[]): void {
  for (const event of mapped) {
    if (event.surfaceOp === undefined) session.append(event.type, event.data)
    else session.append(event.type, event.data, { surfaceOp: event.surfaceOp })
  }
}

/** 从（读回的）会话事件里取某个调用的结果：V4 形状（F035），错误标志在消息上、内容块直接是文本` 块里。 */
function resultOf(events: readonly unknown[], callId: string): StoredResult {
  const hits = events.filter(e => {
    const event = e as { type: string; data: { message?: { source?: { callId?: string } } } }
    return event.type === 'tool/result' && event.data.message?.source?.callId === callId
  })
  assert.equal(hits.length, 1, `${callId} 应恰有一条结果`)
  const data = (hits[0] as { data: { message: { role: string; toolCallId: string; isError?: boolean; content: { text: string }[] }; meta?: unknown } }).data
  assert.equal(data.message.role, 'tool')
  assert.equal(data.message.toolCallId, callId, 'toolCallId 必须等于 source.callId')
  return { isError: data.message.isError === true, text: data.message.content[0]!.text, meta: data.meta }
}

/** 工具声明（`tool/call`）原样，不因入参补充被改写。 */
function callArgs(events: readonly unknown[], callId: string): string {
  const call = events.find(e => (e as { type: string; data: { callId?: string } }).type === 'tool/call' && (e as { data: { callId?: string } }).data.callId === callId)
  return (call as { data: { arguments: string } }).data.arguments
}

/**
 * 经同版本真实 `Session` 写入（`append` 校验事件形状与 surface 元数据），JSON 往返模拟落盘，
 * 再走读盘校验（`validateStoredEvents`）与恢复（`sessions.prepare`，接管同一入参）读回。
 * @param mapped - 映射器产出的事件。
 * @returns 恢复出的会话里的全部事件。
 */
async function writeAndReload(mapped: readonly MappedEvent[]): Promise<readonly unknown[]> {
  const writer = new Context()
  await writer.plugin(SessionStore)
  const session = (writer.get('sessions') as SessionStore).create(SESSION_ID as never, { meta: { cwd: '/tmp' } }) as unknown as AppendableSession
  appendAll(session, mapped)
  const header = JSON.parse(JSON.stringify(session.header)) as never
  const stored = JSON.parse(JSON.stringify(session.snapshotEvents(0 as never))) as never[]
  await writer.fiber.dispose()

  const events = validateStoredEvents(header, stored)
  const reader = new Context()
  await reader.plugin(SessionStore)
  const restored = (reader.get('sessions') as SessionStore).prepare(SESSION_ID as never, restoredSessionOptions(
    { header, inheritedEventCount: 0 },
    { events, eventState: 'detached' },
    turnClosers(events),
  ) as never)
  const out = (restored as unknown as AppendableSession).snapshotEvents(0 as never)
  await reader.fiber.dispose()
  return out
}

test('T016：tool_result 按统一事件 status 写错误标志——failed / cancelled 为 true，completed 为 false', () => {
  const mapped = script()
  assert.deepEqual(['ok', 'bad', 'cut', 'late'].map(id => resultOf(mapped, id).isError), [false, true, true, false])
  assert.deepEqual(['ok', 'bad', 'cut'].map(id => resultOf(mapped, id).text), Array(3).fill(JSON.stringify(RAW)), '正文同一 rawOutput：只能靠错误标志区分')
})

test('T016：关轮补写未返回的结果，正文是导出常量（任何关轮原因都一样），错误标志为 true', () => {
  assert.equal(REEXPORTED, UNRETURNED_TOOL_RESULT_TEXT, 'executor-shared 再导出契约包的同一常量')
  const hang = resultOf(script(), 'hang')
  assert.deepEqual([hang.isError, hang.text], [true, UNRETURNED_TOOL_RESULT_TEXT])
  for (const closing of [ev({ kind: 'status', state: 'exited' }), ev({ kind: 'error', code: 'protocol', message: 'boom' }), ev({ kind: 'turn_completed' })]) {
    const mapper = new SessionEventMapper(OPTIONS)
    const out = [...mapper.beginTurn('x'), ...mapper.push(ev({ kind: 'tool_use', callId: 'c', name: 'bash', input: {} })), ...mapper.push(closing)]
    assert.equal(resultOf(out, 'c').text, UNRETURNED_TOOL_RESULT_TEXT, `关轮原因 ${closing.kind}`)
  }
})

test('T016：入参补充只追加——挂在该调用的结果上（含关轮补写的结果），工具声明不改写；无处可挂的不落盘', () => {
  const mapped = script()
  assert.deepEqual(resultOf(mapped, 'late').meta, { [TOOL_INPUT_META_KEY]: { command: 'rm -rf build' } })
  assert.deepEqual(resultOf(mapped, 'hang').meta, { [TOOL_INPUT_META_KEY]: { command: 'sleep 100' } })
  assert.equal(callArgs(mapped, 'late'), '{}', '已写入的工具声明保持首帧原样（V4 不可改写已落盘声明）')
  assert.equal(resultOf(mapped, 'ok').meta, undefined, '没有补充的调用不带 meta')
  assert.ok(!JSON.stringify(mapped).includes('ghost'), '未声明调用的补充不落盘')
  // 结果之后才到的补充同样无处可挂：不写、不抛。
  const mapper = new SessionEventMapper(OPTIONS)
  mapper.beginTurn('x')
  mapper.push(ev({ kind: 'tool_use', callId: 'c', name: 'bash', input: {} }))
  mapper.push(ev({ kind: 'tool_result', callId: 'c', output: 'o', status: 'completed' }))
  assert.deepEqual(mapper.push(ev({ kind: 'tool_input', callId: 'c', input: { command: 'late' } })), [])
})

test('T016：经真实 Session 写入后读盘校验并恢复读回——不报损坏；failed / completed 仍可区分，补写常量与入参补充都在', async () => {
  const mapped = script()
  assertV4Lifecycle(mapped)
  const events = await writeAndReload(mapped)
  assert.deepEqual(['ok', 'bad', 'cut', 'late', 'hang'].map(id => resultOf(events, id).isError), [false, true, true, false, true])
  assert.equal(resultOf(events, 'hang').text, UNRETURNED_TOOL_RESULT_TEXT)
  assert.deepEqual(resultOf(events, 'late').meta, { [TOOL_INPUT_META_KEY]: { command: 'rm -rf build' } })
  assert.equal(callArgs(events, 'late'), '{}')
})

test('T016：真实 JSONL 后端写入、关闭、重开读回不报损坏（需 DSH_MIRROR 指向同版本 dsh 源码检出）', async t => {
  const mirror = process.env.DSH_MIRROR
  if (mirror === undefined) return t.skip('DSH_MIRROR 未设：真实 JSONL 后端不在本仓依赖里')
  const jsonl = join(mirror, 'packages/session/session-persistence-jsonl')
  const ours = createRequire(import.meta.url)('@deepseek-ai/dsh-session-persistence/package.json') as { version: string }
  const theirs = existsSync(join(jsonl, 'lib/index.js')) ? (JSON.parse(readFileSync(join(jsonl, 'package.json'), 'utf8')) as { version: string }).version : undefined
  if (theirs !== ours.version) return t.skip(`镜像的 JSONL 后端（${String(theirs)}）与本仓 dsh（${ours.version}）不同版本或未构建：V3 形状只对同版本有意义`)

  // 整条链都用镜像那一份（Cordis、会话表、JSONL 后端同一份模块），与生产的「建会话 → create(header) → 回填 seed → live 路由」同序。
  const require = createRequire(join(jsonl, 'lib/index.js'))
  const load = async <T>(spec: string): Promise<T> => import(pathToFileURL(require.resolve(spec)).href) as Promise<T>
  const { Context: MirrorContext } = await load<{ Context: typeof Context }>('@deepseek-ai/cordis')
  const { SessionStore: MirrorStore } = await load<{ SessionStore: typeof SessionStore }>('@deepseek-ai/dsh-session')
  const backend = await import(pathToFileURL(join(jsonl, 'lib/index.js')).href) as unknown
  const root = await mkdtemp(join(tmpdir(), 'orkest-t016-jsonl-'))
  const ctx = new MirrorContext() as unknown as { plugin(plugin: unknown, config?: unknown): Promise<unknown>; get(name: string): unknown; fiber: { dispose(): Promise<void> } }
  try {
    await ctx.plugin(MirrorStore)
    await ctx.plugin(backend, { root, compression: 'none' })
    const persistence = ctx.get('sessionPersistence') as {
      create(header: unknown): Promise<{ append(events: readonly unknown[]): Promise<void>; close(): Promise<void> }>
      open(id: string, access: 'read'): Promise<{ read(): Promise<{ events: readonly unknown[] }>; close(): Promise<void> }>
      flush(): Promise<void>
    }
    const session = (ctx.get('sessions') as SessionStore).create(SESSION_ID as never, { meta: { cwd: root } }) as unknown as AppendableSession
    const handle = await persistence.create(session.header)
    const seed = session.snapshotEvents(0 as never)
    if (seed.length > 0) await handle.append(seed)
    appendAll(session, script())
    await persistence.flush()
    await handle.close()
    const reader = await persistence.open(SESSION_ID, 'read')
    const { events } = await reader.read()
    await reader.close()
    assert.deepEqual(['ok', 'bad', 'cut', 'late', 'hang'].map(id => resultOf(events, id).isError), [false, true, true, false, true])
    assert.equal(resultOf(events, 'hang').text, UNRETURNED_TOOL_RESULT_TEXT)
    assert.deepEqual(resultOf(events, 'late').meta, { [TOOL_INPUT_META_KEY]: { command: 'rm -rf build' } })
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
