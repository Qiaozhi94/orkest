/**
 * `@qiaozhi/orkest-core-service` 的业务逻辑桶（F003 design §2 / §4）：只有普通类与函数，node 测试直接导入。
 * dsh 装载的插件入口是 `index.ts`（Remote 门面含装饰器，需构建）。
 */

export type { CoreDeps } from './deps.ts'
export { TaskService } from './tasks.ts'
export { startTask } from './start-task.ts'
export { RoomService } from './rooms.ts'
export { DispatchService } from './dispatch.ts'
export { InputLedger, answerInput, answerInputInQueue } from './input-answer.ts'
export type { AnswerInputInput, InputAnswerResult, PendingInput } from './input-answer.ts'
export type { ApprovalAnswer, DispatchDeps, Mention, ReconcileSummary, Rejection, SendInput, SendResult, SteerRegistration, Timers } from './dispatch-types.ts'
export { locateAnchorTurn, readExecutionAnswer } from './answer.ts'
export type { AnchorTurn, ExecutionAnswer } from './answer.ts'
export { ProjectionService } from './projection.ts'
export type { ContextPreview, PreviewGroup, PreviewInput, PreviewItem } from './preview.ts'
export type { ReadonlyCoreView } from './projection.ts'
export { DispatchHooks } from './hooks.ts'
export type { DispatchListener } from './hooks.ts'
export type { ConfirmInput, ConfirmIntent, ProposeInput } from './recommendation.ts'
export { HANDOFF_TOOL, HandoffIntake } from './handoff-intake.ts'
export type { HandoffIntakeDeps } from './handoff-intake.ts'
export type { ComboFact, ComboFactsOptions, ComboFactsRead, ExecutorFact } from './dispatch-types.ts'
export { RecommendationLanding } from './recommendation-landing.ts'
export type { LandingDeps } from './recommendation-landing.ts'
export type { SendIntent, SendIntentTarget } from './send.ts'
export { startDispatch } from './dispatch-startup.ts'
export type { DispatchStartup, StartedDispatch } from './dispatch-startup.ts'
export { CoordinatorService } from './coordinator.ts'
export type { ConfirmModifiedInput, CoordinatorDeps } from './coordinator.ts'
export { ScheduleTimer } from './schedule-timer.ts'
export type { ScheduleTimerDeps } from './schedule-timer.ts'
export { NATIVE_EXECUTOR, RECOMMEND_TOOL, nativeRefOf } from './coordinator-call.ts'
export type { CallRequest, NativeCarrier, NativeRoute, NativeRouteListing } from './coordinator-call.ts'
export type { AskInput } from './coordinator-ask.ts'
export { GroupArbitration } from './group-arbitration.ts'
export type { GroupArbitrationDeps, GroupOutcome } from './group-arbitration.ts'
export { CoreGate, CoreGateError } from './gate.ts'
export { ApprovalPolicyService } from './approval-policy.ts'
export type { ApprovalRuleRow, PolicyDeps, RedLineInput } from './approval-policy.ts'
export { isHostTool, readApprovalTrace } from './approval-trace.ts'
export { RESULT_TEXT_MAX, readExecutionCalls } from './execution-calls.ts'
export { PolicyRegistry } from './policies.ts'
export type { PolicyRegistryDeps } from './policies.ts'
export type { ExecutionCall, ExecutionCalls } from './execution-calls.ts'
export type { AnsweredApproval, ApprovalTrace, ApprovalTraceDeps, ApprovalTraceScope, CliHandledCall, ToolCallResult } from './approval-trace.ts'
export { resolveScopeRoot, scopeRootResolver } from './scope-root.ts'
export type {
  AnswerApprovalInput, ApprovalActionInput, ApprovalBatchInput, ApprovalBatchItem, ApprovalBatchItemResult, ApprovalBatchOutcome, ApprovalBatchPreview, ApprovalBatchResult, ApprovalBatchScope,
} from './approval-types.ts'
export { attachEvidenceDeclared, declaredEvidenceOf, listEvidenceDeclared } from './evidence-declared.ts'
// F016 旅程支架：插件经真实能力入口（身份按 loader 条目判定）调 Core（F016-CODE-048）。
export { OrkestCapabilities } from './capabilities.ts'
export { OrkestCapabilityApi } from './capability-api.ts'
export { capabilityReadsOf } from './capability-reads.ts'
// F011：生命周期动作（关闭 / 归档 / 结束会话 / 新会话 / 转成任务…；旅程与测试经它驱动）。
export { LifecycleService } from './lifecycle-service.ts'
export type { LifecycleServiceDeps, WindDownAction } from './lifecycle-service.ts'
// F055：CLI 生命周期管理、统一准入与模型级推荐参与规则。
export { createCliLifecycleService } from './cli-lifecycle-service.ts'
export type { CliLifecycleService, CliLifecycleServiceDeps } from './cli-lifecycle-service.ts'
export { CliAdmissionService } from './cli-admission.ts'
export { buildActionMatrix } from './cli-permissions.ts'
export type { RuntimeAccessMode } from './cli-permissions.ts'
export { verificationTokenOf } from './cli-attach-flow.ts'
export type { PathVerifierPort, SettingsBridgePort, AttachOrEditInput, AttachFlowResult } from './cli-attach-flow.ts'
export type { CredentialCleanerPort, RemoveActionResult, RemovePreviewResult } from './cli-remove-flow.ts'
export { createLocalPathVerifier } from './cli-path-verifier.ts'
export type { LocalPathVerifierDeps, PathProbeOutcome } from './cli-path-verifier.ts'
export { createCliCredentialCleaner } from './cli-credential-cleaner.ts'
export type { CleanupCommandResult, CredentialCleanerDeps } from './cli-credential-cleaner.ts'
export { createModelRecommendService } from './model-recommend-service.ts'
export type { ModelRecommendService, SetModelRecommendInput } from './model-recommend-service.ts'
// F049：移动端 Room 投影（白名单、常驻块锚点、分页与游标）。
export {
  MOBILE_COMBO_SNAPSHOT_KEYS, MOBILE_DISPATCH_KEYS, MOBILE_EXECUTION_KEYS, MOBILE_MESSAGE_KEYS,
  ROOM_PAGE_MAX_BYTES, ROOM_PAGE_UNITS, buildRoomUnits, compareUnitKeys, decodeRoomCursor,
  encodeRoomCursor, pickMobileDispatch, pickMobileExecution, pickMobileMessage, roomHeaderOf,
  roomOpenOf, roomPageOf, roomSnapshotOf,
} from './room-follow.ts'
export { RoomFollowTracker } from './room-follow-stream.ts'
