/**
 * F052 T021（FR-005 / AC-004）—— 真实宿主里经 dsh 的会话命令对 Orkest 成员会话切模型 / 发带图消息，得到写明原因的拒绝。
 *
 * dsh 0.2.2 起 `Agent.model` 必填：session-controller 的 `selectModel` 调 `agent.model.select()`，带图 `prompt` 先调
 * `agent.model.current()`。成员 agent 缺这个面时两条命令都是 `undefined.select/current` 的 TypeError，被包成
 * `session/model-unavailable` / `session/agent-busy`、看不出原因。这里经 Web 网关直调真实的 `session/selectModel` 与
 * `session/prompt`（不经界面），断言错误码与原因文案，且宿主日志里没有 TypeError、成员没有收到这一轮。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import type { Page } from 'playwright'

import { lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'
import { ownedSessionIds } from './support/native.ts'

const env = useEnv()

/** 1×1 透明 PNG。 */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

type Result = { readonly ok: true; readonly value?: unknown } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/** 直调 dsh 的 Remote unary 端点，返回原始结果信封（错误不抛，留给断言）。 */
async function rawRemote(page: Page, endpoint: string, args: Record<string, unknown>): Promise<Result> {
  const rpcId = randomUUID()
  const res = await page.request.post(new URL(`/api/${endpoint}`, page.url()).href, { data: { type: 'client-request', rpcId, method: endpoint, payload: { args } } })
  assert.ok(res.ok(), `${endpoint}: HTTP ${res.status()}`)
  const body = await res.json() as { result?: Result }
  assert.ok(body.result !== undefined, `${endpoint}: 没有 result`)
  return body.result
}

test('F052 AC-004：对成员会话切模型 → session/model-unavailable 写明「模型由组合决定」；发带图消息 → session/attachment-invalid；日志无 TypeError', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, 'F052 成员 model 面')
  await send(page, '先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const sessions = ownedSessionIds(env.current.dsh.root)
  assert.equal(sessions.length, 1, `前提：恰好一个成员会话：${sessions.join(', ')}`)
  const sessionId = sessions[0]!
  const turnsBefore = env.current.dsh.fakeEvents().length

  // 切模型：先取一个宿主里可路由的模型（requireModel / resolveCallConfig 在 select 之前，换不可用的模型拿到的是别的原因）。
  const catalog = await rawRemote(page, 'session/modelCatalog', {})
  assert.ok(catalog.ok, `前提：读到模型目录：${JSON.stringify(catalog)}`)
  const groups = (catalog.value as { groups?: { id: string; models: { id: string }[] }[] }).groups ?? []
  const group = groups.find(g => g.models.length > 0)
  assert.ok(group !== undefined, `前提：宿主里至少有一个可路由的模型：${JSON.stringify(catalog.value)}`)
  const selected = await rawRemote(page, 'session/selectModel', { request: { sessionId, provider: group.id, model: group.models[0]!.id } })
  assert.equal(selected.ok, false, '切模型必须被拒绝')
  if (!selected.ok) {
    assert.equal(selected.error.code, 'session/model-unavailable')
    assert.match(selected.error.message, /Orkest 成员的模型由组合决定/u, `原因写明：${selected.error.message}`)
  }

  // 带图 prompt：session-controller 先读 model.current()，再交给成员 agent 的 followup。
  const prompted = await rawRemote(page, 'session/prompt', {
    request: { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: '看这张图' }, { type: 'image', mediaType: 'image/png', data: PNG_1X1 }] },
  })
  assert.equal(prompted.ok, false, '带图消息必须被拒绝')
  if (!prompted.ok) {
    assert.equal(prompted.error.code, 'session/attachment-invalid', `不是 agent-busy：${JSON.stringify(prompted.error)}`)
    assert.match(prompted.error.message, /Orkest 成员不接收图片/u)
  }

  const log = env.current.dsh.log()
  assert.doesNotMatch(log, /TypeError/u, '宿主日志无 TypeError')
  assert.doesNotMatch(log, /事件泵异常结束/u)
  assert.equal(env.current.dsh.fakeEvents().length, turnsBefore, '成员没有收到这一轮（拒绝不投递）')
  await page.close()
})
