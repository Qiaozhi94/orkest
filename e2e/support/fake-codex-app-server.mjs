import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const version = '0.174.0'
if (args.includes('--version')) {
  process.stdout.write('codex-cli ' + version + '\n')
  process.exit(0)
}
if (args.includes('--print-startup-config')) {
  process.stdout.write(JSON.stringify({ appServerVersion: version, configRequirements: { requirements: {} } }) + '\n')
  process.exit(0)
}
const root = process.env.ORKEST_F054_FAKE
const home = process.env.CODEX_HOME
if (!root || !home || !args.includes('app-server')) process.exit(2)
const marker = join(home, 'approved-for-test')
const journal = join(root, 'requests.jsonl')
const barrier = join(root, 'hold-turns')
const threadsOf = id => join(home, id + '.fixture-thread.json')
const log = (method, details = {}) => appendFileSync(journal, JSON.stringify({ home, method, ...details }) + '\n')
const send = payload => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n')
const notify = (method, params) => send({ method, params })
const input = createInterface({ input: process.stdin })
const timers = new Set()
let loginTimer
input.on('close', () => {
  for (const timer of timers) clearInterval(timer)
  process.exit(0)
})

function request(method, params) {
  switch (method) {
    case 'initialize':
      return { codexHome: home }
    case 'account/read':
      return { account: existsSync(marker) ? { type: 'chatgpt', planType: 'plus', email: 'fixture@example.invalid' } : null, requiresOpenaiAuth: true }
    case 'account/login/start': {
      if (params.type !== 'chatgptDeviceCode') throw new Error('Expected managed device login')
      const loginId = randomUUID()
      loginTimer = setInterval(() => {
        const rejected = existsSync(join(home, 'rejected-for-test'))
        if (!rejected && !existsSync(marker)) return
        clearInterval(loginTimer)
        notify('account/login/completed', { loginId, success: !rejected, error: rejected ? 'denied' : null })
      }, 25)
      timers.add(loginTimer)
      return { type: 'chatgptDeviceCode', loginId, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'F054-TEST' }
    }
    case 'account/login/cancel':
      clearInterval(loginTimer)
      return { status: 'canceled' }
    case 'account/rateLimits/read':
      return { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300 } } }
    case 'model/list':
      return { data: [{ id: 'f054-model', model: 'f054-model', displayName: 'F054 model', isDefault: true, supportedReasoningEfforts: [] }] }
    case 'config/read':
      return { config: {} }
    case 'thread/start': {
      if (!existsSync(marker)) throw new Error('Account must be signed in before thread/start')
      const id = randomUUID()
      writeFileSync(threadsOf(id), JSON.stringify({ id, context: 'memo-' + basename(home) + '-' + id.slice(0, 6) }))
      // Match the real CLI's checked session and log paths (BUG-20261211001).
      mkdirSync(join(home, 'sessions'), { recursive: true })
      mkdirSync(join(home, 'log'), { recursive: true })
      writeFileSync(join(home, 'sessions', id + '.jsonl'), '')
      writeFileSync(join(home, 'log', '.sqlite-maintenance.lock'), '')
      log('thread-created', { threadId: id })
      return { thread: { id }, approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } }
    }
    case 'thread/resume': {
      if (!existsSync(marker)) throw new Error('Account must be signed in before thread/resume')
      const thread = JSON.parse(readFileSync(threadsOf(params.threadId), 'utf8'))
      log('thread-resumed', { threadId: thread.id, context: thread.context })
      return { thread: { id: thread.id }, approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } }
    }
    case 'turn/start': {
      if (!existsSync(marker)) throw new Error('Account must be signed in before turn/start')
      const thread = JSON.parse(readFileSync(threadsOf(params.threadId), 'utf8'))
      const id = randomUUID()
      const turn = { id, items: [], status: 'inProgress' }
      log('turn-started', { threadId: thread.id, context: thread.context })
      queueMicrotask(() => {
        notify('turn/started', { threadId: thread.id, turn })
        if (!existsSync(barrier)) return
        notify('item/agentMessage/delta', { threadId: thread.id, turnId: id, itemId: 'progress-1-' + id, delta: '第 1 步。正在核对。' })
        notify('item/agentMessage/delta', { threadId: thread.id, turnId: id, itemId: 'progress-2-' + id, delta: '第 2 步。继续执行。' })
      })
      const timer = setInterval(() => {
        if (existsSync(barrier)) return
        clearInterval(timer)
        timers.delete(timer)
        notify('item/agentMessage/delta', { threadId: thread.id, turnId: id, itemId: 'answer-' + id, delta: thread.context })
        log('turn-completed', { threadId: thread.id, context: thread.context })
        notify('turn/completed', { threadId: thread.id, turn: { ...turn, status: 'completed' } })
      }, 25)
      timers.add(timer)
      return { turn }
    }
    default:
      throw new Error('Unhandled fixture method ' + method)
  }
}

for await (const line of input) {
  const frame = JSON.parse(line)
  if (frame.id === undefined || typeof frame.method !== 'string') continue
  const { id, method, params = {} } = frame
  log(method, typeof params.threadId === 'string' ? { threadId: params.threadId } : {})
  try { send({ id, result: request(method, params) }) }
  catch (error) { send({ id, error: { code: -32000, message: error.message } }) }
}
