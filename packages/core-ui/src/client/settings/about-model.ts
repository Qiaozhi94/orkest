/**
 * F013 T023（`FR-008`、`AC-008`；design §2 / §6「Orkest 行」）—— dsh 设置常规页里的「Orkest」一行：版本与提交、Core 状态、数据目录，
 * 一个「复制」按钮。版本与数据目录取 `coreFacts()`，Core 状态取现有 readiness（就绪 / 等待依赖 / 不可用）。常驻（不按命名空间注册）。
 * 只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/settings/about-model
 */
import type { CoreFacts } from '@qiaozhi/orkest-core-service/types'

import { diagnosisLines } from '../core-readiness.ts'
import type { CoreReadinessState } from '../core-readiness.ts'

export const ABOUT_ITEM = { id: 'orkest-about', order: 101 } as const

export const ABOUT_COPY = {
  title: 'Orkest',
  core: 'Core 状态',
  dataRoot: '数据目录',
  lockPath: '实例锁',
  copy: '复制',
  copied: '已复制',
  notReady: 'Core 未就绪，暂时读不到',
  ready: '就绪',
  checking: '检查中…',
  waiting: '等待依赖',
  unavailable: '不可用',
  unknownDir: '读不到',
} as const

export type FactsState = { readonly status: 'loading' } | { readonly status: 'error' } | { readonly status: 'ready'; readonly facts: CoreFacts }

export interface AboutView {
  readonly version: string
  readonly core: { readonly state: 'checking' | 'ready' | 'waiting' | 'unavailable'; readonly text: string; readonly details: readonly string[] }
  readonly dataRoot: string
  readonly lockPath?: string
  /** 「复制」按钮写进剪贴板的全文（贴进 issue 用）。 */
  readonly copyText: string
}

/** Core 状态：就绪；等待依赖（Core 行自己在等）→ 列出也在等的依赖行；其它不可用 → 诊断条目。 */
export function coreStatusOf(readiness: CoreReadinessState): AboutView['core'] {
  if (readiness.status === 'checking') return { state: 'checking', text: ABOUT_COPY.checking, details: [] }
  if (readiness.status === 'ready') return { state: 'ready', text: ABOUT_COPY.ready, details: [] }
  const d = readiness.diagnosis
  if (d.core === 'pending') {
    const waiting = d.missing.filter(m => m.problem === 'pending').map(m => m.moduleName)
    return { state: 'waiting', text: ABOUT_COPY.waiting, details: waiting.length > 0 ? waiting : diagnosisLines(d) }
  }
  return { state: 'unavailable', text: ABOUT_COPY.unavailable, details: diagnosisLines(d) }
}

export function aboutOf(facts: FactsState, readiness: CoreReadinessState): AboutView {
  const core = coreStatusOf(readiness)
  const f = facts.status === 'ready' ? facts.facts : undefined
  const version = f === undefined ? `${ABOUT_COPY.title}（${ABOUT_COPY.notReady}）` : `${ABOUT_COPY.title} ${f.build.version}（${f.build.commit}）`
  const dataRoot = f === undefined ? ABOUT_COPY.notReady : f.dataRoot ?? ABOUT_COPY.unknownDir
  const lines = [
    version,
    `${ABOUT_COPY.core}：${core.text}${core.details.length > 0 ? `（${core.details.join('；')}）` : ''}`,
    `${ABOUT_COPY.dataRoot}：${dataRoot}`,
    ...(f?.lockPath === undefined ? [] : [`${ABOUT_COPY.lockPath}：${f.lockPath}`]),
  ]
  return { version, core, dataRoot, ...(f?.lockPath === undefined ? {} : { lockPath: f.lockPath }), copyText: lines.join('\n') }
}
