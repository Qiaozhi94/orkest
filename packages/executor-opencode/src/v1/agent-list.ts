/**
 * OpenCode 1.x 的 `agent list --pure`（F007 FR-004；F040 起从 `profile.ts` 拆出）：拉起前取 agent 名与 mode、带注入的规则表核验，
 * 以及执行器级 `approvals_active`（在 Orkest 自有临时目录里跑，只作呈现）。2.x 没有 `agent` 子命令，见 `v2/launch.ts`。
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { CliDetection } from '@qiaozhi/orkest-cli-detection'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import { summarizeApprovals } from '../criterion.ts'
import type { ApprovalsSummary } from '../criterion.ts'
import { withMemberIsolation } from '../isolation.ts'
import { CONFIG_CONTENT_ENV, buildInjection, mergeConfigContent, parseAgentList } from '../permission-config.ts'
import type { ListedAgent } from '../permission-config.ts'

export const AGENT_LIST_ARGS_V1 = ['agent', 'list', '--pure'] as const
export const AGENT_LIST_TIMEOUT_MS = 60_000
/** 执行器级审批探测（两次 `agent list`）的缓存时长；只作呈现，每次执行另有核验。 */
export const APPROVALS_CACHE_MS = 60_000/**
 * BUG-20261021001：`agent list` 输出大（用户 agent / 规则多时几百 KB）、读端一时跟不上时，1.x 退出前不等管道写完，尾部丢失
 * （1.18.35 实测：372 KB 的输出，读端先等 2 s 只收到 41 KB；直接写文件或读端即读都完整）。输出解析不出即视为读不全，
 * 重读一次再判（只读命令，重跑无副作用）；超时 / 非零退出不重读。重读用尽仍不全照旧 fail closed。
 */
export const AGENT_LIST_ATTEMPTS = 3

export class V1AgentList {
  readonly #o: { readonly runner: LocalRunner; readonly tempRoot?: string; readonly now: () => number }
  #cache: { readonly key: string; readonly at: number; readonly summary: ApprovalsSummary } | undefined

  constructor(options: { readonly runner: LocalRunner; readonly tempRoot?: string; readonly now: () => number }) {
    this.#o = options
  }

  /** 执行器级探测的缓存：键含载体、版本与环境里的配置内容（后者变了注入结果就变）；探测失败不缓存。 */
  async approvalsOf(detection: CliDetection): Promise<ApprovalsSummary> {
    const key = `${detection.path ?? ''}@${detection.version ?? ''}#${process.env[CONFIG_CONTENT_ENV] ?? ''}`
    const cached = this.#cache
    if (cached !== undefined && cached.key === key && this.#o.now() - cached.at < APPROVALS_CACHE_MS) return cached.summary
    const summary = await this.#probe(detection.path as string)
    this.#cache = summary.failed === true ? undefined : { key, at: this.#o.now(), summary }
    return summary
  }

  /** 执行器级探测：此时没有工作目录，在 Orkest 自有临时目录里以同样的注入跑 agent list（只作呈现）。 */
  async #probe(binary: string): Promise<ApprovalsSummary> {
    let dir: string | undefined
    try {
      dir = await mkdtemp(join(this.#o.tempRoot ?? tmpdir(), 'orkest-opencode-probe-'))
      const base = await this.list(binary, dir, withMemberIsolation(undefined))
      const content = mergeConfigContent(process.env[CONFIG_CONTENT_ENV], buildInjection(base))
      return summarizeApprovals(await this.list(binary, dir, withMemberIsolation(undefined, { [CONFIG_CONTENT_ENV]: content })))
    } catch (error) {
      return { active: false, failed: true, reason: `审批探测失败（按 false 处理）：${error instanceof Error ? error.message : String(error)}` }
    } finally {
      if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async list(binary: string, cwd: string, env: Readonly<Record<string, string>>): Promise<ListedAgent[]> {
    let incomplete = ''
    for (let attempt = 1; attempt <= AGENT_LIST_ATTEMPTS; attempt++) {
      const result = await this.#o.runner.run({ argv: [binary, ...AGENT_LIST_ARGS_V1], cwd, env, timeoutMs: AGENT_LIST_TIMEOUT_MS, maxLines: 500_000 })
      if (result.timedOut) throw new Error(`opencode agent list 超过 ${String(AGENT_LIST_TIMEOUT_MS)}ms`)
      if (result.truncated) throw new Error('opencode agent list 的输出被截断：拿不到完整规则表')
      if (result.code !== 0) throw new Error(`opencode agent list 以退出码 ${String(result.code)} 结束：${result.stderr.trim().slice(0, 500)}`)
      try {
        return parseAgentList(result.lines.join('\n'))
      } catch (error) {
        incomplete = error instanceof Error ? error.message : String(error)
      }
    }
    throw new Error(`${incomplete}（连读 ${String(AGENT_LIST_ATTEMPTS)} 次都不完整：OpenCode 1.x 在读端一时跟不上时会丢掉退出前没写出的输出）`)
  }

  /** 拉起路径上的 agent list：失败即 protocol（fail closed，不在拿不到规则时拉起成员）。 */
  async listOrFail(binary: string, cwd: string, env: Readonly<Record<string, string>>): Promise<ListedAgent[]> {
    try {
      return await this.list(binary, cwd, env)
    } catch (error) {
      throw new ExecutorServiceError({ code: 'protocol', message: `无法取得 OpenCode 的生效权限规则，拒绝拉起成员：${error instanceof Error ? error.message : String(error)}` })
    }
  }
}
