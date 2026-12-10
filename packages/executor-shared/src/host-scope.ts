/**
 * BUG-20260929011 — agent 作用域必须用**宿主那份** `@deepseek-ai/dsh-scope` 铸造。
 *
 * `dsh-scope` 的作用域标记是模块内的 `Symbol("dsh.scope")`：两份模块实例就是两个不同的 Symbol。Orkest 的包经
 * `link:` 装进 profile，Node 按真实路径从 Orkest 仓库的 node_modules 解析到一份自带副本（peer 也会被 pnpm 装上），
 * 宿主（system-prompt、tools、agents 的事件路由）读不到它打的标记——每个 Orkest agent 在宿主眼里都没有作用域：
 * dsh 插件经 `agent.ctx` 按 agent 登记的提示片段、工具、监听器全落到全局层。第二个成员一登记就撞名
 * （`prompt section "context:file-reference" is already registered`），重启后的接管随之失败、换新会话。
 *
 * 宿主没有暴露作用域服务，只能从宿主的核心包解析到它用的那份：dsh 进程入口 → `@deepseek-ai/dsh-agent`（宿主的
 * agent 注册表，事件按它的作用域路由）→ 它依赖的 `@deepseek-ai/dsh-scope`。解析不到（单测、非 dsh 进程）时退回
 * 自带副本，并把原因交给调用方写日志，不静默。
 * @module @qiaozhi/orkest-executor-shared/host-scope
 */
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'

import * as bundled from '@deepseek-ai/dsh-scope'

/** 本层用到的 `dsh-scope` 成员。 */
export type ScopeModule = Pick<typeof bundled, 'createScope' | 'scopeOf'>

/** 解析结论：`host` = 宿主那份；`bundled` = 自带副本（按 agent 登记的东西会落到宿主的全局层）。 */
export interface HostScope {
  readonly module: ScopeModule
  readonly source: 'host' | 'bundled'
  /** `host` 时是模块真实路径，`bundled` 时是解析失败的原因。 */
  readonly detail: string
}

/**
 * 从 dsh 进程入口解析宿主的 `dsh-scope`。
 * @param entry - dsh 进程入口脚本（`process.argv[1]`，即 `apps/cli/lib/bin.js` 或安装后的同名入口）。
 * @returns 解析结论；失败时退回自带副本并给出原因。
 */
export function resolveHostScope(entry: string | undefined): HostScope {
  try {
    if (entry === undefined) throw new Error('进程入口未知（process.argv[1] 为空）')
    const agentPackage = createRequire(realpathSync(entry)).resolve('@deepseek-ai/dsh-agent/package.json')
    const fromAgent = createRequire(agentPackage)
    const path = realpathSync(fromAgent.resolve('@deepseek-ai/dsh-scope'))
    // dsh-scope 是 ESM：require(esm) 与宿主的 import 共用同一份模块记录（Node ≥ 22.12）。
    const module = fromAgent('@deepseek-ai/dsh-scope') as Partial<ScopeModule>
    if (typeof module.createScope !== 'function' || typeof module.scopeOf !== 'function') {
      throw new Error(`${path} 不是 dsh-scope（缺 createScope / scopeOf）`)
    }
    return { module: module as ScopeModule, source: 'host', detail: path }
  } catch (error) {
    return { module: bundled, source: 'bundled', detail: error instanceof Error ? error.message : String(error) }
  }
}

let cached: HostScope | undefined

/** 本进程的宿主作用域模块（首次调用时解析并缓存）。 */
export function hostScope(): HostScope {
  return cached ??= resolveHostScope(process.argv[1])
}
