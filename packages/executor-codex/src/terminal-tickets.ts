/** F054 UX-001: a terminal confirms a single-use host ticket through a private Unix socket. */
import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CodexLoginOutcome, CodexLoginReply } from '@qiaozhi/orkest-contracts'
import { asRecord } from './json.ts'

const TICKET_MS = 60_000
const MAX_TICKETS = 32
const TICKET_PATTERN = /^[a-f0-9]{48}$/u
const helper = fileURLToPath(new URL('./codex-terminal-login.mjs', import.meta.url))

function shellQuote(value: string): string {
  if (/[\r\n\0]/u.test(value)) throw new Error('登录命令含无效路径')
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

interface TicketOptions {
  readonly current: () => boolean
  readonly begin: (owner: string, signal: AbortSignal) => Promise<{ reply: CodexLoginReply; done?: Promise<CodexLoginOutcome> }>
}

interface Endpoint {
  readonly dir: string
  readonly path: string
  readonly server: Server
}

export class CodexTerminalTickets {
  readonly #options: TicketOptions
  readonly #tickets = new Map<string, { readonly owner: string; readonly expiresAt: number }>()
  readonly #sockets = new Set<Socket>()
  #endpoint: Promise<Endpoint> | undefined

  constructor(options: TicketOptions) { this.#options = options }

  async issue(owner: string): Promise<Extract<CodexLoginReply, { kind: 'terminal' }>> {
    const endpoint = await (this.#endpoint ??= this.#listen().catch((error: unknown) => { this.#endpoint = undefined; throw error }))
    if (!this.#options.current()) throw new Error('Codex 账号已移除')
    const now = Date.now()
    for (const [token, ticket] of this.#tickets) if (ticket.expiresAt <= now) this.#tickets.delete(token)
    if (this.#tickets.size >= MAX_TICKETS) throw new Error('待兑换的登录票据过多')
    const token = randomBytes(24).toString('hex')
    const expiresAt = now + TICKET_MS
    this.#tickets.set(token, { owner, expiresAt })
    const command = [shellQuote(process.execPath), shellQuote(helper), '--endpoint', shellQuote(endpoint.path), '--ticket', shellQuote(token)].join(' ')
    return { kind: 'terminal', command, expiresAt }
  }

  async #listen(): Promise<Endpoint> {
    const dir = await mkdtemp(join(tmpdir(), 'ac-login-'))
    const path = join(dir, 'login.sock')
    const server = createServer(socket => { this.#connection(socket) })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(path, () => { server.removeListener('error', reject); resolve() })
      })
      server.on('error', () => { server.close() })
      server.unref()
      await chmod(path, 0o600)
      return { dir, path, server }
    } catch (error) {
      server.close()
      await rm(dir, { recursive: true, force: true })
      throw error
    }
  }

  #connection(socket: Socket): void {
    this.#sockets.add(socket)
    const abort = new AbortController()
    const timer = setTimeout(() => socket.destroy(), 3_000)
    let line = ''
    const cleanup = () => {
      clearTimeout(timer)
      this.#sockets.delete(socket)
      abort.abort()
    }
    socket.on('error', () => socket.destroy())
    socket.once('close', cleanup)
    const receive = (chunk: string) => {
      line += chunk
      if (line.length > 512) { socket.destroy(); return }
      if (!line.includes('\n')) return
      clearTimeout(timer)
      socket.removeListener('data', receive)
      void this.#redeem(socket, line, abort.signal).catch(() => {
        socket.end(JSON.stringify({ kind: 'failed', reason: '终端登录无法启动' }) + '\n')
      })
    }
    socket.setEncoding('utf8')
    socket.on('data', receive)
  }

  async #redeem(socket: Socket, line: string, signal: AbortSignal): Promise<void> {
    let token: unknown
    try { token = asRecord(JSON.parse(line)).ticket } catch { /* invalid request */ }
    const ticket = typeof token === 'string' && TICKET_PATTERN.test(token) ? this.#tickets.get(token) : undefined
    if (typeof token === 'string') this.#tickets.delete(token)
    if (ticket === undefined || ticket.expiresAt <= Date.now() || !this.#options.current()) {
      socket.end(JSON.stringify({ kind: 'failed', reason: '登录票据无效、超时或已使用' }) + '\n')
      return
    }
    const { reply, done } = await this.#options.begin(ticket.owner, signal)
    if (socket.destroyed) return
    if (done === undefined) {
      socket.end(JSON.stringify(reply) + '\n')
      return
    }
    socket.write(JSON.stringify(reply) + '\n')
    const outcome = await done
    if (!socket.destroyed) socket.end(JSON.stringify(outcome) + '\n')
  }

  async close(): Promise<void> {
    this.#tickets.clear()
    for (const socket of this.#sockets) socket.destroy()
    const endpoint = await this.#endpoint?.catch(() => undefined)
    if (endpoint === undefined) return
    await new Promise<void>(resolve => { endpoint.server.close(() => { resolve() }) })
    await rm(endpoint.dir, { recursive: true, force: true })
  }
}
