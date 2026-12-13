/**
 * F009 — 推荐卡 / 提醒行 / 排期行共用的动作区（spec FR-002 / FR-003 / FR-005；design §5）。
 *
 * - 协调服务未就绪（`runner` 缺席）时按钮置灰，原因写「协调服务未就绪」（操作不可用层：当前状态不允许，ADR-0010 修订 1）；
 * - 同一意图在飞时按钮显示「处理中」；会等执行器探测的动作（确认类）改写「正在检查执行器… N 秒」（F033 FR-016）；
 *   业务拒绝原样显示 message；传输失败显示原因并提供「重试」（沿用同一幂等键）；
 * - 不做乐观提交：成功后什么都不改，等 RoomView 推送。
 * @module @qiaozhi/orkest-core-ui/client/views/task/action-bar
 */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import { greyed, T } from '../styles.ts'
import { useElapsed, waitingCopy } from '../use-elapsed.ts'
import type { ActionOutcome, ActionRunner, TaskAction } from './action-model.ts'
import { actionStateOf, COORDINATOR_UNAVAILABLE, coordinatorNoticeOf, runBarAction } from './action-state.ts'

export { COORDINATOR_UNAVAILABLE }

/** 会等一次执行器探测的动作：确认类（确认前重验组合可用性，F033 FR-016）。 */
const PROBING_ACTIONS: ReadonlySet<TaskAction['kind']> = new Set(['confirm', 'confirm_modified'])

export interface BarAction {
  readonly label: string
  /** 可执行动作；`local` 表示界面内动作（例如打开修改编辑器、聚焦输入框），不经执行器。 */
  readonly action?: TaskAction
  readonly local?: () => void
  readonly primary?: boolean
}

export function ActionBar({ intent, actions, runner, compact = false }: { intent: string; actions: readonly BarAction[]; runner: ActionRunner | undefined; compact?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [probing, setProbing] = useState(false)
  const elapsed = useElapsed(busy && probing)
  const [last, setLast] = useState<{ outcome: ActionOutcome; action: TaskAction } | undefined>()
  const run = (action: TaskAction): void => {
    if (runner === undefined) return
    setProbing(PROBING_ACTIONS.has(action.kind))
    void runBarAction(runner, intent, action, { setBusy, setLast })
  }
  if (actions.length === 0) return null
  const notice = coordinatorNoticeOf(actions, runner !== undefined)
  return (
    <div data-action-bar={intent} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: compact ? 'flex-end' : undefined, gap: 6, marginTop: compact ? 0 : 6 }}>
      {actions.map(a => {
        const needsRunner = a.action !== undefined
        const st = actionStateOf(a, runner !== undefined, busy)
        return (
          <Button key={a.label} size="sm" variant={a.primary === true ? 'primary' : 'outline'} data-action={a.action?.kind ?? 'local'} disabled={st.disabled}
            aria-disabled={st.disabled ? 'true' : undefined} title={st.title} style={st.title !== undefined ? greyed : undefined}
            onClick={() => { if (a.action !== undefined) run(a.action); else a.local?.() }}>
            {busy && needsRunner ? (probing ? waitingCopy(elapsed) : '处理中…') : a.label}
          </Button>
        )
      })}
      {notice !== undefined && <span data-coordinator-unavailable="" style={{ color: T.tertiary, fontSize: 12 }}>{notice}</span>}
      {last?.outcome.kind === 'rejected' && <span role="alert" data-rejection={last.outcome.code} data-rule={last.outcome.rule} style={{ color: T.error, fontSize: 12 }}>{last.outcome.text}</span>}
      {last?.outcome.kind === 'transport' && (
        <span role="alert" data-transport-error="" style={{ color: T.error, fontSize: 12 }}>
          {last.outcome.text} <Button size="sm" variant="outline" data-retry="" onClick={() => { run(last.action) }}>重试</Button>
        </span>
      )}
    </div>
  )
}
