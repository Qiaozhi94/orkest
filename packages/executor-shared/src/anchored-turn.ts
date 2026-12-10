/**
 * F003 T037 ①③ — start 路径的锚点轮次（从 session-lifecycle.ts 拆出，保持单文件 ≤ 350 行）。
 *
 * 先写锚点 `user/message`（`rpcId = executionId`）并落盘，再把首轮 prompt 交给 CLI：日志里没有锚点 ⇒
 * CLI 没收到这一轮——F003 的重启对账凭这一条判定「是否已交付」（F003 design §5）。
 */
import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import type { SessionAppendLike } from './agent.ts'
import { SessionEventMapper } from './mapping.ts'

interface MappedLike { readonly type: string; readonly data: unknown; readonly surfaceOp?: 'append' }

/** 把映射器产出的一条事件写进 dsh session（与 agent 内部的 append 同一口径）。 */
function appendMapped(session: SessionAppendLike, mapped: MappedLike): void {
  if (mapped.surfaceOp === undefined) session.append(mapped.type, mapped.data)
  else session.append(mapped.type, mapped.data, { surfaceOp: mapped.surfaceOp })
}

/**
 * 开一轮带锚点的首轮并写进会话；返回的 mapper 必须交给 `adopt` 继续用，首轮事件才会落进同一轮
 * （否则日志里会出现两个 turn/start，锚点那一轮永远没有 turn/end）。
 */
export function beginAnchoredTurn(
  session: SessionAppendLike,
  turn: { readonly sessionId: string; readonly executorId: string; readonly model?: string; readonly prompt: string; readonly executionId: string },
): SessionEventMapper {
  const mapper = new SessionEventMapper({ sessionId: turn.sessionId, executorId: turn.executorId, model: turn.model ?? 'unknown' })
  for (const mapped of mapper.beginTurn(turn.prompt, { rpcId: turn.executionId })) appendMapped(session, mapped)
  return mapper
}

/** CLI 当场拒绝：把已写的锚点轮次关掉，日志里不留悬空的打开轮（拒绝原因由调用方同步拿到）。 */
export function closeAnchoredTurn(session: SessionAppendLike, mapper: SessionEventMapper, error: unknown): void {
  const code = error instanceof ExecutorServiceError ? error.code : 'protocol'
  const message = String((error as Error | undefined)?.message ?? error)
  for (const mapped of mapper.endTurn({ kind: 'error', error: { message, code } })) appendMapped(session, mapped)
}
