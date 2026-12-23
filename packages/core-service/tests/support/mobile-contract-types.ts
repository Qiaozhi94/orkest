/**
 * F044 T005 —— orkest-go 解码的契约清单（spec IR-002 / NFR-005；design §4「客户端用到的门面」）。
 *
 * 每条是一个 TypeScript 类型表达式，在虚拟入口文件（本目录的上一级，`tests/`）里求值，由 `contract-schema.ts` 导出 JSON Schema。
 * 返回值优先取门面方法签名本身（`Ok<…>` = 去掉 `Rejection` 的返回值），使快照与门面一致；有公开名的类型用公开名。
 * `params.<服务>.<方法>`：客户端调用的参数字段集合（IR-002：网关拒绝多余字段，客户端必须与门面描述符完全一致）。
 * F046 的 `coreFacts.profileDir` 由 T046 补，本表不含。
 */
import type { ContractType } from './contract-schema.ts'

export const CONTRACT_IMPORTS = [
  "import type * as T from '../src/types.ts'",
  "import type { OrkestCoordinatorRemote, OrkestDispatchRemote, OrkestProjectionRemote, OrkestProjectsRemote, OrkestRoomsRemote, OrkestTasksRemote } from '../src/remote.ts'",
  // F044 T021：产物是可选插件（orkest-artifact）的门面；只取类型，不引入运行时依赖。
  "import type { OrkestArtifactsRemote } from '../../artifact/src/remote.ts'",
  'type Ok<F extends (...args: never[]) => unknown> = Exclude<Awaited<ReturnType<F>>, T.Rejection>',
  'type In<F extends (...args: never[]) => unknown> = Parameters<F>[0]',
  // 流方法（AsyncIterable）的元素类型；一元方法同 Ok（F044 T009：App 对每个调用的返回按 `returns.<服务>.<方法>` 严格解码）。
  'type Out<F extends (...args: never[]) => unknown> = ReturnType<F> extends AsyncIterable<infer E> ? E : Ok<F>',
].join('\n')

/** 返回值与数据类型（快照带样例值）；`producer` = 样例取自哪个门面方法。 */
export const VALUE_CONTRACTS: readonly (ContractType & { readonly producer: string })[] = [
  { name: 'ActionInboxEntry', type: 'T.ActionInboxEntry', producer: 'orkestProjection.actionInbox / watchActionInbox（数组元素）' },
  { name: 'ApprovalCardInfo', type: 'T.ApprovalCardInfo', producer: 'orkestDispatch.approvalCardInfo' },
  { name: 'ApprovalAnswer', type: 'T.ApprovalAnswer', producer: 'orkestDispatch.answerApproval' },
  { name: 'ApprovalBatchPreview', type: 'T.ApprovalBatchPreview', producer: 'orkestDispatch.previewApprovalBatch' },
  { name: 'ApprovalBatchResult', type: 'T.ApprovalBatchResult', producer: 'orkestDispatch.answerApprovalsBatch' },
  { name: 'InputAnswerResult', type: 'T.InputAnswerResult', producer: 'orkestDispatch.answerInput' },
  { name: 'TaskListRow', type: 'T.TaskListRow', producer: 'orkestProjection.watchTaskList（数组元素）' },
  { name: 'RoomListRow', type: 'T.RoomListRow', producer: 'orkestProjection.watchRoomList（数组元素）' },
  { name: 'RoomView', type: 'T.RoomView', producer: 'orkestProjection.watchRoom' },
  { name: 'RoomFollowFrame', type: 'T.RoomFollowFrame', producer: 'orkestProjection.followRoom（流元素）' },
  { name: 'RoomPage', type: 'T.RoomPage', producer: 'orkestProjection.roomPage' },
  { name: 'ExecutionStreamItem', type: 'T.ExecutionStreamItem', producer: 'orkestProjection.executionEvents（流元素）' },
  { name: 'StartOptions', type: 'T.StartOptions', producer: 'orkestProjection.startOptions' },
  { name: 'StartTaskResult', type: 'T.StartTaskResult', producer: 'orkestDispatch.startTask' },
  { name: 'StartRoomInput', type: 'T.StartRoomInput', producer: 'orkestRooms.startRoom 的参数' },
  { name: 'StartRoomResult', type: "Ok<OrkestRoomsRemote['startRoom']>", producer: 'orkestRooms.startRoom' },
  { name: 'RuntimeView', type: 'T.RuntimeView', producer: 'orkestProjection.runtimeView / watchRuntime' },
  { name: 'ProjectView', type: 'T.ProjectView', producer: 'orkestProjects.listProjects（数组元素）' },
  { name: 'ProjectRepoView', type: 'T.ProjectRepoView', producer: 'orkestProjects.listRepos（数组元素）' },
  { name: 'ProjectDirListing', type: 'T.ProjectDirListing', producer: 'orkestProjects.listProjectDir' },
  { name: 'ProjectFileContent', type: 'T.ProjectFileContent', producer: 'orkestProjects.readProjectFile' },
  { name: 'ProjectGitStatus', type: 'T.ProjectGitStatus', producer: 'orkestProjects.projectGitStatus' },
  { name: 'ProjectFileDiffView', type: 'T.ProjectFileDiffView', producer: 'orkestProjects.projectFileDiff' },
  { name: 'MemberSessionIds', type: "Ok<OrkestProjectionRemote['memberSessionIds']>", producer: 'orkestProjection.memberSessionIds' },
  { name: 'CoreFacts', type: 'T.CoreFacts', producer: 'orkestProjection.coreFacts（F046 的 profileDir 由 T046 补）' },
  { name: 'Rejection', type: 'T.Rejection', producer: '各方法的结构化拒绝' },
]

/** 客户端会调用的门面方法（design §4 表，P1 → P3）：参数形状（只有字段形状，没有样例值）。 */
const CLIENT_METHODS: Readonly<Record<string, readonly string[]>> = {
  OrkestProjectionRemote: [
    'coreFacts', 'actionInbox', 'watchActionInbox', 'watchTaskList', 'watchRoomList', 'watchRoom', 'followRoom', 'roomPage', 'memberSessionIds', 'nativeCreatedAt',
    'runtimeView', 'watchRuntime', 'executionEvents', 'executionAnswer', 'startOptions',
  ],
  OrkestDispatchRemote: ['approvalCardInfo', 'answerApproval', 'previewApprovalBatch', 'answerApprovalsBatch', 'answerInput', 'send', 'acknowledgeFailure', 'cancelPendingStart', 'stop', 'startTask'],
  OrkestTasksRemote: ['setFlags', 'setTitle', 'archiveTask', 'restoreTask'],
  OrkestRoomsRemote: ['previewWindDown', 'setPinned', 'renameRoom', 'archiveRoom', 'restoreRoom', 'startRoom'],
  OrkestCoordinatorRemote: ['confirm', 'reject'],
  OrkestProjectsRemote: ['listProjects', 'listRepos', 'listProjectDir', 'readProjectFile', 'projectGitStatus', 'projectFileDiff'],
  OrkestArtifactsRemote: ['list', 'revision', 'download'],
}

const SERVICE_OF: Readonly<Record<string, string>> = {
  OrkestProjectionRemote: 'orkestProjection', OrkestDispatchRemote: 'orkestDispatch', OrkestTasksRemote: 'orkestTasks',
  OrkestRoomsRemote: 'orkestRooms', OrkestCoordinatorRemote: 'orkestCoordinator', OrkestProjectsRemote: 'orkestProjects',
  OrkestArtifactsRemote: 'orkestArtifacts',
}

export const PARAM_CONTRACTS: readonly ContractType[] = Object.entries(CLIENT_METHODS).flatMap(([cls, methods]) =>
  methods.map(m => ({ name: `params.${SERVICE_OF[cls]!}.${m}`, type: `In<${cls}['${m}']>` })))

/**
 * F044 T009：客户端会调用的门面方法的返回形状（只有字段形状，没有样例值）：一元方法 = 去掉 `Rejection` 的返回值，流方法 = 元素类型。
 * App 按它严格解码每个调用（结构化拒绝另按 `Rejection` 解码）；值契约（带样例）仍以 VALUE_CONTRACTS 为准。
 */
export const RETURN_CONTRACTS: readonly ContractType[] = Object.entries(CLIENT_METHODS).flatMap(([cls, methods]) =>
  methods.map(m => ({ name: `returns.${SERVICE_OF[cls]!}.${m}`, type: `Out<${cls}['${m}']>` })))
