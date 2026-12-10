/** F054 FR-004: keep a private account bound to its existing CLI thread under the session gate. */
import { codexAccountRejection, ExecutorServiceError, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { ExecutorAgent } from './agent.ts'
import type { OwnedSessionStore } from './owned-session.ts'
import type { ExecutorAdapter } from './types.ts'
import type { RecycleResult } from './recycle.ts'

interface ContinuationDeps {
  readonly agent: ExecutorAgent | undefined
  readonly executorId: string | undefined
  readonly record: OwnedSessionStore['get']
  readonly adapter: (id: string) => ExecutorAdapter | undefined
  readonly recycle: () => Promise<RecycleResult>
}

export async function checkPrivateContinuation(sessionId: string, deps: ContinuationDeps): Promise<void> {
  if (deps.executorId !== undefined && !isPrivateCodexExecutor(deps.executorId)) return
  const record = await deps.record(sessionId).catch(() => undefined)
  const executorId = record?.executorId ?? deps.executorId
  if (executorId === undefined || !isPrivateCodexExecutor(executorId)) return
  const adapter = deps.adapter(executorId)
  if (adapter === undefined) throw codexAccountRejection(executorId, 'Codex 账号已移除，原会话仍保留')
  if (record?.workspace === undefined || !record.cliSessionId || (deps.executorId !== undefined && deps.executorId !== record.executorId)) {
    throw codexAccountRejection(executorId, '无法核验原 Codex 账号的会话绑定')
  }
  if (deps.agent?.alive === true) {
    const session = deps.agent.executorSession()
    if (session.checkCodexAccount === undefined) throw codexAccountRejection(executorId, '原 Codex 进程的账号状态无法核验')
    const disposition = await session.checkCodexAccount()
    if (deps.adapter(executorId) !== adapter) throw codexAccountRejection(executorId, 'Codex 账号在续派期间已换代')
    if (disposition === 'ready') return
    if (await deps.recycle() !== 'recycled') throw new ExecutorServiceError({ code: 'session_busy', message: '原 Codex 进程仍在工作，暂时无法换用已核验进程' })
    return
  }
  if (adapter.checkCodexAccount === undefined) throw codexAccountRejection(executorId, '无法核验 Codex 账号的登录状态')
  await adapter.checkCodexAccount(record.workspace)
  if (deps.adapter(executorId) !== adapter) throw codexAccountRejection(executorId, 'Codex 账号在续派期间已换代')
}
