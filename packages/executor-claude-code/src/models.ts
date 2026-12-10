/**
 * 模型目录查询（F003 T030 / BUG-20260929003 / F033 FR-016）：问 CLI 自己（stream-json `initialize` 应答，`/model` 的程序化等价物）。
 *
 * 结论分级（F033 D-023）：读到模型清单才 `catalog.state = verified`；超时 / 异常 / 解析不出一律 `unknown` + 原因——
 * 调用方只缓存 `verified` 结论（未知结论不进任何复用缓存）。进程经 runner（底层 `ctx.subprocess`），本文件没有 spawn。
 */

import type { CatalogState, ModelEfforts } from '@qiaozhi/orkest-contracts'
import type { LocalRunner, RunSpec } from '@qiaozhi/orkest-runner-local'

import { MODELS_QUERY_ARGS, MODELS_QUERY_REQUEST, MODELS_TIMEOUT_MS, parseInitializeModelEfforts, parseInitializeModels } from './account.ts'
import { withCrossSessionIsolation } from './isolation.ts'
import { parseInitializeModelLabels } from './model-labels.ts'

/** 一次模型查询的结论：模型与每模型可选深度，缓存与快照共用；`catalog` 是目录状态（离线时不查、为 `undefined`）。 */
export interface ModelCatalog {
  readonly models?: readonly string[]
  readonly efforts?: ModelEfforts
  /** BUG-20261206003：模型显示名与 CLI 默认模型（同一帧读出，读不出缺省）。 */
  readonly labels?: Readonly<Record<string, string>>
  readonly defaultModel?: string
  readonly catalog?: CatalogState
}

/**
 * 问 CLI 要模型目录；**绝不抛**——失败如实报 `unknown` + 原因。
 * @param runner - 本机运行时（`ctx.subprocess` seam）。
 * @param path - claude CLI 路径。
 */
export async function queryModelCatalog(runner: LocalRunner, path: string): Promise<ModelCatalog> {
  // 模型查询也是一个 -p 会话，存活期间同样可被投递（ADR-0012）：env 必须经跨会话隔离（静默失效 #14）。
  const spec: RunSpec = { argv: [path, ...MODELS_QUERY_ARGS], cwd: process.cwd(), env: withCrossSessionIsolation(), stdinLines: [MODELS_QUERY_REQUEST], timeoutMs: MODELS_TIMEOUT_MS }
  try {
    const result = await runner.run(spec)
    if (result.timedOut) return { catalog: { state: 'unknown', reason: `模型查询超时（${String(MODELS_TIMEOUT_MS)}ms）` } }
    const models = parseInitializeModels(result.lines)
    const efforts = parseInitializeModelEfforts(result.lines)
    if (models === undefined) {
      const stderr = result.stderr.trim().slice(0, 200)
      return { catalog: { state: 'unknown', reason: `模型查询没有读到模型清单（退出码 ${String(result.code)}${stderr === '' ? '' : `：${stderr}`}）` } }
    }
    const { labels, defaultModel } = parseInitializeModelLabels(result.lines)
    return {
      models, ...(efforts === undefined ? {} : { efforts }),
      ...(labels === undefined ? {} : { labels }), ...(defaultModel === undefined || !models.includes(defaultModel) ? {} : { defaultModel }),
      catalog: { state: 'verified' },
    }
  } catch (error) {
    return { catalog: { state: 'unknown', reason: `模型查询失败：${error instanceof Error ? error.message : String(error)}` } }
  }
}
