/**
 * `@qiaozhi/orkest-contracts` — F002 执行器适配层的纯契约包。
 *
 * 本包只有类型、词表与纯函数（架构 §3 对纯契约包的硬要求）：**不得**拥有存储、
 * Cordis 服务或默认实现，也不导出 `apply(ctx)`。
 */

export * from './executor-events.ts'
export * from './event-markers.ts'
export * from './approval.ts'
export * from './descriptor.ts'
export * from './capabilities.ts'
export * from './failures.ts'
export * from './combo.ts'
export * from './runtime-info.ts'
export * from './service-api.ts'
export * from './dispatch-policy.ts'
export * from './host-tools.ts'
export * from './handoff-block.ts'
export * from './saved-allow-rules.ts'
export * from './plugin-capability-catalog.ts'
export * from './executor-plugin-catalog.ts'
export * from './agy-private-home.ts'
export * from './codex-accounts.ts'
export * from './codex-login.ts'
export * from './reset-time.ts'
export * from './outputs.ts'
export * from './workspace-service.ts'
export * from './evidence.ts'
// F016 T009：任务头动作的类型（定义在 client 入口，与 TaskViewFocus 同处），服务端也要用。
export type { TaskActionDescriptor, TaskActionView, TaskViewFocus } from './client.ts'
export * from './capability-copy.ts'
export * from './config-values.ts'
// F013 T018 / T022：设置字段的写入模型（core-ui 设置页与 notify「通知」页共用）
export * from './settings-write.ts'
// F055：CLI 生命周期、账号资料、模型推荐参与与统一准入纯契约
export * from './runtime-lifecycle.ts'
export * from './admission.ts'
