/**
 * 产品层首响打点（T027，spec NFR-001，design §6）：点击发送 → 该派工的 `pending_start` 行出现在时间线。
 * 与执行器层首响（W2 → 首个可见事件，记在 ExecutionRef）分别命名、不混用。
 *
 * 推送与回包谁先到不确定：Room 推送可能先于 `send` 的回包把行画出来，这时登记还没发生。两种顺序都要记到样本——
 * 行先出现就先记下出现时刻，登记时补算（ci:local 真实 claude 冒烟实测丢过样本）。每个派工只记一次。
 *
 * 数值写进 `globalThis.__orkestMetrics.productFirstPaintMs` 并打一行控制台日志，供 E2E 与人工读取。
 * @module @qiaozhi/orkest-core-ui/client/metrics
 */
type Mark = { readonly kind: 'expected' | 'seen' | 'done'; readonly at: number }

const marks = new Map<string, Mark>()
/** 未配对的记录保留多久（毫秒）：打开 Room 时历史 / 别处发起的派工行只会留下「seen」，过期即清，不常驻内存。 */
const STALE_MS = 30_000

interface MetricsSink { productFirstPaintMs: number[] }

function sink(): MetricsSink {
  const g = globalThis as { __orkestMetrics?: MetricsSink }
  g.__orkestMetrics ??= { productFirstPaintMs: [] }
  return g.__orkestMetrics
}

function prune(now: number): void {
  for (const [id, m] of marks) if (now - m.at > STALE_MS) marks.delete(id)
}

function record(dispatchId: string, clickedAt: number, seenAt: number): void {
  marks.set(dispatchId, { kind: 'done', at: seenAt })
  const ms = Math.round(seenAt - clickedAt)
  sink().productFirstPaintMs.push(ms)
  console.info(`[orkest] 产品层首响 ${ms}ms（点击发送 → pending_start 行出现）`)
}

/** 发送受理后登记：这些 Dispatch 的行一出现就记一次首响；行若已先出现（推送先到），按出现时刻补记。 */
export function expectFirstPaint(dispatchIds: readonly string[], clickedAt: number): void {
  prune(performance.now())
  for (const id of dispatchIds) {
    const m = marks.get(id)
    if (m?.kind === 'done') continue
    if (m?.kind === 'seen' && m.at >= clickedAt) record(id, clickedAt, m.at)
    else marks.set(id, { kind: 'expected', at: clickedAt })
  }
}

/** `pending_start` 行挂载时调用（layout effect：DOM 已提交、尚未绘制）。 */
export function sawDispatchRow(dispatchId: string): void {
  const now = performance.now()
  prune(now)
  const m = marks.get(dispatchId)
  if (m?.kind === 'expected') record(dispatchId, m.at, now)
  else if (m === undefined) marks.set(dispatchId, { kind: 'seen', at: now })
}
