/**
 * F033-CODE-029：卸载时释放「只 claim、尚未接管」的写句柄（从 takeover.ts 拆出，守文件行数上限）。
 * 进程内状态（写句柄、在途取句柄、已注册 agent）由 takeover-state.ts 的 `stateOf` 按插件实例持有。
 * @module @qiaozhi/orkest-executor-shared/session-release
 */
import { OWNED_SESSION_DOMAIN } from './owned-session.ts'
import { releaseSession } from './takeover.ts'
import type { TakeoverDeps } from './takeover.ts'
import { stateOf } from './takeover-state.ts'

/**
 * `releaseAll` 只释放已注册 agent 的会话；启动 claim 持锁即执行之后，没被派到的会话的写句柄原先一直留着、记录停在 claimed。
 * 先等在途的取句柄（`opening`，BUG-20261005001 的合流）落进 `handles`，再逐个走 `releaseSession`（关句柄、记录置 released），
 * 单个失败只记日志。
 */
export async function releaseClaimedHandles(deps: TakeoverDeps): Promise<void> {
  const state = stateOf(deps)
  await Promise.allSettled(Array.from(state.opening.values()))
  for (const sessionId of Array.from(state.handles.keys())) {
    if (state.live.has(sessionId)) continue
    try {
      await releaseSession(deps, sessionId)
    } catch (error) {
      deps.log?.(`${OWNED_SESSION_DOMAIN}: 释放仅 claim 的会话 "${sessionId}" 失败：${String(error)}`)
    }
  }
}
