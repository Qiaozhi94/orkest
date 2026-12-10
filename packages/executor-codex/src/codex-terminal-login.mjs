/** F054: a same-user terminal client for the Codex host login service. */
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

const [endpointFlag, endpoint, ticketFlag, ticket, ...rest] = process.argv.slice(2)
if (endpointFlag !== '--endpoint' || ticketFlag !== '--ticket' || !endpoint?.startsWith('/') || !/^[a-f0-9]{48}$/u.test(ticket ?? '') || rest.length !== 0) {
  process.stderr.write('请从 Orkest 获取新的登录命令。\n')
  process.exitCode = 1
} else {
  const socket = createConnection(endpoint)
  let completed = false
  socket.once('connect', () => { socket.write(JSON.stringify({ ticket }) + '\n') })
  socket.once('error', () => {
    process.stderr.write('无法连接 Orkest 宿主，请重新获取登录命令。\n')
    process.exitCode = 1
  })
  for await (const line of createInterface({ input: socket, crlfDelay: Infinity })) {
    let reply
    try { reply = JSON.parse(line) } catch { continue }
    if (reply.kind === 'challenge') {
      process.stdout.write('打开 ' + reply.verificationUrl + '\n一次性码 ' + reply.userCode + '\n')
    } else if (reply.kind === 'complete') {
      completed = true
      process.stdout.write('Codex 已登录。\n')
    } else if (reply.kind === 'failed') {
      completed = true
      process.stderr.write(reply.reason + '\n')
      process.exitCode = 1
    }
  }
  if (!completed) process.exitCode = 1
}
