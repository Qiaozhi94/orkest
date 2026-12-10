/**
 * F007 T018 真实 `opencode acp` 冒烟的夹具：产品装配（`createOpencodeAdapter` + 真实 runner / `ctx.subprocess`）、
 * 一轮的驱动（边收事件边按剧本应答审批）、成员进程的只读观测（经 /proc 找到本次拉起的 opencode 进程，读 cmdline / environ /
 * 监听端口——只在测试里做，用来核验隔离，不是产品路径）。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, readlinkSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'
import type { AcpSession } from '@qiaozhi/orkest-executor-acp'

/**
 * 事件读取器：同一时刻只有一个在途的 `next()`。超时返回 'timeout' 但**保留**那次 `next()`，下次接着等它——
 * 否则超时丢下的 `next()` 会吞掉下一轮的第一个事件（`running` / `approval_request`）。
 */
export class EventReader {
  readonly #iterator: AsyncIterator<ExecutorEvent>
  #pending: Promise<IteratorResult<ExecutorEvent>> | undefined

  constructor(events: AsyncIterable<ExecutorEvent>) {
    this.#iterator = events[Symbol.asyncIterator]()
  }

  async next(timeoutMs: number): Promise<IteratorResult<ExecutorEvent> | 'timeout'> {
    this.#pending ??= this.#iterator.next()
    let timer: ReturnType<typeof setTimeout> | undefined
    const result = await Promise.race([this.#pending, new Promise<'timeout'>(resolve => { timer = setTimeout(() => { resolve('timeout') }, Math.max(1, timeoutMs)) })])
    clearTimeout(timer)
    if (result !== 'timeout') this.#pending = undefined
    return result
  }
}

/** 一轮的剧本：审批怎么答、何时引导 / 停止。 */
export interface TurnScript {
  readonly onApproval?: (event: Extract<ExecutorEvent, { kind: 'approval_request' }>) => 'allow' | 'deny'
  /** 每来一个事件调用一次；返回 true 表示剧本已做完它的干预。 */
  readonly onEvent?: (event: ExecutorEvent, session: AcpSession) => Promise<void> | void
  readonly timeoutMs?: number
}

/** 一轮观测到的事实。 */
export interface TurnRun {
  readonly events: ExecutorEvent[]
  readonly text: string
  readonly errors: readonly string[]
  readonly finished: boolean
}

/** 从会话迭代器收一轮（到 `turn_completed` 或终止 status 为止），审批按剧本应答。 */
export async function driveTurn(session: AcpSession, reader: EventReader, script: TurnScript = {}): Promise<TurnRun> {
  const events: ExecutorEvent[] = []
  // 缺省 420s：大于适配器的「在飞无进展」预算（300s），卡住的轮先由适配器自己以 protocol 结算。
  const deadline = Date.now() + (script.timeoutMs ?? 420_000)
  let finished = false
  while (Date.now() < deadline) {
    const next = await reader.next(deadline - Date.now())
    if (next === 'timeout' || next.done === true) break
    const event = next.value
    events.push(event)
    if (event.kind === 'approval_request') {
      const decision = script.onApproval?.(event) ?? 'deny'
      await session.approve({ requestId: event.requestId, decision, scope: 'session' })
    }
    await script.onEvent?.(event, session)
    // 轮次终点：本次收集里见过 running 之后的 idle / stopped / exited（失败轮没有 turn_completed，但有 idle）。
    if (event.kind === 'status' && ['idle', 'stopped', 'exited'].includes(event.state) && events.some(e => e.kind === 'status' && e.state === 'running')) {
      finished = true
      break
    }
  }
  // 终态之后还会紧跟几条（停止时 turn_completed 在 stopped 之后；引导那次的第二个回执晚到几十毫秒）：短暂收尾。
  if (finished) events.push(...await drainFor(reader, 1_500))
  return {
    events,
    text: events.filter(e => e.kind === 'text').map(e => (e as { delta: string }).delta).join(''),
    errors: events.filter(e => e.kind === 'error').map(e => `${(e as { code: string }).code}: ${(e as { message: string }).message}`),
    finished,
  }
}

/** 在 `ms` 内把已到的事件收完（不等新的轮次）。 */
async function drainFor(reader: EventReader, ms: number): Promise<ExecutorEvent[]> {
  const out: ExecutorEvent[] = []
  const deadline = Date.now() + ms
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return out
    const next = await reader.next(remaining)
    if (next === 'timeout' || next.done === true) return out
    out.push(next.value)
  }
}

/** 等会话就绪（或失败）。 */
export async function untilReady(reader: EventReader, timeoutMs = 120_000): Promise<ExecutorEvent[]> {
  const events: ExecutorEvent[] = []
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const next = await reader.next(deadline - Date.now())
    if (next === 'timeout' || next.done === true) break
    events.push(next.value)
    if (next.value.kind === 'status' && next.value.state === 'ready') break
    if (next.value.kind === 'error') break
  }
  return events
}

/** 本机上 cwd 为 `workspace` 的 `opencode acp` 进程（测试里只读观测用）。 */
export interface MemberProcess {
  readonly pid: number
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly ports: readonly number[]
}

export function findMember(workspace: string): MemberProcess | undefined {
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue
    try {
      const argv = readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean)
      if (!argv.includes('acp') || readlinkSync(`/proc/${entry}/cwd`) !== workspace) continue
      const env = Object.fromEntries(readFileSync(`/proc/${entry}/environ`, 'utf8').split('\0').filter(Boolean).map(kv => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]))
      if (env['OPENCODE_SERVER_PASSWORD'] === undefined) continue
      return { pid: Number(entry), argv, env, ports: listeningPorts(Number(entry)) }
    } catch {
      /* 进程已退出或无权读 */
    }
  }
  return undefined
}

function listeningPorts(pid: number): number[] {
  try {
    const out = execFileSync('ss', ['-ltnpH'], { encoding: 'utf8' })
    return out.split('\n').filter(line => line.includes(`pid=${String(pid)},`)).map(line => Number(/:(\d+)\s/u.exec(line)?.[1])).filter(n => Number.isFinite(n) && n > 0)
  } catch {
    return []
  }
}

/** 对成员 HTTP 服务发一个请求，返回状态码。 */
export async function httpStatus(port: number, auth?: string): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${String(port)}/config`, auth === undefined ? {} : { headers: { authorization: `Basic ${Buffer.from(auth).toString('base64')}` } })
  await response.body?.cancel()
  return response.status
}

/** 轮次没按时结束：停止并收尾，免得下一步撞上 session_busy 连锁失败（证据里保留这一轮的事件）。 */
export async function settleOrStop(session: AcpSession, reader: EventReader, run: TurnRun): Promise<TurnRun> {
  if (run.finished) return run
  await session.stop().catch(() => undefined)
  const tail = await driveTurn(session, reader, { timeoutMs: 120_000 })
  return { ...run, events: [...run.events, ...tail.events], errors: [...run.errors, '（驱动超时，已停止）', ...tail.errors] }
}

/** 模型服务侧的连接失败（代理 / 上游时通时断）：环境阻塞，不是产品缺陷——跳过并写明原因，不计为通过。 */
export const MODEL_SERVICE_DOWN = /Cannot connect to API|socket connection was closed|stream error|ECONNRESET|ECONNREFUSED|fetch failed/iu

/** 一轮没有任何可见内容且错误全是连接失败 → 返回跳过原因。 */
export function modelServiceBlocked(run: TurnRun | undefined): string | undefined {
  if (run === undefined || run.text.length > 0 || run.events.some(e => e.kind === 'tool_use')) return undefined
  const blocked = run.errors.filter(e => MODEL_SERVICE_DOWN.test(e))
  return blocked.length > 0 ? `模型服务不可达（环境阻塞，非产品缺陷）：${blocked.join(' | ')}` : undefined
}

/** 冒烟所用 OpenCode 的会话库：照 OpenCode 认 `OPENCODE_DB`（绝对路径原样、相对路径落在数据目录下），否则数据目录下的 `opencode.db`。 */
export function opencodeDbFile(home: string = homedir()): string {
  const named = process.env['OPENCODE_DB']
  const dataDir = join(home, '.local/share/opencode')
  return named === undefined || named === '' ? join(dataDir, 'opencode.db') : isAbsolute(named) ? named : join(dataDir, named)
}

/**
 * F040：冒烟建的成员会话用完即删（会话即删）——按工作目录在用户会话库里找（只读，python3 sqlite3），再用 CLI 删
 * （2.x `--standalone`，1.x `--pure`；不调用 `opencode service *`）。返回删不掉的（写进断言 / 证据）。
 * @param dirs - 冒烟用过的工作目录。
 * @param version - 本机 OpenCode 版本（定删除参数）。
 */
export function deleteSessionsIn(dirs: readonly string[], version: string | undefined, binary = 'opencode'): string[] {
  const db = opencodeDbFile()
  const query = `import sqlite3,json,sys\nc=sqlite3.connect('file:${db}?mode=ro',uri=True)\nids=[]\nfor t in ('session_v2','session'):\n  try: ids+=[r[0] for r in c.execute(f'select id from {t} where directory in ({",".join("?"*len(sys.argv[1:]))})',sys.argv[1:])]\n  except Exception: pass\nprint(json.dumps(sorted(set(ids))))`
  let ids: string[]
  try { ids = JSON.parse(execFileSync('python3', ['-c', query, ...dirs], { encoding: 'utf8', timeout: 30_000 })) as string[] } catch (error) { return [`读会话库失败：${String(error).slice(0, 120)}`] }
  const flag = (version ?? '').startsWith('2.') ? '--standalone' : '--pure'
  const failures: string[] = []
  for (const id of ids) {
    try { execFileSync(binary, ['session', 'delete', id, flag], { timeout: 60_000, stdio: 'ignore' }) } catch (error) { failures.push(`${id}：${String(error).slice(0, 120)}`) }
  }
  return failures
}

/**
 * 用户 OpenCode TUI 的输入历史（`~/.local/state/opencode/prompt-history.jsonl`）：只有 TUI 写，用户在冒烟期间自己用 TUI 就会变，
 * 不进「状态文件不变」的 sha 比对；改为单独断言冒烟期间新增的历史行里没有冒烟的提示词（成员 / 探测进程从不写它）。
 */
export const TUI_PROMPT_HISTORY = 'prompt-history.jsonl'

/** 文件里的行数（读不到记 0）。 */
export function lineCount(path: string): number {
  try { return readFileSync(path, 'utf8').split('\n').filter(Boolean).length } catch { return 0 }
}

/** 第 `from` 行之后新增的行里，含任一标记的行。 */
export function newLinesWith(path: string, from: number, markers: readonly string[]): string[] {
  try { return readFileSync(path, 'utf8').split('\n').filter(Boolean).slice(from).filter(line => markers.some(m => line.includes(m))) } catch { return [] }
}

/** 用户 OpenCode 配置 / 状态文件的 sha256（前 16 位；service.json 与 TUI 输入历史除外——前者记后台服务 pid，后者只由用户用 TUI 时写）。 */
export function userOpencodeFiles(home: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const dir of [join(home, '.config/opencode'), join(home, '.local/state/opencode')]) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      const p = join(dir, f)
      if (f !== 'service.json' && f !== TUI_PROMPT_HISTORY && statSync(p).isFile()) out[p] = createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)
    }
  }
  return out
}

/** 用户会话库里的会话数（只读；2.x `session_v2`、1.x `session`；读不到记 n/a 不判）。 */
export function opencodeSessionCount(home: string): string {
  for (const table of ['session_v2', 'session']) {
    try { return execFileSync(process.env['SQLITE3'] ?? 'sqlite3', ['-readonly', opencodeDbFile(home), `select count(*) from ${table}`], { encoding: 'utf8', timeout: 30_000 }).trim() } catch { /* 下一张 */ }
  }
  return 'n/a'
}

/** 后台服务 pid（读 service.json；没有服务 = undefined）。 */
export function opencodeServicePid(home: string): number | undefined {
  try { return (JSON.parse(readFileSync(join(home, '.local/state/opencode/service.json'), 'utf8')) as { pid?: number }).pid } catch { return undefined }
}
