/**
 * F044 T056（`AC-002`, `IR-003`）—— 冒烟用的 dsh-remote 两端：本机起自建中继服务端（ds-harness-remote `apps/server`），
 * 用自维护分叉里的类拼一个**无浏览器**的 Node 客户端（账号登录 → 设备注册 → 钉住 Host 公钥 → 只走中继的 WebSocket →
 * Noise_IK），在隧道上发 `harness.remote.call` 与 `harness.remote.stream.open`，与手机 `dsh_remote` 的 `tunnel_carrier.dart`
 * 同一套报文。
 *
 * 分叉检出取 `ORKEST_DSH_REMOTE_DIR`（缺省 `~/projects/ds-harness-remote`），须已构建且带 ORKEST PATCH 1（白名单放行
 * `orkest*`，F044 T051）；缺任一项时冒烟跳过并写明原因（同缺 CLI 的冒烟）。不复制任何凭据：账号是本用例现生成的。
 */
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const REMOTE_DIR = process.env.ORKEST_DSH_REMOTE_DIR ?? join(homedir(), 'projects', 'ds-harness-remote')
export const PLUGIN_DIR = join(REMOTE_DIR, 'packages', 'plugin')

const BUILT = [
  'apps/server/dist/main.js',
  'packages/plugin/dist/index.js',
  'packages/webrtc/dist/index.js',
  'packages/client-core/dist/index.js',
] as const

/** 跳过原因；`undefined` 表示分叉检出可用。 */
export function remoteForkMissing(): string | undefined {
  for (const file of BUILT) {
    if (!existsSync(join(REMOTE_DIR, file))) return `ds-harness-remote 分叉未构建（缺 ${file}；ORKEST_DSH_REMOTE_DIR=${REMOTE_DIR}，先在该检出 pnpm -r build）`
  }
  const bridge = join(PLUGIN_DIR, 'src', 'harness-remote-bridge.ts')
  if (!existsSync(bridge) || !readFileSync(bridge, 'utf8').includes('ORKEST PATCH 1')) {
    return `ds-harness-remote 检出不带 ORKEST PATCH 1（白名单放行 orkest*，F044 T051）：${REMOTE_DIR}`
  }
  if (statSync(bridge).mtimeMs > statSync(join(PLUGIN_DIR, 'dist', 'index.js')).mtimeMs) {
    return `ds-harness-remote 插件源码比 dist 新，先重新构建：${PLUGIN_DIR}`
  }
  return undefined
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => { if (typeof address === 'object' && address !== null) resolve(address.port); else reject(new Error('no port')) })
    })
  })
}

export interface RelayServer {
  readonly url: string
  readonly email: string
  readonly password: string
  readonly output: () => string
  stop(): Promise<void>
}

/** 起自建中继服务端（http 回环、临时数据文件、现生成的单账号）。 */
export async function startRelayServer(): Promise<RelayServer> {
  const port = await freePort()
  const data = await mkdtemp(join(tmpdir(), 'orkest-relay-'))
  const email = 'smoke@relay.local'
  const password = randomBytes(18).toString('base64url')
  const url = `http://127.0.0.1:${String(port)}`
  let output = ''
  const child: ChildProcess = spawn(process.execPath, [join(REMOTE_DIR, 'apps', 'server', 'dist', 'main.js')], {
    cwd: data,
    env: {
      PATH: process.env.PATH ?? '',
      DSH_SERVER_HOST: '127.0.0.1',
      DSH_SERVER_PORT: String(port),
      DSH_SERVER_PUBLIC_URL: url,
      DSH_SERVER_DATA_FILE: join(data, 'state.json'),
      DSH_SERVER_ACCOUNT: email,
      DSH_SERVER_PASSWORD: password,
      DSH_SERVER_LOG_LEVEL: 'warn',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', (c: Buffer) => { output += c.toString('utf8') })
  child.stderr?.on('data', (c: Buffer) => { output += c.toString('utf8') })
  const deadline = Date.now() + 20_000
  while (!output.includes('Remote Server listening')) {
    if (child.exitCode !== null) throw new Error(`中继服务端退出（${String(child.exitCode)}）：${output.slice(-2000)}`)
    if (Date.now() > deadline) { child.kill('SIGKILL'); throw new Error(`中继服务端 20 秒内没起来：${output.slice(-2000)}`) }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return {
    url, email, password,
    output: () => output,
    stop: async () => {
      if (child.exitCode !== null) return
      const exited = new Promise(resolve => child.once('exit', resolve))
      child.kill('SIGTERM')
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))])
      if (child.exitCode === null) child.kill('SIGKILL')
    },
  }
}

/** 分叉导出的最小接口（只写本冒烟用到的）。 */
interface Identity { readonly deviceId: string; readonly publicKey: string; readonly privateKey: string }
interface Peer { readonly deviceId: string; readonly publicKey: string }
interface ServerDevice { readonly deviceId: string; readonly name: string }
interface PeerDescriptor { readonly deviceId: string; readonly name: string; readonly platform: string; readonly membershipId: string; readonly identityKey: string }
interface ServerApi {
  authorizeWithAccount(identity: Identity, email: string, password: string): Promise<unknown>
  listDevices(signal?: AbortSignal): Promise<ServerDevice[]>
  deviceFor(deviceId: string, signal?: AbortSignal): Promise<PeerDescriptor>
  presenceFor(deviceId: string, signal?: AbortSignal): Promise<{ online: boolean }>
  authenticate(identity: Identity): Promise<{ accessToken: string }>
}
interface IdentityStoreLike {
  loadOrCreate(name: string): Promise<Identity>
  trustPeer(input: { deviceId: string; name: string; platform: string; membershipId: string; publicKey: string }): Promise<Peer>
}
interface ClientCore {
  connect(): Promise<void>
  rpc<T = unknown>(method: string, params: unknown, signal?: AbortSignal, options?: { timeoutMs?: number }): Promise<T>
  onEvent(handler: (event: { event: string; data?: unknown }) => void): () => void
  getStats(): { mode?: string }
  close(): Promise<void>
}
interface PluginModule {
  readonly ClientServerApi: new (url: string, store: unknown, fetchImpl?: typeof fetch, httpAllowlist?: readonly string[]) => ServerApi
  readonly ServerCredentialStore: new (directory: string) => unknown
  readonly IdentityStore: new (options: { directory: string; role?: string }) => IdentityStoreLike
  readonly ClientSecureTransport: new (inner: unknown, identity: Identity, host: Peer) => unknown
  readonly HARNESS_REMOTE_ALLOWLIST: ReadonlySet<string> | readonly string[]
}
interface WebrtcModule { readonly AdaptiveTransport: new (url: string, options: Record<string, unknown>) => unknown }
interface ClientCoreModule { readonly RemoteClientCore: new (transport: unknown, timeoutMs?: number) => ClientCore }

const load = async <T>(relative: string): Promise<T> => await import(pathToFileURL(join(REMOTE_DIR, relative)).href) as T

/** 隧道上的一条下行流：逐项收值，`closed` 在 Host 宣告结束（completed / cancelled / failed）时兑现。 */
export interface TunnelStream {
  readonly streamId: string
  readonly items: unknown[]
  /** Host 侧宣告的结束原因与失败体。 */
  readonly closed: Promise<{ reason: string; failure?: { code?: string; message?: string } }>
  next(predicate: (value: unknown) => boolean, timeoutMs?: number): Promise<unknown>
  /** 客户端取消（`harness.remote.stream.close`）。 */
  cancel(): Promise<void>
}

export interface RemoteClient {
  readonly hostDeviceId: string
  readonly mode: () => string | undefined
  /** 一元调用：返回 Host 侧 dsh 的 Connection 结果信封（`{ok, value}` / `{ok:false, error}`）；隧道层拒绝时抛 `RemoteRpcError`。 */
  call(endpoint: string, args: Record<string, unknown>, timeoutMs?: number): Promise<{ ok: boolean; value?: unknown; error?: { code: string; message: string } }>
  open(endpoint: string, args: Record<string, unknown>): Promise<TunnelStream>
  close(): Promise<void>
}

/** 经中继连上账号下唯一在线的 Host（`forceRelay`，不试 WebRTC）。 */
export async function connectRemoteClient(server: RelayServer, hostName: string): Promise<RemoteClient> {
  const plugin = await load<PluginModule>('packages/plugin/dist/index.js')
  const webrtc = await load<WebrtcModule>('packages/webrtc/dist/index.js')
  const core = await load<ClientCoreModule>('packages/client-core/dist/index.js')
  const dir = await mkdtemp(join(tmpdir(), 'orkest-remote-client-'))
  const identities = new plugin.IdentityStore({ directory: dir, role: 'client' })
  const identity = await identities.loadOrCreate('orkest-smoke-client')
  const api = new plugin.ClientServerApi(server.url, new plugin.ServerCredentialStore(dir), fetch, [server.url])
  await api.authorizeWithAccount(identity, server.email, server.password)
  let host: ServerDevice | undefined
  let seen: unknown[] = []
  for (let i = 0; i < 60 && host === undefined; i++) {
    const devices = await api.listDevices()
    seen = devices.map(d => d.name)
    const candidate = devices.find(d => d.name === hostName)
    if (candidate !== undefined && (await api.presenceFor(candidate.deviceId)).online) host = candidate
    else await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (host === undefined) throw new Error(`中继上 30 秒内没有在线的 Host「${hostName}」（账号下设备：${JSON.stringify(seen)}；服务端输出：${server.output().slice(-1500)}）`)
  const descriptor = await api.deviceFor(host.deviceId)
  const peer = await identities.trustPeer({
    deviceId: descriptor.deviceId, name: descriptor.name, platform: descriptor.platform,
    membershipId: descriptor.membershipId, publicKey: descriptor.identityKey,
  })
  const { accessToken } = await api.authenticate(identity)
  const wsUrl = new URL(server.url)
  wsUrl.protocol = 'ws:'
  wsUrl.pathname = '/ws/v1/connect'
  const transport = new webrtc.AdaptiveTransport(wsUrl.toString(), {
    role: 'client',
    deviceId: identity.deviceId,
    accessToken,
    refreshAccessToken: async () => (await api.authenticate(identity)).accessToken,
    targetDeviceId: host.deviceId,
    forceRelay: true,
    preferredTransports: ['relay'],
  })
  const client = new core.RemoteClientCore(new plugin.ClientSecureTransport(transport, identity, peer), 60_000)
  await client.connect()

  type Closed = { reason: string; failure?: { code?: string; message?: string } }
  const streams = new Map<string, { items: unknown[]; waiters: Set<() => void>; settle: (c: Closed) => void }>()
  client.onEvent(event => {
    const data = event.data as { streamId?: string; hasValue?: boolean; value?: unknown; transfer?: unknown; reason?: string; failure?: Closed['failure'] } | undefined
    const s = data?.streamId === undefined ? undefined : streams.get(data.streamId)
    if (s === undefined || data === undefined) return
    if (event.event === 'harness.remote.frame') {
      if (data.hasValue !== true) return
      if (data.transfer !== undefined) throw new Error('冒烟不处理分块帧：单帧应远小于 2 MiB')
      s.items.push(data.value)
      for (const wake of s.waiters) wake()
    } else if (event.event === 'harness.remote.stream.closed') {
      s.settle({ reason: data.reason ?? 'unknown', ...(data.failure === undefined ? {} : { failure: data.failure }) })
      for (const wake of s.waiters) wake()
    }
  })

  return {
    hostDeviceId: host.deviceId,
    mode: () => client.getStats().mode,
    call: async (endpoint, args, timeoutMs) => await client.rpc('harness.remote.call', { endpoint, payload: { args } }, undefined, timeoutMs === undefined ? undefined : { timeoutMs }),
    open: async (endpoint, args) => {
      const streamId = randomUUID()
      let settle!: (c: Closed) => void
      const closed = new Promise<Closed>(resolve => { settle = resolve })
      const entry = { items: [] as unknown[], waiters: new Set<() => void>(), settle }
      streams.set(streamId, entry)
      let done = false
      void closed.then(() => { done = true })
      await client.rpc('harness.remote.stream.open', { streamId, endpoint, payload: { args } })
      return {
        streamId,
        items: entry.items,
        closed,
        next: async (predicate, timeoutMs = 30_000) => {
          const deadline = Date.now() + timeoutMs
          for (;;) {
            const hit = entry.items.find(predicate)
            if (hit !== undefined) return hit
            if (done) throw new Error(`流 ${endpoint} 已结束，没等到期望的值`)
            const left = deadline - Date.now()
            if (left <= 0) throw new Error(`流 ${endpoint} ${String(timeoutMs)}ms 内没等到期望的值（已收 ${String(entry.items.length)} 项）`)
            await new Promise<void>(resolve => {
              const wake = (): void => { clearTimeout(timer); entry.waiters.delete(wake); resolve() }
              const timer = setTimeout(wake, left)
              entry.waiters.add(wake)
            })
          }
        },
        cancel: async () => { await client.rpc('harness.remote.stream.close', { streamId }) },
      }
    },
    close: async () => { await client.close() },
  }
}
