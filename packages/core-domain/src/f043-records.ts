/**
 * F043 — 草稿目录在 Core 记录上的 optional 追加（spec `DR-001` / `DR-002`；design §3、§5）。
 *
 * 全部 optional、写一次、历史记录不回填（静默失效 #2 / #7）。`Task` / `Room` / `ExecutionRef` 以 `extends` 合入，
 * 字段定义放在这里是为守 `model.ts` 的行数上限（SOP §Code Quality，同 `f014-records.ts`）。
 */

/** 换会话原因（只追加）：`scratch_rebuilt` = 草稿目录被删后按原路径重建、存活进程回收不了而换新会话。 */
export const ROTATION_REASONS = ['scratch_rebuilt'] as const
export type RotationReason = (typeof ROTATION_REASONS)[number]

export interface ScratchPathField {
  /** 草稿目录真实路径：任务记在任务上；独立会话记在会话上（任务里的会话不写，取任务记录）。 */
  readonly scratch_path?: string
}

export interface ExecutionF043Fields {
  /** 换会话的原因；先写 handing_off intent（#12）。 */
  readonly rotation_reason?: RotationReason
}
