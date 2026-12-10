/**
 * F044 T056（`AC-002`, `AC-013`, `IR-003`）—— 无浏览器客户端经 dsh-remote 的真实 Host 冒烟：本机起自建中继服务端
 * （ds-harness-remote `apps/server`，http 回环、现生成的单账号）+ 真实 dsh（隔离 `DSH_HOME`、随机端口）装自维护的 Host 插件
 * （T051 分叉，白名单放行 `orkest*`）与真实 Core + e2e 替身执行器（`[approval]` 先发一条审批请求，不花 CLI 额度）。
 * 客户端用分叉里的类拼成（账号登录 → 设备注册 → 钉住 Host 公钥 → 只走中继 → Noise_IK），在隧道上发
 * `harness.remote.call` / `harness.remote.stream.open`，与手机 `dsh_remote` 同一套报文；手机不持有 dsh cookie，这里也不用。
 *
 * 走 P1 序列：`watchActionInbox` 经隧道推送 → 建任务派 `[approval]` → 推送里出现待批准 → `approvalCardInfo` →
 * `answerApproval`（允许本次）→ 推送里该条消失 → 重复应答为 `repeated`。另断言：
 * - 客户端取消流后 Host 宣告该流 `cancelled` 结束（Host 侧的迭代确实退出了才会宣告，#25）；
 * - 参数字段集合与门面一致：多一个字段即 `gateway/arguments-invalid`（IR-002）；
 * - 白名单之外的方法被 Host 插件拒绝（`METHOD_NOT_ALLOWED`），形似 `orkest*` 的名字同样拒绝（IR-003）；
 * - 整个序列不调用任何会话 / agent lookup，也不调用 `orkestNotify`（AC-013 本仓侧兜底，design §7）。
 *
 * 只在 `ORKEST_SMOKE=1` 时跑（同其它冒烟；ci:local 会开启）；ds-harness-remote 分叉检出未构建时跳过并写明原因。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { connectRemoteClient, PLUGIN_DIR, remoteForkMissing, startRelayServer } from './support/f044-dsh-remote.ts'
import type { RelayServer, RemoteClient, TunnelStream } from './support/f044-dsh-remote.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : (e2eBuildMissing() ?? remoteForkMissing())
const HOST_NAME = 'orkest-smoke-host'

let relay: RelayServer | undefined
let dsh: Dsh | undefined
let client: RemoteClient | undefined
/** 客户端经隧道调用过的端点（一元与流），用来断言调用序列。 */
const called: string[] = []

before(async () => {
  if (SKIP !== undefined) return
  relay = await startRelayServer()
  dsh = await startDsh({
    remoteHost: {
      pluginDir: PLUGIN_DIR,
      // 同 lab 日用 profile（T055）：只连自建中继，关掉 ACP / Codex / Cursor 后端（远程客户端不得绕过成员隔离直接拉起 CLI）。
      config: { enabled: true, role: 'host', serverUrl: relay.url, deviceName: HOST_NAME, codex: { enabled: false }, cursor: { enabled: false }, acp: { enabled: false } },
    },
  })
  await hostLogin(dsh, relay)
  client = await connectRemoteClient(relay, HOST_NAME)
})
after(async () => {
  await client?.close().catch(() => undefined)
  await dsh?.stop()
  await relay?.stop()
})

/** Host 在本机控制接口登录中继（同 dsh web 的 Remote 设置面板；T055 在 lab 上的做法）。只走 loopback + dsh cookie。 */
async function hostLogin(host: Dsh, server: RelayServer): Promise<void> {
  const launch = new URL(host.url)
  const login = await fetch(launch, { redirect: 'manual' })
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c?.startsWith('dsh-auth-'))
  assert.ok(cookie !== undefined, '应拿到 dsh-auth cookie')
  const rpcId = randomUUID()
  const res = await fetch(new URL('/ds-harness-remote/host.account.login', launch.origin), {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'host.account.login', payload: { email: server.email, password: server.password } }),
  })
  const body = await res.text()
  assert.equal(res.status, 200, `Host 登录中继：HTTP ${String(res.status)} ${body.slice(0, 300)}`)
  const env = JSON.parse(body) as { result?: { ok?: boolean; error?: unknown } }
  assert.notEqual(env.result?.ok, false, `Host 登录中继被拒：${JSON.stringify(env.result?.error)}`)
}

type Envelope = Awaited<ReturnType<RemoteClient['call']>>

async function rpc(endpoint: string, args: Record<string, unknown>): Promise<Envelope> {
  called.push(endpoint)
  return await (client as RemoteClient).call(endpoint, args)
}

async function value<T>(endpoint: string, args: Record<string, unknown>): Promise<T> {
  const r = await rpc(endpoint, args)
  if (!r.ok) throw new Error(`${endpoint}: ${r.error?.code ?? '?'} ${r.error?.message ?? ''}`)
  const v = r.value as T & { ok?: unknown; code?: unknown }
  if (typeof v === 'object' && v !== null && v.ok === false) throw new Error(`${endpoint} 被拒：${String(v.code)}`)
  return v
}

async function open(endpoint: string, args: Record<string, unknown>): Promise<TunnelStream> {
  called.push(endpoint)
  return await (client as RemoteClient).open(endpoint, args)
}

/** 隧道层拒绝（Host 插件抛 RpcError）：返回错误码；调用成功则返回 `undefined`。 */
async function tunnelRejection(endpoint: string, args: Record<string, unknown>): Promise<string | undefined> {
  try {
    await (client as RemoteClient).call(endpoint, args)
    return undefined
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

interface InboxEntry {
  readonly code: string
  readonly sourceKey: string
  readonly roomId: string
  readonly approvals?: readonly { readonly executionId: string; readonly requestId: string; readonly dispatchId: string }[]
}

/** `watchActionInbox` 推送的一项：整份收件箱（数组）。 */
const entriesOf = (item: unknown): readonly InboxEntry[] => {
  assert.ok(Array.isArray(item), `watchActionInbox 推送应是收件箱数组，实际 ${JSON.stringify(item).slice(0, 200)}`)
  return item as readonly InboxEntry[]
}

test('无浏览器客户端经 dsh-remote 走完「推送收件箱 → 允许本次 → 该条消失」，取消后 Host 侧流结束（AC-002 / AC-013 / IR-003）', { skip: SKIP, timeout: 240_000 }, async () => {
  assert.equal((client as RemoteClient).mode(), 'Relay', '冒烟只走中继（forceRelay）')

  // ① 白名单：清单外的 dsh 方法与形似 orkest* 的名字都被 Host 插件拒绝；orkest* 的门面放行。
  // 单段服务名 / 方法名的由白名单拒绝；多段路径在报文校验就被拒（INVALID_MESSAGE），同样到不了 dsh。
  for (const endpoint of ['plugins/install', 'Orkestprojection/coreFacts', 'orkest-projection/coreFacts']) {
    assert.equal(await tunnelRejection(endpoint, {}), 'METHOD_NOT_ALLOWED', `${endpoint} 应被白名单拒绝`)
  }
  for (const endpoint of ['orkestProjection/coreFacts/x', 'orkest/../session/list', 'orkest_x/../session']) {
    const code = await tunnelRejection(endpoint, {})
    assert.ok(code === 'METHOD_NOT_ALLOWED' || code === 'INVALID_MESSAGE', `${endpoint} 应被拒，实际 ${String(code)}`)
  }
  const facts = await value<{ defaultApprovalTier: string }>('orkestProjection/coreFacts', { _input: {} })
  assert.ok(typeof facts.defaultApprovalTier === 'string')

  // ② 参数字段集合与门面一致：多一个字段即被网关拒绝（IR-002）。
  const extra = await rpc('orkestProjection/actionInbox', { _input: {}, extra: 1 })
  assert.equal(extra.ok, false, `多一个字段应被拒，实际 ${JSON.stringify(extra).slice(0, 200)}`)
  assert.equal(extra.error?.code, 'gateway/arguments-invalid')

  // ③ 收件箱经隧道推送：先到一份快照。
  const inbox = await open('orkestProjection/watchActionInbox', { _input: {} })
  entriesOf(await inbox.next(() => true))

  // ④ 制造一条待批准：建任务、派给替身执行器（[approval] 先发审批请求）。
  const options = await value<{ options: readonly { comboRef: string; availability?: string }[] }>('orkestProjection/startOptions', { _input: {} })
  const comboRef = options.options.find(o => (o.availability ?? 'available') !== 'unavailable')?.comboRef
  assert.ok(comboRef !== undefined, '应有可用组合（替身执行器）')
  const created = await value<{ task: { task_id: string }; room: { room_id: string } }>('orkestTasks/createTask', { input: { goal: 'F044 冒烟：手机端经 dsh-remote 批准', idempotencyKey: randomUUID(), approvalTier: 'strict' } })
  const roomId = created.room.room_id
  await value('orkestDispatch/send', { input: { roomId, clientMessageId: randomUUID(), body: '[approval] 清理构建目录', mentions: [{ comboRef }], mode: 'implement', modeSource: 'user' } })

  // ⑤ 推送里出现该 Room 的待批准，带 executionId / requestId / dispatchId。
  const pendingOf = (item: unknown): InboxEntry | undefined =>
    entriesOf(item).find(e => e.code === 'waiting_approval' && e.roomId === roomId && (e.approvals?.length ?? 0) > 0)
  const entry = pendingOf(await inbox.next(item => pendingOf(item) !== undefined, 60_000)) as InboxEntry
  const item = entry.approvals?.[0]
  assert.ok(item !== undefined)

  // ⑥ 审批详情 → 允许本次。
  const card = await value<Record<string, unknown>>('orkestDispatch/approvalCardInfo', { input: { executionId: item.executionId, requestId: item.requestId } })
  assert.equal(typeof card, 'object')
  const answer = await value<{ repeated?: boolean }>('orkestDispatch/answerApproval', { input: { executionId: item.executionId, requestId: item.requestId, decision: 'allow' } })
  assert.notEqual(answer.repeated, true, '首次应答不应是「已在别处应答」')

  // ⑦ 推送里该条消失（结算以 Host 为准）；一元 actionInbox 读到的也一致。
  const answered = (e: InboxEntry): boolean => e.sourceKey === entry.sourceKey && (e.approvals ?? []).some(a => a.requestId === item.requestId && a.executionId === item.executionId)
  const seenAt = inbox.items.length
  await inbox.next(v => inbox.items.indexOf(v) >= seenAt && !entriesOf(v).some(answered), 60_000)
  const unary = await value<readonly InboxEntry[]>('orkestProjection/actionInbox', { _input: {} })
  assert.ok(!unary.some(answered), '一元收件箱也不应再有该条')

  // 同一条再应答：Host 说「已在别处应答 / 已过期」，不是新的成功。
  const again = await rpc('orkestDispatch/answerApproval', { input: { executionId: item.executionId, requestId: item.requestId, decision: 'allow' } })
  if (again.ok) {
    const v = again.value as { repeated?: boolean; ok?: boolean }
    assert.ok(v.repeated === true || v.ok === false, `重复应答应为 repeated 或拒绝，实际 ${JSON.stringify(v)}`)
  }

  // ⑧ 客户端取消：Host 侧迭代退出后宣告 cancelled（方法不收取消信号时迭代挂在「等下一次变化」上，永远等不到这条，#25）。
  await inbox.cancel()
  const closed = await Promise.race([
    inbox.closed,
    new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 10_000)),
  ])
  assert.ok(closed !== undefined, '取消后 10 秒内 Host 应宣告该流结束')
  assert.equal(closed.reason, 'cancelled')

  // 调用序列不含会话 / agent lookup 与 orkestNotify；P1 的方法都经隧道走过。
  assert.deepEqual(called.filter(e => /^(session|agents?|sessions|workspace)\//.test(e) || e.startsWith('orkestNotify/')), [])
  for (const e of ['orkestProjection/watchActionInbox', 'orkestDispatch/approvalCardInfo', 'orkestDispatch/answerApproval']) assert.ok(called.includes(e), e)
})
