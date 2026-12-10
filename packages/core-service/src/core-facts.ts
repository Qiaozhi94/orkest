/**
 * F013 T015（`IR-002`、`FR-008`；design §4「coreFacts」；文档检视 F013-DOC-010 / 026）—— `orkestProjection.coreFacts()` 的数据。
 *
 * 轻量、不等组合探测：新建页取初始档位、设置「Orkest」行取版本与数据目录。**只供显示，不写任何记录**；默认档经
 * `defaultTierOf` 现读（#49 登记的第三处调用，见 `default-tier-registry.test.ts`）。
 *
 * - 数据位置取实际生效的配置，不从 profile 目录推（日用入口、e2e 各自用覆盖层指定，DOC-026）：
 *   存储根 = Loader 里 `storage-json` 行已解析的 `root`；实例锁 = `orkestInstanceLock.path`。读不到即 undefined。
 * - 构建信息：core-service 构建时写 `lib/build-info.json`（`scripts/write-build-info.mjs`）；读不到或形状不对写 `unknown`。
 */
import { readFileSync, realpathSync } from 'node:fs'

import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

export interface BuildInfo {
  readonly version: string
  readonly commit: string
}

export interface CoreFacts {
  /** 新建任务 / 新会话的默认审批档（只供显示；写入在服务端按请求是否带档决定）。 */
  readonly defaultApprovalTier: ApprovalTier
  /** 任务编号前缀。 */
  readonly keyPrefix: string
  /** 全局回退目录（配置 `workspace`，缺省 dsh 进程的当前目录；只读显示）。 */
  readonly workspace: string
  /** Core 记录所在的存储根（`storage-json` 行的 `root`）；读不到为 undefined。 */
  readonly dataRoot?: string
  /** Orkest 实例锁文件；没设锁（单测、旅程）为 undefined。 */
  readonly lockPath?: string
  /** F046 IR-001：dsh profile 目录（宿主 `profileContext.dir`，与 F043 草稿目录同源）；宿主没给为 undefined。 */
  readonly profileDir?: string
  readonly build: BuildInfo
}

export const UNKNOWN_BUILD: BuildInfo = { version: 'unknown', commit: 'unknown' }

/** 读构建信息；文件不在、不是 JSON、字段不是非空字符串都按 `unknown`（逐字段）。 */
export function readBuildInfo(file: URL | string): BuildInfo {
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(file, 'utf8')) } catch { return UNKNOWN_BUILD }
  const field = (key: 'version' | 'commit'): string => {
    const v = (parsed as Record<string, unknown> | null)?.[key]
    return typeof v === 'string' && v.trim() !== '' ? v : 'unknown'
  }
  return { version: field('version'), commit: field('commit') }
}

interface LoaderEntryLike {
  readonly options?: { readonly id?: unknown; readonly name?: unknown; readonly config?: unknown }
  /** cordis 4.1.0：`config` 是原始输入（`!!js` 表达式原样），解析后的值在 `effectiveConfig`；`entry.fiber` 是 thenable，只读属性、不得 await。 */
  readonly fiber?: { readonly effectiveConfig?: unknown }
}

const STORAGE_JSON_ID = 'storage-json'
const STORAGE_JSON_NAME = '@deepseek-ai/dsh-storage-json'

/**
 * Loader 里 `storage-json` 行实际生效的 `root`：先取该行已解析的配置（`fiber.effectiveConfig`，覆盖层与插值都已生效；
 * cordis 4.1.0 起 `fiber.config` 是原始输入，`!!js` 表达式不求值，F052 T020），没有再取行项原文；只认绝对路径字符串。Loader 不在、接口变了、行不在都返回 undefined（只影响显示）。
 */
export function storageRootOf(loader: unknown): string | undefined {
  try {
    const entries = (loader as { entries?: () => Iterable<LoaderEntryLike> } | undefined)?.entries?.()
    if (entries === undefined) return undefined
    for (const entry of entries) {
      const { id, name } = entry.options ?? {}
      if (id !== STORAGE_JSON_ID && name !== STORAGE_JSON_NAME) continue
      for (const config of [entry.fiber?.effectiveConfig, entry.options?.config]) {
        const root = (config as { root?: unknown } | null | undefined)?.root
        if (typeof root === 'string' && root.startsWith('/')) return root
      }
    }
  } catch { /* 只影响显示 */ }
  return undefined
}

export interface CoreFactsSources {
  readonly defaultApprovalTier: () => ApprovalTier
  readonly keyPrefix: () => string
  readonly workspace: string
  readonly dataRoot: () => string | undefined
  readonly lockPath: () => string | undefined
  /** F046 IR-001：可缺省（旧装配）；只认绝对路径。 */
  readonly profileDir?: () => string | undefined
  readonly build: () => BuildInfo
}

/** 每次调用现取（默认档、前缀可在设置里改）。 */
export function coreFactsOf(src: CoreFactsSources): CoreFacts {
  const dataRoot = src.dataRoot()
  const lockPath = src.lockPath()
  const profileDir = canonicalDir(src.profileDir?.())
  return {
    defaultApprovalTier: src.defaultApprovalTier(), keyPrefix: src.keyPrefix(), workspace: src.workspace,
    ...(dataRoot === undefined ? {} : { dataRoot }), ...(lockPath === undefined ? {} : { lockPath }),
    ...(profileDir === undefined ? {} : { profileDir }), build: src.build(),
  }
}

/** F046-CODE-005：dsh 按 realpath 存工作区路径，profileDir 也报 realpath（符号链接、macOS `/tmp`）；读不到 realpath 时原样，非绝对路径不报。 */
function canonicalDir(dir: string | undefined): string | undefined {
  if (typeof dir !== 'string' || !dir.startsWith('/')) return undefined
  try { return realpathSync(dir) } catch { return dir }
}
