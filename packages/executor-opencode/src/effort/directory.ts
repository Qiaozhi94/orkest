/**
 * OpenCode 深度目录的协调（F040 FR-003–FR-006 / US-003 / US-004）：把缓存（`store.ts`）、读取（`catalog.ts`）与档案接起来。
 *
 * - 自动读：执行器探测后，当前主版本还没有缓存的模型在后台读一次（首次先补删上次留下的探测会话）；
 * - 会话回执：成员会话报出当前模型的 `thought_level` 可选值时更新缓存（FR-005）；
 * - 手动重读：`refresh(model?)`（单飞，IR-001）；
 * - 上报：`efforts(major, models)` 只给目录里还在的模型（缺键 = 未知、不猜）。
 */

import type { ModelEfforts, ModelEffortsRefresh } from '@qiaozhi/orkest-contracts'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import type { OpencodeMajor } from '../version.ts'
import { EffortCatalog } from './catalog.ts'
import type { ProbeLaunch } from './catalog.ts'
import { memoryEffortStore } from './store.ts'
import type { EffortStore } from './store.ts'

/** F040-CODE-008：自动读取失败后的冷却时长（按 `<主版本>:<模型>`；整轮失败同样冷却）。手动重新读取不受限。 */
export const EFFORT_AUTOREAD_COOLDOWN_MS = 10 * 60_000

/** 目录当下能读的对象（档案在线检测的结论）。 */
export interface EffortTarget {
  readonly major: OpencodeMajor
  readonly models: readonly string[]
  readonly launch: () => Promise<ProbeLaunch>
}

export class EffortDirectory {
  readonly #store: Promise<EffortStore>
  readonly #runner: Pick<LocalRunner, 'spawn' | 'run'>
  readonly #log: (message: string) => void
  #catalog: Promise<EffortCatalog> | undefined
  #cleaned = false
  readonly #now: () => number
  /** 自动读取失败的模型 → 冷却到期时刻。 */
  readonly #cooling = new Map<string, number>()

  constructor(options: { readonly runner: Pick<LocalRunner, 'spawn' | 'run'>; readonly store?: Promise<EffortStore>; readonly log?: (message: string) => void; readonly now?: () => number }) {
    this.#runner = options.runner
    this.#now = options.now ?? Date.now
    this.#log = options.log ?? (message => { process.stdout.write(`${message}\n`) })
    this.#store = (options.store ?? Promise.resolve(memoryEffortStore(this.#log))).catch(error => {
      this.#log(`[orkest] OpenCode 深度目录存储不可用，退回进程内缓存：${error instanceof Error ? error.message : String(error)}`)
      const fallback = memoryEffortStore(this.#log)
      return fallback
    })
  }

  /** 当前主版本、目录里还在的模型的档位。 */
  async efforts(major: OpencodeMajor, models: readonly string[] | undefined): Promise<ModelEfforts> {
    const all = (await this.#store).efforts(major)
    if (models === undefined) return all
    return Object.fromEntries(models.filter(model => Object.hasOwn(all, model)).map(model => [model, all[model]!]))
  }

  /** 探测后自动读缺的（后台；首次先补删残留的探测会话）。 */
  async autoRead(target: EffortTarget): Promise<ModelEffortsRefresh | undefined> {
    const store = await this.#store
    const catalog = await this.#catalogOf()
    if (!this.#cleaned) {
      this.#cleaned = true
      if (store.probeSessions().length > 0) await catalog.cleanup(await target.launch()).catch(error => { this.#log(`[orkest] OpenCode 深度探测会话补删失败：${String(error)}`) })
    }
    const now = this.#now()
    const missing = store.missing(target.major, target.models).filter(model => (this.#cooling.get(`${String(target.major)}:${model}`) ?? 0) <= now)
    if (missing.length === 0) return undefined
    const result = await catalog.read(target.launch, missing)
    // F040-CODE-008：读完仍缺的（单模型失败或整轮失败）进冷却，冷却期内每次 probe 不再为它们拉起探测进程。
    const stillMissing = new Set(store.missing(target.major, missing))
    for (const model of missing) if (stillMissing.has(model)) this.#cooling.set(`${String(target.major)}:${model}`, this.#now() + EFFORT_AUTOREAD_COOLDOWN_MS)
    return result
  }

  /** 手动重读（`model` 缺省 = 全部）；进行中的读取存在时返回它的结果。 */
  async refresh(target: EffortTarget, model?: string): Promise<ModelEffortsRefresh> {
    if (model !== undefined && !target.models.includes(model)) return { status: 'failed', read: 0, failed: 1, reason: `模型 ${model} 不在 OpenCode 当前的模型目录里` }
    return (await this.#catalogOf()).read(target.launch, model === undefined ? target.models : [model])
  }

  /** 成员会话回执更新（FR-005）。 */
  async fromSession(major: OpencodeMajor, model: string, values: readonly string[]): Promise<void> {
    await (await this.#store).put(major, model, values, 'session')
  }

  #catalogOf(): Promise<EffortCatalog> {
    this.#catalog ??= this.#store.then(store => new EffortCatalog({ runner: this.#runner, store, log: this.#log }))
    return this.#catalog
  }
}
