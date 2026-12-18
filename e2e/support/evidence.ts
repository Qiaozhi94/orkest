/**
 * F016 T033 / T104：Evidence e2e 的共用助手——经 Web 网关直调 Core 与插件的 Remote 造前提（主张、派工），界面断言留给 spec。
 * 替身成员的 evidence 由提示词标记给出（`[claim-pass:<id>@<rev>]`、`[finding:<正文>]`，见 e2e/support/fake-executor）。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import type { Page } from 'playwright'

import { callRemote } from './remote.ts'

/** 替身组合 ref（`<执行器>//<模型>/`）：e2e-full 实现、e2e-limited 冷启动检视（不同组合 → 独立）。 */
export const FULL = 'e2e-full//full-model/'
export const LIMITED = 'e2e-limited//limited-model/'

export async function createClaim(page: Page, taskId: string, text: string): Promise<string> {
  const r = await callRemote<{ ok: boolean; id?: string; message?: string }>(page, 'orkestEvidence/createClaim', { input: { taskId, text, requestId: randomUUID() } })
  assert.ok(r.ok && r.id !== undefined, JSON.stringify(r))
  return r.id
}

interface DispatchWire { readonly dispatch_id: string; readonly state: string; readonly failure_code?: string; readonly failure_detail?: string }

/** 经 `orkestDispatch/send` 派一条（只 @ 一个组合）；返回新派工 id。 */
export async function sendVia(page: Page, roomId: string, input: { body: string; comboRef: string; mode: string; subjectDispatchId?: string; comboInstanceId?: string }): Promise<string> {
  const r = await callRemote<{ ok: boolean; dispatches?: readonly DispatchWire[]; code?: string; message?: string }>(page, 'orkestDispatch/send', {
    input: {
      roomId,
      clientMessageId: randomUUID(),
      body: input.body,
      mentions: [{ comboRef: input.comboRef }],
      mode: input.mode,
      ...(input.subjectDispatchId === undefined ? {} : { subjectDispatchId: input.subjectDispatchId }),
      ...(input.comboInstanceId === undefined ? {} : { comboInstanceId: input.comboInstanceId }),
    },
  })
  assert.ok(r.ok && r.dispatches?.[0] !== undefined, JSON.stringify(r))
  return r.dispatches[0].dispatch_id
}

/** 有界轮询派工到终态（settled / failed / cancelled）。 */
export async function waitTerminal(page: Page, roomId: string, dispatchId: string, ms = 30_000): Promise<DispatchWire> {
  const deadline = Date.now() + ms
  for (;;) {
    const view = await callRemote<{ dispatches: readonly DispatchWire[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
    const d = view.dispatches.find(x => x.dispatch_id === dispatchId)
    if (d !== undefined && ['settled', 'failed', 'cancelled'].includes(d.state)) {
      // BUG-20261122005：调用方多半只断言 state，失败码不进断言信息——在这里打一行，偶发失败事后才查得到原因。
      if (d.state !== 'settled') console.log(`[e2e-diag] 派工 ${dispatchId} 终态 ${d.state}：${d.failure_code ?? '-'} ${d.failure_detail ?? ''}`)
      return d
    }
    assert.ok(Date.now() < deadline, `派工 ${dispatchId} 未在 ${String(ms)}ms 内到终态：${JSON.stringify(d)}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

export async function openTask(page: Page, taskId: string): Promise<void> {
  await page.locator(`[data-task-row="${taskId}"]`).click()
  await page.waitForSelector('[data-task-title]')
}
