/**
 * F011 T032（`AC-009`）——真实 CLI 冒烟：真实 dsh + 真实 Claude Code 成员在跑时关闭任务（先停再关），停止生效、任务关闭。
 *
 * 经 Web 网关直调 Core 的 Remote（任务头的关闭入口是 T028，界面另测）；判定只看 Core 的事实：预览列出在跑成员且可停 → 关闭返回
 * closed → 派工以停止结算（执行 stopped）、会话随任务结束、事件记下被停止的派工。花 CLI 额度：只在 `ORKEST_SMOKE=1` 时跑
 * （ci:local 开启）；Claude 不在线 / 额度或登录阻塞（环境类失败码）时明确跳过并写明原因，不计为通过；其它失败判红（F011-CODE-011）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { claudeProjectDirFor } from '@qiaozhi/orkest-executor-claude-code'

import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { callRemote, workspaceProjectId } from '../../e2e/support/remote.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { comboOf } from './support/f018-smoke.ts'
import { earlyEndOf } from './support/f011-smoke.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing())

let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined

before(async () => {
  if (SKIP !== undefined) return
  dsh = await startDsh({ executors: 'real' })
  browser = await chromium.launch()
  page = await browser.newPage()
  await page.goto(dsh.url) // 换到鉴权 cookie，之后 Remote 直调都借它
}, { timeout: 300_000 })

after(async () => {
  await browser?.close()
  const workspace = dsh === undefined ? undefined : join(dsh.root, 'workspace')
  await dsh?.stop()
  if (workspace !== undefined) rmSync(claudeProjectDirFor(workspace), { recursive: true, force: true }) // 只删由本次临时工作区推算出的目录
})

type Rejection = { readonly ok: false; readonly code: string; readonly message: string }
const isRejection = (v: unknown): v is Rejection => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
function unwrap<T>(v: T | Rejection, what: string): T {
  if (isRejection(v)) throw new Error(`${what} 被拒：${v.code} ${v.message}`)
  return v
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

interface RoomViewLite {
  readonly room: { readonly state: string; readonly end_reason?: string } | null
  readonly dispatches: readonly { readonly dispatch_id: string; readonly state: string; readonly failure_code?: string }[]
  readonly executions: readonly { readonly dispatch_id: string; readonly observed_state: string }[]
  readonly lifecycleEvents?: readonly { readonly kind: string; readonly detail: { readonly stopped?: readonly string[] } }[]
}
const view = async (roomId: string): Promise<RoomViewLite> => unwrap(await callRemote<RoomViewLite | Rejection>(page as Page, 'orkestProjection/roomView', { input: { roomId } }), 'roomView')

test('真实 Claude 成员在跑时关闭任务：预览可停 → 停止生效 → 任务关闭、会话随任务结束、事件记被停止的派工', { skip: SKIP, timeout: 600_000 }, async t => {
  const pg = page as Page
  const comboRef = await comboOf(pg, 'claude-code', ['sonnet', 'haiku'])
  if (comboRef === undefined) { t.skip('claude-code 没有可用组合（未安装 / 未登录 / 探测离线）：跳过，不计为通过'); return }
  const created = unwrap(await callRemote<{ task: { task_id: string }; room: { room_id: string } } | Rejection>(pg, 'orkestTasks/createTask', {
    // F043：在夹具目录里干活（与 after 的 Claude 会话目录清理同一路径）要挂项目
    input: { goal: 'F011 冒烟：先停再关', idempotencyKey: randomUUID(), projectId: await workspaceProjectId(pg, join((dsh as Dsh).root, 'workspace')) },
  }), 'createTask')
  const { task_id: taskId } = created.task
  const { room_id: roomId } = created.room
  // 一条足够长的讨论：让成员在跑的窗口里关闭任务（不写文件、不跑命令，不触发审批）。
  const sent = unwrap(await callRemote<{ dispatches: readonly { dispatch_id: string }[] } | Rejection>(pg, 'orkestDispatch/send', {
    input: {
      roomId, clientMessageId: randomUUID(), mentions: [{ comboRef }], mode: 'discuss', modeSource: 'user',
      body: '@claude 不要调用任何工具。请从 1 开始逐行数到 400，每行只写一个数字，不要省略、不要总结。',
    },
  }), 'send')
  const dispatchId = sent.dispatches[0]?.dispatch_id
  assert.ok(dispatchId !== undefined, 'send 没有产生派工')

  // 等它真的在跑（执行 running）。
  let running = false
  for (const deadline = Date.now() + 180_000; Date.now() < deadline && !running;) {
    const v = await view(roomId)
    const d = v.dispatches.find(x => x.dispatch_id === dispatchId)
    const early = d === undefined ? undefined : earlyEndOf(d)
    if (early?.kind === 'skip') { t.skip(early.reason); return }
    assert.ok(early === undefined, early?.reason)
    running = v.executions.some(e => e.dispatch_id === dispatchId && e.observed_state === 'running')
    if (!running) await sleep(1_000)
  }
  assert.ok(running, '成员在 3 分钟内没有进入 running')

  const preview = unwrap(await callRemote<{ fingerprint: string; inFlight: readonly { dispatchId: string; stoppable: boolean; reason?: string }[] } | Rejection>(pg, 'orkestRooms/previewWindDown', {
    input: { scope: { taskId }, action: 'close' },
  }), 'previewWindDown')
  const item = preview.inFlight.find(i => i.dispatchId === dispatchId)
  assert.ok(item !== undefined, '预览列出在跑的成员')
  assert.equal(item.stoppable, true, `Claude 成员应可停止：${item.reason ?? ''}`)

  const closed = unwrap(await callRemote<{ lifecycle: string } | Rejection>(pg, 'orkestTasks/closeTask', {
    input: { taskId, fingerprint: preview.fingerprint, idempotencyKey: randomUUID() },
  }), 'closeTask')
  assert.equal(closed.lifecycle, 'closed')

  const after = await view(roomId)
  const d = after.dispatches.find(x => x.dispatch_id === dispatchId)
  const e = after.executions.find(x => x.dispatch_id === dispatchId)
  t.diagnostic(`派工 ${dispatchId} state=${String(d?.state)} execution=${String(e?.observed_state)}`)
  assert.equal(d?.state, 'settled', '关闭之前派工已结算（全部到终态才写关闭）')
  assert.ok(e?.observed_state === 'stopped' || e?.observed_state === 'completed', `执行以停止结算（或恰好先自然结束）：${String(e?.observed_state)}`)
  assert.deepEqual([after.room?.state, after.room?.end_reason], ['ended', 'task_lifecycle'])
  const ev = after.lifecycleEvents?.find(x => x.kind === 'task_closed')
  assert.deepEqual(ev?.detail.stopped, [dispatchId], '事件记下被停止的派工')
  const refused = await callRemote<unknown>(pg, 'orkestDispatch/send', { input: { roomId, clientMessageId: randomUUID(), body: '@claude 再来', mentions: [{ comboRef }], mode: 'discuss' } })
  assert.equal(isRejection(refused) ? refused.code : 'accepted', 'task_closed', '已关闭的任务拒绝派工')
})
