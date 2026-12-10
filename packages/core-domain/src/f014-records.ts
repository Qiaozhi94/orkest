/**
 * F014 — 运行时工作面在 Core 记录上的 optional 追加（spec `DR-004` / `DR-005`；design §3）。
 *
 * 全部 optional、历史记录不回填（静默失效 #2 / #7）。`Dispatch` / `ExecutionRef` / `RoomParticipant` 以 `extends` 合入这些字段，
 * 字段定义放在这里是为守 `model.ts` 的行数上限（SOP §Code Quality）。
 */

/** 派工目的（只追加）：`session_summary` = 换会话前的交接摘要派工（不推进作用域、不作为协作主题，design §5）。 */
export type DispatchPurpose = 'session_summary'

/** 带摘要换会话的请求（DR-004）：从不清除，「待生效」由派工与 `voided_at` 派生（design §5）。 */
export interface SessionRotation {
  readonly summary_dispatch_id: string
  readonly requested_at: number
  /** 撤销或摘要读不出时写入（作废）。 */
  readonly voided_at?: number
}

export interface DispatchF014Fields {
  /** 额度失败时执行器报告的重置时刻（epoch ms，DR-005）；解析不出就没有。 */
  readonly failure_resets_at?: number
  /** 限额范围：`account` = 整个账户的窗口；缺省 / `combo` = 只关乎本次组合。 */
  readonly failure_limit_scope?: 'account' | 'combo'
  /** 缺省 = 普通派工。 */
  readonly purpose?: DispatchPurpose
  /** 新会话首次派工所装配的摘要派工 id；先写 `handing_off` intent（#12）。 */
  readonly session_summary_of?: string
}

export interface ExecutionF014Fields {
  /** 最近一轮的上下文占用（token）与窗口（DR-005）；CLI 不报时缺省，不估算。 */
  readonly context_used?: number
  readonly context_window?: number
}

export interface ParticipantF014Fields {
  /** 该成员最近一次请求的带摘要换会话（新请求覆盖旧值）。 */
  readonly session_rotation?: SessionRotation
}
