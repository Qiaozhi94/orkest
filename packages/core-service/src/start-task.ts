/**
 * F033 T018（`FR-006`，D-003）—— 新建任务两步弹窗的「确认并开始」：一次服务端操作内完成「建任务 + 首派」。
 *
 * 顺序（design「A 组：新建任务一次完成」）：
 * ① 预检：Core 就绪；对首派做一次只判不写的派工检查（与 send 同一套目标解析与在飞分流）。不过即结构化拒绝、**零写入**。
 * ② 建任务：TaskService.createTask（putIfAbsent 幂等）；同一幂等键配不同目标会抛错 → `idempotency_conflict`。
 * ③ 首派：send，`clientMessageId = start:<task_id>`（由任务 id 确定性派生，静默失效 #8），正文 = 指令（缺省为目标；附件只进指令，F038-CODE-039），@ 所选组合。
 * ③ 被拒（预检与提交之间状态变了）：返回拒绝 + `taskId`；原样重试时 ② 命中已有任务、③ 按 clientMessageId 幂等补发。
 * ②③ 之间崩溃同理——不引入新的 intent。F018：② 写入所选审批档（缺省标准）与默认红线（tasks.ts）。Task 的写 owner 仍是 `orkestTasks`（服务内写入口，F003 IR-003 先例）。
 * @module @qiaozhi/orkest-core-service/start-task
 */
import { APPROVAL_TIERS, startClientMessageIdOf, taskCreationIdsOf } from '@qiaozhi/orkest-core-domain'

import type { DispatchService } from './dispatch.ts'
import type { StartTaskInput, StartTaskResult } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { ProjectTargetError } from './tasks.ts'
import type { TaskService } from './tasks.ts'

function invalidOf(input: StartTaskInput): string | undefined {
  const i = input as Partial<Record<keyof StartTaskInput, unknown>>
  if (typeof i.goal !== 'string' || i.goal.trim().length === 0) return '先补充目标：要做什么、有什么约束、什么算做完'
  if (typeof i.comboRef !== 'string' || i.comboRef.length === 0) return '需要选一个执行组合作为第一步执行者'
  if (typeof i.idempotencyKey !== 'string' || i.idempotencyKey.length === 0) return 'idempotencyKey 必须是非空字符串'
  if (i.instruction !== undefined && typeof i.instruction !== 'string') return 'instruction 必须是字符串'
  if (i.projectId !== undefined && typeof i.projectId !== 'string') return 'projectId 必须是字符串'
  if (i.behavior !== undefined && i.behavior !== 'implement' && i.behavior !== 'discuss') return '第一次派工只能是实现或讨论'
  if (i.approvalTier !== undefined && !(APPROVAL_TIERS as readonly unknown[]).includes(i.approvalTier)) return '审批档只能是严格、标准或自动'
  return undefined
}

export async function startTask(services: { readonly tasks: TaskService; readonly dispatch: DispatchService }, input: StartTaskInput): Promise<StartTaskResult> {
  const invalid = invalidOf(input)
  if (invalid !== undefined) return reject('invalid_input', invalid)
  const goal = input.goal.trim()
  const ids = taskCreationIdsOf(input.idempotencyKey)
  const send = {
    roomId: ids.room_id, clientMessageId: startClientMessageIdOf(ids.task_id), body: input.instruction !== undefined && input.instruction.trim() !== '' ? input.instruction.trim() : goal, mentions: [{ comboRef: input.comboRef }],
    mode: input.behavior ?? 'implement', modeSource: input.behavior === undefined ? 'default' as const : 'user' as const,
  }
  // ① 预检（零写入）。F012：项目在这里校验，选错项目不留下任务。
  const projectIssue = services.tasks.projectPrecheck(input.idempotencyKey, input.projectId)
  if (projectIssue !== undefined) return projectIssue
  const precheck = await services.dispatch.precheckSend(send)
  if (precheck !== undefined) return precheck
  // ② 建任务（幂等）。
  let created: Awaited<ReturnType<TaskService['createTask']>>
  try {
    created = await services.tasks.createTask({ goal, idempotencyKey: input.idempotencyKey, ...(input.projectId === undefined ? {} : { projectId: input.projectId }), ...(input.approvalTier === undefined ? {} : { approvalTier: input.approvalTier }) })
  } catch (error) {
    if (error instanceof ProjectTargetError) return error.rejection // 预检之后项目被归档
    if (services.tasks.getTask(ids.task_id) !== undefined) return reject('idempotency_conflict', '这个新建请求已用于另一个目标或项目；请清空输入后重新写目标再提交')
    throw error
  }
  // ③ 首派（按 clientMessageId 幂等）。
  const sent = await services.dispatch.send(send)
  if (!sent.ok) return { ...sent, taskId: created.task.task_id }
  return { ok: true, task: created.task, room: created.room, message: sent.message, dispatches: sent.dispatches }
}
