/**
 * F042 T011（`FR-003`）—— 目录选择的「最近目录」：本浏览器在三个入口里**提交成功**（项目建成、参考仓加上、主目录改好）的目录，
 * 按时间倒序、最多 {@link RECENT_DIRS_MAX} 条，存在浏览器本地、按实例分键；读写失败一律当作空（隐私窗口、存储被禁、内容损坏）。
 * 排除按入口区分：新建项目与改主目录排除已被未归档项目占作主目录的目录；添加参考仓只排除本项目已有的主目录与参考仓。
 * 打开时逐条经 `inspectProjectDir`（带当前入口）复核，失效或冲突的置灰写原因（{@link recentVerdictOf}）。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-recent-dirs
 */
import type { ProjectDirInspection, ProjectView } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../../data/api.ts'
import type { OrRejection } from '../../data/api.ts'
import { dirReasonOf } from './project-new-model.ts'

export const RECENT_DIRS_MAX = 8

/** 目录选择的入口（与 `inspectProjectDir` 的 `entry` 同值）。 */
export type DirPickerEntry = 'create' | 'add_repo' | 'set_primary'

/** 存取面（生产：`window.localStorage`；测试可替换）。 */
export interface RecentDirsStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface RecentDirsScope {
  readonly storage: RecentDirsStorage | undefined
  /** 实例标识（生产：页面的 host，即这个 dsh 实例）。 */
  readonly instance: string
}

export const recentDirsKey = (instance: string): string => `orkest.project.recentDirs.v1:${instance}`

function defaultScope(): RecentDirsScope {
  let storage: RecentDirsStorage | undefined
  try { storage = globalThis.localStorage ?? undefined } catch { storage = undefined }
  let instance = 'local'
  try { instance = globalThis.location?.host || 'local' } catch { /* 取不到按本机 */ }
  return { storage, instance }
}

/** 最近目录（越近越前）；读不到 / 不是字符串数组 → 空表。 */
export function readRecentDirs(scope: RecentDirsScope = defaultScope()): string[] {
  try {
    const raw = scope.storage?.getItem(recentDirsKey(scope.instance))
    if (raw === null || raw === undefined) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, RECENT_DIRS_MAX) : []
  } catch {
    return []
  }
}

/** 提交成功后记一笔（移到最前、去重、保留 {@link RECENT_DIRS_MAX} 条）；写失败忽略。 */
export function recordRecentDir(path: string, scope: RecentDirsScope = defaultScope()): void {
  try {
    const next = [path, ...readRecentDirs(scope).filter(p => p !== path)].slice(0, RECENT_DIRS_MAX)
    scope.storage?.setItem(recentDirsKey(scope.instance), JSON.stringify(next))
  } catch {
    // 只是便利：存不下就不列。
  }
}

/** 按入口排除后的候选（保持时间顺序）。 */
export function recentCandidatesOf(entry: DirPickerEntry, recent: readonly string[], projects: readonly ProjectView[], projectId?: string): string[] {
  const excluded = new Set<string>()
  if (entry === 'add_repo') {
    const mine = projects.find(p => p.project_id === projectId)
    if (mine?.primary !== undefined) excluded.add(mine.primary.resolved_path)
    for (const r of mine?.references ?? []) excluded.add(r.resolved_path)
  } else {
    for (const p of projects) if (p.state !== 'archived' && p.primary !== undefined) excluded.add(p.primary.resolved_path)
  }
  return recent.filter(p => !excluded.has(p))
}

export type RecentVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/** 复核结果 → 能不能选；不能选时的原因是给人看的短句（不含内部码）。 */
export function recentVerdictOf(result: OrRejection<ProjectDirInspection>): RecentVerdict {
  if (isRejection(result)) return { ok: false, reason: dirReasonOf(result.code, result.message).short }
  if (result.in_use_by !== undefined) return { ok: false, reason: `已是项目「${result.in_use_by.title}」的代码目录` }
  return { ok: true }
}
