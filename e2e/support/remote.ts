/**
 * e2e 的 Remote 直调通道（F033 T055）：从测试进程经 dsh Web 网关调 Core 的 Typert Remote unary 端点，不经界面。
 *
 * 传输（dsh 0.1.6-alpha.2，上游 `@deepseek-ai/dsh-client-connection` 与 `@deepseek-ai/dsh-api-gateway`）：
 * - unary = `POST /api/<namespace>/<method>`，body 是 Connection 的 `ClientRequest` 信封
 *   `{ type: 'client-request', rpcId, method: '<namespace>/<method>', payload: { args: { <wire 名>: 值 } } }`，
 *   回 `{ type: 'server-response', rpcId, result: { ok, value | error } }`（与浏览器侧 `createWebConnectionRpc` 同一份信封）；
 * - 鉴权 = 签名 cookie：`GET /?token=<启动 token>` 回 303 + `Set-Cookie`，之后 `/api` 只认这个 cookie（不认 query token）；
 *   另有 Host 栅栏（只放行 loopback / trustedHosts）与 Origin 栅栏（带 Origin 时必须同源）。
 *
 * 用 Playwright 的 `page.request` 发请求：它与浏览器上下文**共用 cookie**，页面打开过 Web 地址就已带好鉴权，
 * 测试代码碰不到 token。只调 unary；stream 端点走 `/api/remote.mux` WebSocket，这里不做。
 */
import { randomUUID } from 'node:crypto'

import type { Page } from 'playwright'

/** Connection 的 unary 结果信封（`ConnectionRpcResult`）。 */
type RpcResult = { readonly ok: true; readonly value?: unknown } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/**
 * 调一个 Typert Remote unary 端点。
 * @param page - 已打开 dsh Web 地址的页面（借它的 cookie 与 origin）。
 * @param endpoint - `<namespace>/<method>`，如 `orkestTasks/createTask`。
 * @param args - 按 wire 名给的实参（Orkest 的 Remote 方法都只有一个 `input` 形参，见 core-service `lib/typert.host.js`）。
 * @returns 业务返回值（`result.value`）；网关失败（`ok: false`）抛错。
 */
export async function callRemote<T>(page: Page, endpoint: string, args: Record<string, unknown>, options?: { readonly timeoutMs?: number }): Promise<T> {
  const rpcId = randomUUID()
  const res = await page.request.post(new URL(`/api/${endpoint}`, page.url()).href, {
    // dsh 可能在两次浏览器操作之间关闭空闲连接。直调总用新连接，写请求无需在连接重置后重放。
    headers: { Connection: 'close' },
    data: { type: 'client-request', rpcId, method: endpoint, payload: { args } },
    // F041：真实 provider 的协调调用（深度 max）会超过 Playwright 请求的缺省 30 秒。
    ...(options?.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
  })
  if (!res.ok()) throw new Error(`${endpoint}: HTTP ${res.status()}（401 = 页面还没经带 token 的地址换到 cookie）`)
  const body = await res.json() as { type?: unknown; rpcId?: unknown; result?: RpcResult }
  if (body.type !== 'server-response' || body.rpcId !== rpcId || body.result === undefined) throw new Error(`${endpoint}: 回包不是对应的 server-response`)
  if (!body.result.ok) throw new Error(`${endpoint}: ${body.result.error.code} ${body.result.error.message}`)
  return body.result.value as T
}

/** `orkestTasks/createTask` 的返回（只取 e2e 要用的字段）。 */
export interface CreatedTask {
  readonly task: { readonly task_id: string; readonly goal: string }
  readonly room: { readonly room_id: string }
}

/**
 * 只建空任务（不派工）：直调 `orkestTasks.createTask`，幂等键每次新生成。
 * @param page - 已打开 dsh Web 地址的页面。
 * @param goal - 任务目标。
 */
/** @param projectId - F043：无项目任务在草稿目录里干活；要在某个固定目录（如 `<root>/workspace`）干活就挂到 {@link workspaceProjectId} 的项目上。 */
export function createTaskDirect(page: Page, goal: string, projectId?: string): Promise<CreatedTask> {
  return callRemote<CreatedTask>(page, 'orkestTasks/createTask', { input: { goal, idempotencyKey: randomUUID(), ...(projectId === undefined ? {} : { projectId }) } })
}

/**
 * F043：主目录为 {@link dir} 的项目（按目录幂等：同一目录反复调用拿到同一个项目）。用例要求成员在夹具目录里干活时用它——
 * F043 起无项目任务的工作目录是它自己的草稿目录，不再是全局目录。
 */
export async function workspaceProjectId(page: Page, dir: string): Promise<string> {
  const out = await callRemote<{ project_id: string } | { ok: false; code: string; message: string }>(page, 'orkestProjects/createProject', { input: { title: 'e2e 工作区', path: dir, idempotencyKey: `e2e-workspace:${dir}` } })
  if ('ok' in out && out.ok === false) throw new Error(`createProject(${dir})：${out.code} ${out.message}`)
  return (out as { project_id: string }).project_id
}

// ---------------------------------------------------------------- F038 归档 / 会话相关的直调助手

interface Rejected { readonly ok: false; readonly code: string; readonly message: string }
const rejected = (v: unknown): v is Rejected => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false

/** 抛出业务拒绝（直调的返回值里 `ok: false`）。 */
function must<T>(what: string, v: T | Rejected): T {
  if (rejected(v)) throw new Error(`${what}：${v.code} ${v.message}`)
  return v
}

/** 第一个可用的执行组合引用（替身执行器）。 */
export async function firstComboRef(page: Page): Promise<string> {
  const options = await callRemote<{ options: readonly { comboRef: string; availability?: string }[] }>(page, 'orkestProjection/startOptions', { _input: {} })
  const hit = options.options.find(o => (o.availability ?? 'available') !== 'unavailable')
  if (hit === undefined) throw new Error('没有可用的执行组合')
  return hit.comboRef
}

/** 建一个独立会话（首条消息派给替身执行器）；返回 Room id。 */
export async function startSoloRoom(page: Page, body: string, approvalTier?: 'strict' | 'standard' | 'auto'): Promise<string> {
  const comboRef = await firstComboRef(page)
  const key = randomUUID()
  const out = must('startRoom', await callRemote<{ room: { room_id: string } } | Rejected>(page, 'orkestRooms/startRoom', {
    input: { body, mentions: [{ comboRef }], mode: 'discuss', clientMessageId: key, idempotencyKey: key, ...(approvalTier === undefined ? {} : { approvalTier }) },
  }))
  return out.room.room_id
}

/** 结束一个会话（先预览取指纹）。 */
export async function endRoomDirect(page: Page, roomId: string): Promise<void> {
  const preview = must('previewWindDown', await callRemote<{ fingerprint: string } | Rejected>(page, 'orkestRooms/previewWindDown', { input: { scope: { roomId }, action: 'end_room' } }))
  must('endRoom', await callRemote<unknown>(page, 'orkestRooms/endRoom', { input: { roomId, fingerprint: preview.fingerprint, idempotencyKey: randomUUID() } }))
}

export async function archiveRoomDirect(page: Page, roomId: string): Promise<void> {
  must('archiveRoom', await callRemote<unknown>(page, 'orkestRooms/archiveRoom', { input: { roomId } }))
}

/** 归档一个任务（先预览取指纹）。 */
export async function archiveTaskDirect(page: Page, taskId: string): Promise<void> {
  const preview = must('previewWindDown', await callRemote<{ fingerprint: string } | Rejected>(page, 'orkestRooms/previewWindDown', { input: { scope: { taskId }, action: 'archive' } }))
  must('archiveTask', await callRemote<unknown>(page, 'orkestTasks/archiveTask', { input: { taskId, fingerprint: preview.fingerprint, idempotencyKey: randomUUID() } }))
}

/** 在任务下建第二个会话（`startRoom` 带 taskId）；返回 Room id。 */
export async function startTaskRoom(page: Page, taskId: string, body: string): Promise<string> {
  const comboRef = await firstComboRef(page)
  const key = randomUUID()
  const out = must('startRoom', await callRemote<{ room: { room_id: string } } | Rejected>(page, 'orkestRooms/startRoom', {
    input: { taskId, body, mentions: [{ comboRef }], mode: 'discuss', clientMessageId: key, idempotencyKey: key },
  }))
  return out.room.room_id
}
