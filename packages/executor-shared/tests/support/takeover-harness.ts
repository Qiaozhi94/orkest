/**
 * 激活即 claim（F003 T037 ⑤）的精简支架：写所有权是跨「进程」共享的排他集合，
 * 第二个 `open(id, 'write')` 必须被拒——这就是 stock resume 撞上写所有权时的明确失败。
 */
import { newOwnedSession } from '../../src/owned-session.ts'
import type { OwnedSessionRecord, OwnedSessionState, OwnedSessionStore } from '../../src/owned-session.ts'
import type { PersistedHandleLike, TakeoverDeps } from '../../src/takeover.ts'

export function takeoverHarness() {
  const owned = new Set<string>()
  const logs: string[] = []
  let registered = 0
  const rows = new Map<string, OwnedSessionRecord>()
  const handle = (id: string): PersistedHandleLike => ({
    header: { id, version: 1 }, inheritedEventCount: 0,
    read: async () => ({ events: [], eventState: 'detached' }), append: async () => {}, close: async () => { owned.delete(id) },
  })
  const persistence = {
    async open(id: string, access: 'read' | 'write'): Promise<PersistedHandleLike> {
      if (access === 'write') {
        if (owned.has(id)) throw new Error(`session "${id}" is already owned by another handle`)
        owned.add(id)
      }
      return handle(id)
    },
    /** 模拟另一个进程已持有该会话的写句柄。 */
    holdElsewhere(id: string): void { owned.add(id) },
  }
  const store: OwnedSessionStore = {
    async open() {}, async close() {},
    async get(id) { return rows.get(id) },
    async list() { return [...rows.values()] },
    async upsert(record) { rows.set(record.sessionId, record) },
    async markState(id, state, at) { const r = rows.get(id); if (r !== undefined) rows.set(id, { ...r, state, lastObservedAt: at }) },
  }
  const deps: TakeoverDeps = {
    persistence,
    sessions: { prepare: id => ({ id, append: () => undefined }), enter: () => () => undefined, announce: () => undefined },
    agents: { register: () => { registered += 1; return () => undefined } },
    store,
    runtimeId: 'local',
    makeAgent: () => { throw new Error('激活即 claim 不构造 agent') },
    now: () => 9000,
    log: message => { logs.push(message) },
  }
  return {
    deps, persistence, logs,
    registeredAgents: () => registered,
    seed(id: string, state: OwnedSessionState): void { rows.set(id, { ...newOwnedSession(id, 'codex', 'local', 100, `cli-${id}`), state }) },
  }
}
