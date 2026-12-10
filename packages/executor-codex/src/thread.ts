/**
 * 会话与轮次的协议时序（`thread/start|resume`、`turn/start`）。
 *
 * 从 `session.ts` 拆出来只为两件事：文件规模，以及让「起会话 / 起轮次」这两段纯时序
 * 可以被单独读懂。这里全部经 `CodexConnection`，不碰进程、不碰事件通道。
 *
 * 三条实测约束：
 * - `thread/resume` 返回的 thread id 必须与请求的一致：**续接错会话比失败更危险**
 *   （用户以为接上了旧上下文，实际是另一个会话）；
 * - `thread/start` 必须显式 `approvalPolicy` / `approvalsReviewer` / `sandbox`，并把 CLI **实报**的值带回来
 *   （`approvals_active` 的硬证据）；审批策略按本次请求的审批档映射（F018，`frames.ts` 的 `memberApprovalParams`），
 *   `turn/start` 每轮再带一次（下一轮即生效，探针 X3）；
 * - `turn/start` 应答里的 turn id 与 `turn/started` 通知谁先到都合法，两者都要能设上活动轮次。
 */

import type { ApprovalTier, HostToolSpec } from '@qiaozhi/orkest-contracts'

import type { AdapterOpenInput, CodexApprovalPolicy, CodexSandbox } from './types.ts'
import { codexError } from './errors.ts'
import { approvalPolicyFor, needsTrustOverride, threadResumeParams, threadStartParams, turnStartParams } from './frames.ts'
import { asRecord, describeSandbox, textOf } from './json.ts'
import { CodexConnection, CODEX_TIMEOUTS } from './protocol.ts'

/** `thread/start|resume` 的结论（thread id + CLI 实报的策略 + 本次请求下发的策略）。 */
export interface ThreadEvidence {
  readonly threadId: string
  readonly approvalPolicy?: string
  readonly sandbox?: string
  /** 本次请求按审批档下发的策略（F018）：实报值只能与同一下发值的档位比较（见 `adapter.ts` 的探测证据）。 */
  readonly requestedApprovalPolicy: CodexApprovalPolicy
}

/** 起会话 / 续接时用到的执行组合与策略（审批档取 `AdapterOpenInput.approvalTier`）。 */
export interface ThreadDefaults {
  readonly cwd: string
  readonly model?: string
  readonly sandbox?: CodexSandbox
}

/** 从 `thread/*` 应答里取 thread id 与实报策略。 */
function threadOf(result: Record<string, unknown>, method: string, tier: ApprovalTier | undefined): ThreadEvidence {
  const thread = asRecord(result.thread)
  const threadId = textOf(thread.id)
  if (threadId === undefined) throw codexError('protocol', `codex ${method}: 应答未给出 thread id`, result)
  const approvalPolicy = textOf(result.approvalPolicy)
  const sandbox = describeSandbox(result.sandbox)
  return {
    threadId,
    ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
    ...(sandbox === undefined ? {} : { sandbox }),
    requestedApprovalPolicy: approvalPolicyFor(tier),
  }
}

/**
 * 是否给 cwd 带内存信任覆盖（BUG-20261006003，静默失效清单）：先 `config/read` 看用户对 cwd 及其上级目录的显式信任级别。
 * 读不出时照样覆盖——不改写用户的配置文件是首要不变量。
 */
async function trustOverrideFor(connection: CodexConnection, cwd: string): Promise<boolean> {
  try {
    const read = asRecord(await connection.request('config/read', { cwd }, CODEX_TIMEOUTS.threadSetupMs))
    return needsTrustOverride(cwd, asRecord(asRecord(read.config).projects))
  } catch {
    return true
  }
}

/** `thread/start`：新建一个持久化 thread（`ephemeral:false`，重启接管要用）。 */
export async function startThread(
  connection: CodexConnection,
  input: AdapterOpenInput,
  defaults: ThreadDefaults,
  dynamicTools?: readonly HostToolSpec[],
): Promise<ThreadEvidence> {
  const params = threadStartParams({
    cwd: defaults.cwd,
    model: input.model ?? defaults.model,
    ...(input.approvalTier === undefined ? {} : { approvalTier: input.approvalTier }),
    sandbox: defaults.sandbox,
    trustCwd: await trustOverrideFor(connection, defaults.cwd),
    ...(dynamicTools === undefined ? {} : { dynamicTools }),
  })
  const result = asRecord(await connection.request('thread/start', params, CODEX_TIMEOUTS.threadSetupMs))
  return threadOf(result, 'thread/start', input.approvalTier)
}

/** `thread/resume`：续接已有 thread；返回 id 与请求不符时**明确失败**。 */
export async function resumeThread(
  connection: CodexConnection,
  input: AdapterOpenInput,
  defaults: ThreadDefaults,
): Promise<ThreadEvidence> {
  const requested = input.resumeSessionId as string
  const params = threadResumeParams({
    threadId: requested,
    cwd: defaults.cwd,
    model: input.model ?? defaults.model,
    ...(input.approvalTier === undefined ? {} : { approvalTier: input.approvalTier }),
    sandbox: defaults.sandbox,
    trustCwd: await trustOverrideFor(connection, defaults.cwd),
  })
  const result = asRecord(await connection.request('thread/resume', params, CODEX_TIMEOUTS.threadSetupMs))
  const evidence = threadOf(result, 'thread/resume', input.approvalTier)
  if (evidence.threadId !== requested) {
    throw codexError(
      'protocol',
      `thread/resume 返回的 thread id（${evidence.threadId}）与请求的（${requested}）不一致：续接错会话比失败更危险`,
    )
  }
  return evidence
}

/**
 * `turn/start`：起一轮并返回 CLI 给的 turn id（受理即返回，不承诺轮次结束）。
 * `approvalTier` 是本轮档位（普通成员每轮都给）；`null` 只给封闭形态（不带审批参数，见 `frames.ts`）。
 */
export async function startTurn(
  connection: CodexConnection,
  input: { threadId: string; prompt: string; model?: string; effort?: string; approvalTier: ApprovalTier | null },
): Promise<string | undefined> {
  const result = asRecord(
    await connection.request(
      'turn/start',
      turnStartParams({
        threadId: input.threadId,
        text: input.prompt,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.effort === undefined ? {} : { effort: input.effort }),
        approvalTier: input.approvalTier,
      }),
      CODEX_TIMEOUTS.turnStartMs,
    ),
  )
  return textOf(asRecord(result.turn).id)
}
