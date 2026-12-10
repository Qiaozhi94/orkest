/**
 * `@qiaozhi/orkest-executor-acp` —— ACP 协议族的协议层（F007 FR-001，无 `apply` 的库包）。
 *
 * 执行器插件（如 `executor-opencode`）提供档案 {@link AcpAgentProfile} 与 spawn 入口，用 {@link AcpAdapter} 造出适配器，
 * 再经 `ctx.orkestExecutors.register` 注册。本包不注册服务、不持有状态、不出现任何 agent 名、不 import 任何插件。
 */

export { AcpAdapter, HOST_TOOLS_SERVER_NAME } from './adapter.ts'
export type { AcpAdapterOptions } from './adapter.ts'
export { AcpSession, DEFAULT_TIMEOUTS } from './session.ts'
export type { AcpHostToolMount, AcpSessionOptions, AcpTimeouts } from './session.ts'
export { ToolLedger, PERSISTENT_OPTION_KINDS, agentErrorOf, approvalKindOf, approvalOptionsOf, configOptionOf, mapPlainUpdate, optionFor, textOf, turnUsageOf } from './mapping.ts'
export type { AcpUpdate } from './mapping.ts'
export { REDACTED, createRedactor } from './redact.ts'
export type { Redactor } from './redact.ts'
export { processWire } from './wire.ts'
export { DISPOSE_BUDGET_MS, disposeWithinBudget, profileDataDirOf, trackedSpawn } from './plugin-wiring.ts'
export type { AcpSpawnProcess } from './plugin-wiring.ts'
export { createReadOnlyClient } from './read-only-client.ts'
export type { AcpConfigOptions, AcpReadOnlyClient } from './read-only-client.ts'
export { HANDOFF_BLOCK_VERDICT, TextHandoffChannel } from './text-handoff.ts'
export type { AcpTextHandoff } from './text-handoff.ts'
export type {
  AcpAfterOpen,
  AcpAgentProfile,
  AcpApprovalGate,
  AcpApprovalVerdict,
  AcpLaunchInput,
  AcpLaunchPlan,
  AcpOpenedConnection,
  AcpProcessLike,
  AcpSpawn,
  AcpToolCallFacts,
  AdapterHostToolCall,
  AdapterOpenInput,
  ExecutorAdapter,
  ExecutorSession,
  TurnOverrides,
} from './types.ts'
