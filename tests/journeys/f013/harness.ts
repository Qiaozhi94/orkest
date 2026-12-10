/**
 * F013 T102 旅程支架：真实 core-service 插件（从 `lib/` 装载）+ 真实存储域 + 替身执行器，隔离 `DSH_HOME`。
 *
 * 设置页改配置的路径是 dsh Loader 的 volatile 更新：只改 volatile 字段时不重启插件，把新值写进插件 fiber 已解析配置里的引用
 * （`cordis-plugin-loader` 的 `_commitVolatile` → cosmokit `updateVolatile`）。`setConfig` 照此直接写引用——与「在设置里改了、插件没重启」
 * 是同一状态；写不进（引用不在、不是 volatile）即抛错，不静默。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { freezeCombo } from '@qiaozhi/orkest-contracts'
import * as CoreStorage from '@qiaozhi/orkest-core-storage'

import { bootRealDomain, tempRoot } from '../../../packages/core-storage/tests/support/real-domain.ts'
import { FakeExecutors } from '../../../packages/core-service/tests/support/fake-executors.ts'

const LIB = new URL('../../../packages/core-service/lib/index.js', import.meta.url)

export const CODEX = freezeCombo({ executorId: 'codex', configId: 'cli-login', model: 'gpt-5-codex', effort: 'medium' }, { adapter: 'Codex' })

type Fn = (input: unknown) => Promise<unknown>
export type Svc = Record<string, Fn>

export interface Journey {
  readonly tasks: Svc
  readonly rooms: Svc
  readonly dispatch: Svc
  readonly projection: Svc
  readonly store: { get(table: string, key: string): unknown; list(table: string): readonly unknown[] }
  /** 撤销某个会话里还在「等待启动」的派工并等它结算——之后会话没有在飞，才能转成任务。 */
  settleRoom(roomId: string): Promise<void>
  /** 改一个 volatile 配置字段（如 `['tasks', 'keyPrefix']`），插件不重启。 */
  setConfig(path: readonly string[], value: unknown): void
  close(): Promise<void>
}

async function waitFor<T>(get: () => T | undefined | Promise<T | undefined>, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const v = await get()
    if (v !== undefined) return v
    await new Promise(r => setTimeout(r, 20))
  }
  throw new Error(`等不到：${what}`)
}

export async function startJourney(): Promise<Journey> {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 npm run build:core-service')
  const previousHome = process.env['DSH_HOME']
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'orkest-f013-journey-')))
  process.env['DSH_HOME'] = home
  const tmp = await tempRoot()
  const domain = await bootRealDomain(tmp.root)
  const executors = new FakeExecutors()
  executors.local = (orig => async () => { const r = await orig(); return { ...r, adapters: r.adapters.map(a => ({ ...a, available: true })) } })(executors.local.bind(executors))
  for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
  domain.ctx.set('orkestExecutors', executors)
  domain.ctx.set('orkestRuntimes', executors)
  domain.ctx.set('sessionPersistence', { async open(id: string) { return { async read() { return { events: await executors.readSessionEvents(id).catch(() => []) } }, async close() { /* 替身 */ } } } })
  await domain.ctx.plugin(CoreStorage)
  const fiber = await domain.ctx.plugin(await import(LIB.href), { workspace: home }) as unknown as { effectiveConfig?: Record<string, unknown> }
  const get = (name: string): Promise<Svc> => waitFor(() => domain.ctx.get(name as never) as Svc | undefined, name)
  const tasks = await get('orkestTasks')
  const rooms = await get('orkestRooms')
  const dispatch = await get('orkestDispatch')
  const projection = await get('orkestProjection')
  await waitFor(async () => { const r = await projection['coreFacts']!({}) as { ok?: boolean }; return r.ok === false ? undefined : r }, 'Core 就绪')
  const storage = domain.ctx.get('orkestCoreStorage' as never) as unknown as { store: Journey['store'] }
  const LIVE = ['pending_start', 'handing_off', 'submitted', 'running']
  const liveIn = (roomId: string): readonly { dispatch_id: string; state: string }[] =>
    (storage.store.list('dispatches') as { dispatch_id: string; room_id: string; state: string }[]).filter(d => d.room_id === roomId && LIVE.includes(d.state))
  return {
    tasks, rooms, dispatch, projection, store: storage.store,
    async settleRoom(roomId) {
      // 支架里没有已验证的组合事实，派工停在「等待启动」：撤销它（与用户在会话里点「取消」同一入口），会话即无在飞、可转成任务。
      await waitFor(async () => {
        const live = liveIn(roomId)
        if (live.length === 0) return true
        for (const d of live) if (d.state === 'pending_start') await dispatch['cancelPendingStart']!({ dispatchId: d.dispatch_id })
        return undefined
      }, `会话 ${roomId} 的派工结算：${JSON.stringify(liveIn(roomId).map(d => d.state))}`)
    },
    setConfig(path, value) {
      // cordis 4.1.0：volatile 引用在解析后的 `effectiveConfig` 里，`fiber.config` 只是原始输入（F052 T020，试升级 N3）。
      let node: unknown = fiber.effectiveConfig
      for (const key of path) node = (node as Record<string, unknown> | undefined)?.[key]
      const write = node === undefined || node === null ? undefined : Object.getOwnPropertySymbols(node).find(s => typeof (node as Record<symbol, unknown>)[s] === 'function')
      assert.ok(write !== undefined && typeof (node as { get?: unknown }).get === 'function', `${path.join('.')} 不是 volatile 字段`)
      const writer = (node as Record<symbol, ((v: unknown) => void) | undefined>)[write]
      assert.ok(writer !== undefined)
      writer(value)
    },
    async close() {
      await domain.dispose()
      await tmp.cleanup()
      rmSync(home, { recursive: true, force: true })
      if (previousHome === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = previousHome
    },
  }
}
