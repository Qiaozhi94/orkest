/**
 * F020 AC-012 / NFR-001：本机从提醒出现到页内提示出现的 P95 ≤ 2 秒。
 *
 * 量法：页面聚焦、活跃但没在看目标 Room（判定表第 3 条 → 页内提示），连续 10 次各建一个任务、派一次替身 `[fail]`。
 * 起点是 Core 把派工记为失败的时刻（派工记录的 `settled_at`，即 `failed` 提醒出现），终点是该任务的页内提示出现在页面上
 * （页面里的 MutationObserver 记下插入时刻）。两边同一台机器的墙钟。不从发出派工算起：每个新任务都要冷启动一个成员
 * 会话（约 3.8 秒，与通知无关）。真实浏览器后台推送的时延由 F020 T002 原始 CDP 探针单独量过（约 75ms）。
 * 隔离 `DSH_HOME` / profile 见 e2e/README.md。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SKIP, useEnv } from './support/orkest.ts'
import { closePagesAfterEach, fullCombo, installNotifyEnv, sendDirect, waitNotifyReady } from './support/notify.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const env = useEnv({ notify: true })
closePagesAfterEach(env)

const SAMPLES = 10
const P95_BUDGET_MS = 2000

test('AC-012 / NFR-001：提醒出现（派工记为失败）→ 页内提示出现，本机 P95 ≤ 2 秒（10 次）', { skip: SKIP }, async () => {
  const page = await env.current.open({ beforeGoto: p => installNotifyEnv(p, {}) })
  await page.addInitScript(() => {
    const seen: Record<string, number> = {}
    ;(globalThis as { __toastSeen?: Record<string, number> }).__toastSeen = seen
    new MutationObserver(() => {
      for (const el of Array.from(document.querySelectorAll('[data-ntf-toast]'))) {
        const text = el.textContent ?? ''
        const key = /延迟采样 \d+/u.exec(text)?.[0]
        if (key !== undefined && seen[key] === undefined) seen[key] = Date.now()
      }
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  await page.reload()
  await waitNotifyReady(page)
  const combo = await fullCombo(page)
  const samples: number[] = []
  for (let i = 0; i < SAMPLES; i += 1) {
    const goal = `延迟采样 ${String(i + 1)}`
    const { room } = await createTaskDirect(page, goal)
    const sent = await sendDirect(page, room.room_id, '[fail] 这次会失败', { comboRef: combo })
    await page.locator('[data-ntf-toast]', { hasText: goal }).first().waitFor({ timeout: 15_000 })
    const view = await callRemote<{ dispatches?: readonly { dispatch_id: string; state: string; settled_at?: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
    const failedAt = view.dispatches?.find(d => d.dispatch_id === sent.dispatchId)?.settled_at
    assert.ok(failedAt !== undefined, '派工记录带失败时刻')
    const shownAt = await page.evaluate(key => (globalThis as { __toastSeen?: Record<string, number> }).__toastSeen?.[key], goal)
    assert.ok(shownAt !== undefined, '页面记下了提示插入时刻')
    samples.push(shownAt - Date.parse(failedAt))
  }
  const sorted = [...samples].sort((a, b) => a - b)
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY
  console.log(`notify latency samples(ms)=${JSON.stringify(samples)} p95=${String(p95)}`)
  assert.ok(p95 <= P95_BUDGET_MS, `P95 ${String(p95)}ms 超过 ${String(P95_BUDGET_MS)}ms：${JSON.stringify(samples)}`)
})
