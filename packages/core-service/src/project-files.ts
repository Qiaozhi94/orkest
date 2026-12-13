/**
 * F012 T007（`FR-010`、`IR-003`、`NFR-001` / `NFR-003`）—— 项目文件的只读接口。
 *
 * dsh 的 `workspace-files` 以 session 为作用域，没派工过的项目没有会话，所以自建（design §0）。页面给的路径不可信：
 * - 只接受相对根的路径；任一段是 `..` 或 `.git` 就拒（`.git/config` 的远端地址里可能有 token），真实路径再按相对根复核一遍；
 * - 根的真实路径必须仍等于记录：主目录路径被换成指向别处的链接时不跟着读；
 * - 读盘经 `openVerifiedFile`（#32），挡住校验与打开之间的替换；列目录同理：先打开目录、经 `/proc/self/fd` 复核真实路径，
 *   再按 fd 读（F012-CODE-010：按字符串路径 `readdir` 时，中间一级在复核之后被换成链接就会列出根外的文件名）。
 * 信任边界与 dsh 文件树相同（本机、带 token 的页面），`.env` 等不额外脱敏（design §9）。
 */
import { constants } from 'node:fs'
import type { Dirent, Stats } from 'node:fs'
import { lstat, open, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { Rejection } from './dispatch-types.ts'
import { inside, openVerifiedFile } from './guarded-read.ts'
import { relinkedTargetOf } from './project-paths.ts'
import { reject } from './rejection.ts'

export const MAX_PROJECT_DIR_ENTRIES = 2000
export const MAX_PROJECT_FILE_BYTES = 1024 * 1024

export type ProjectEntryKind = 'directory' | 'file' | 'symlink' | 'other'
/** 符号链接指向哪：根内文件可预览；根内目录不展开（防环）；`outside` 含指向 `.git` 的。只取真实路径，不读内容。 */
export type ProjectLinkTarget = 'file' | 'directory' | 'outside' | 'broken'

export interface ProjectDirEntry {
  readonly name: string
  /** 相对根的 POSIX 路径。 */
  readonly path: string
  readonly kind: ProjectEntryKind
  readonly link?: ProjectLinkTarget
}

export interface ProjectDirListing { readonly path: string; readonly entries: readonly ProjectDirEntry[]; readonly truncated: boolean }
export interface ProjectFileContent { readonly path: string; readonly content: string; readonly size: number }

export interface ProjectFilesInput { readonly projectId: string; readonly repoId: string; readonly path: string }

const isRejection = (v: unknown): v is Rejection => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
const OUTSIDE = (): Rejection => reject('path_outside_root', '这个路径不在项目目录内，或不提供查看')
const NOT_FOUND = (path: string): Rejection => reject('path_not_found', `找不到：${path}`)
const TOO_LARGE = (): Rejection => reject('too_large', `文件超过 ${String(MAX_PROJECT_FILE_BYTES / 1024 / 1024)} MiB，不能预览`)
const isBlockedSegment = (segment: string): boolean => segment === '..' || segment.toLowerCase() === '.git'
/** 真实路径相对根的部分有没有 `.git` 段（根本身的路径带 `.git` 不算）。 */
const touchesGit = (rootReal: string, real: string): boolean => relative(rootReal, real).split(sep).some(s => s.toLowerCase() === '.git')

function segmentsOf(path: unknown): readonly string[] | Rejection {
  if (typeof path !== 'string') return reject('invalid_input', 'path 必须是字符串')
  if (path.includes('\0') || path.startsWith('/') || path.startsWith('\\')) return OUTSIDE()
  const segments = path.split(/[/\\]/u).filter(s => s !== '' && s !== '.')
  return segments.some(isBlockedSegment) ? OUTSIDE() : segments
}

export class ProjectFiles {
  readonly #store: Pick<CoreStore, 'get'>
  readonly #beforeOpen: (() => Promise<void>) | undefined

  /** @param deps.beforeOpen - 只给测试：在校验与打开之间制造替换。 */
  constructor(deps: { readonly store: Pick<CoreStore, 'get'>; readonly beforeOpen?: () => Promise<void> }) {
    this.#store = deps.store
    this.#beforeOpen = deps.beforeOpen
  }

  async listDir(input: ProjectFilesInput): Promise<ProjectDirListing | Rejection> {
    const root = await this.#rootOf(input)
    if (isRejection(root)) return root
    const segments = segmentsOf(input.path)
    if (isRejection(segments)) return segments
    const shown = segments.join('/')
    const absolute = join(root, ...segments)
    try {
      // 指向目录的符号链接不展开（防环）：要列的路径本身不能是链接；中间一级是链接时真实路径会变，下面拦。
      if ((await lstat(absolute)).isSymbolicLink()) return (await this.#linkTarget(root, absolute)) === 'outside' ? OUTSIDE() : NOT_FOUND(shown)
      const real = await realpath(absolute)
      if (!inside(root, real) || touchesGit(root, real)) return OUTSIDE()
      if (!(await stat(real)).isDirectory()) return NOT_FOUND(shown)
      await this.#beforeOpen?.()
      const listed = await this.#readDirVerified(root, real)
      if (isRejection(listed)) return listed.code === 'path_not_found' ? NOT_FOUND(shown) : listed
      const { opened, all } = listed
      const dirents = all.filter(d => d.name.toLowerCase() !== '.git')
      const rank = (d: { isDirectory(): boolean }): number => (d.isDirectory() ? 0 : 1)
      const kept = dirents.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, MAX_PROJECT_DIR_ENTRIES)
      const entries = await Promise.all(kept.map(async (d): Promise<ProjectDirEntry> => {
        const path = shown === '' ? d.name : `${shown}/${d.name}`
        if (d.isSymbolicLink()) return { name: d.name, path, kind: 'symlink', link: await this.#linkTarget(root, join(opened, d.name)) }
        return { name: d.name, path, kind: d.isDirectory() ? 'directory' : d.isFile() ? 'file' : 'other' }
      }))
      return { path: shown, entries, truncated: dirents.length > MAX_PROJECT_DIR_ENTRIES }
    } catch {
      return NOT_FOUND(shown)
    }
  }

  /** F042：项目根的真实路径（与文件接口同一判定：记录的路径仍是真实路径），供只读 git 读取复用。 */
  rootOf(input: Pick<ProjectFilesInput, 'projectId' | 'repoId'>): Promise<string | Rejection> {
    return this.#rootOf(input)
  }

  /**
   * F042（`IR-003`）：文件接口同一白名单，只解析、不读内容——相对根、无 `..` / `.git` 段、真实路径在根内且不碰 `.git`、
   * 是普通文件、大小不超预览上限。`path` 是真实路径相对根的 POSIX 路径（预览读的就是它）。
   */
  async resolveFile(input: ProjectFilesInput): Promise<{ readonly root: string; readonly path: string; readonly size: number } | Rejection> {
    const located = await this.#locateFile(input)
    if (isRejection(located)) return located
    if (located.lst.size > MAX_PROJECT_FILE_BYTES) return TOO_LARGE()
    return { root: located.root, path: relative(located.root, located.real).split(sep).join('/'), size: located.lst.size }
  }

  async readFile(input: ProjectFilesInput): Promise<ProjectFileContent | Rejection> {
    const located = await this.#locateFile(input)
    if (isRejection(located)) return located
    const { root, real, lst, shown } = located
    await this.#beforeOpen?.()
    const opened = await openVerifiedFile(root, real, lst, MAX_PROJECT_FILE_BYTES)
    if (!opened.ok) {
      if (opened.rejected === 'too_large') return TOO_LARGE()
      return opened.rejected === 'unreadable' ? NOT_FOUND(shown) : OUTSIDE()
    }
    try {
      if (touchesGit(root, opened.realPath)) return OUTSIDE()
      const buffer = await opened.handle.readFile()
      if (buffer.subarray(0, 8192).includes(0)) return reject('binary', '二进制文件，不能预览')
      try {
        return { path: shown, content: new TextDecoder('utf-8', { fatal: true }).decode(buffer), size: buffer.length }
      } catch {
        return reject('binary', '不是 UTF-8 文本，不能预览')
      }
    } finally {
      await opened.handle.close().catch(() => undefined)
    }
  }

  /**
   * 打开目录（`O_DIRECTORY | O_NOFOLLOW`，最后一级是链接即失败），经 fd 的真实路径复核仍在根内、不碰 `.git`，再按 fd 读目录项。
   * `/proc/self/fd` 不可用时 fail closed（与 `openVerifiedFile` 同口径）。
   */
  async #readDirVerified(root: string, real: string): Promise<{ readonly opened: string; readonly all: readonly Dirent[] } | Rejection> {
    let handle: Awaited<ReturnType<typeof open>>
    try {
      handle = await open(real, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    } catch {
      return reject('path_not_found', '')
    }
    try {
      const via = `/proc/self/fd/${String(handle.fd)}`
      const opened = await readlink(via).catch(() => undefined)
      if (opened === undefined || !inside(root, opened) || touchesGit(root, opened)) return OUTSIDE()
      return { opened, all: await readdir(via, { withFileTypes: true }) }
    } finally {
      await handle.close().catch(() => undefined)
    }
  }

  /** 读文件与 `resolveFile` 共用的定位：根、白名单、真实路径在根内且不碰 `.git`、是普通文件。 */
  async #locateFile(input: ProjectFilesInput): Promise<{ readonly root: string; readonly real: string; readonly lst: Stats; readonly shown: string } | Rejection> {
    const root = await this.#rootOf(input)
    if (isRejection(root)) return root
    const segments = segmentsOf(input.path)
    if (isRejection(segments)) return segments
    const shown = segments.join('/')
    let real: string
    try {
      real = await realpath(join(root, ...segments))
    } catch {
      // 断链、不存在：不说明指向哪。
      return NOT_FOUND(shown)
    }
    if (!inside(root, real) || touchesGit(root, real)) return OUTSIDE()
    const lst = await lstat(real).catch(() => undefined)
    if (lst === undefined || !lst.isFile()) return NOT_FOUND(shown)
    return { root, real, lst, shown }
  }

  /** 根的真实路径：必须仍等于记录，否则（被移走、被换成指向别处的链接）不可用。 */
  async #rootOf(input: Pick<ProjectFilesInput, 'projectId' | 'repoId'>): Promise<string | Rejection> {
    const project = this.#store.get('projects', input.projectId)
    if (project === undefined || project.deleted_at !== undefined) return reject('project_not_found', '项目不存在或已删除')
    const repo = this.#store.get('repo_refs', input.repoId)
    if (repo === undefined || repo.project_id !== input.projectId || repo.removed_at !== undefined) return reject('repo_not_found', '代码仓不存在')
    const real = await realpath(repo.resolved_path).catch(() => undefined)
    if (real === repo.resolved_path) return real
    // BUG-20261202002：路径还在、只是经链接指到了别处——照旧不跟着读，但写明现在指向哪、去哪改。
    const relinkedTo = await relinkedTargetOf(repo.resolved_path)
    if (relinkedTo === undefined) return reject('root_unavailable', `目录不可访问：${repo.resolved_path}`)
    const fix = repo.role === 'primary' ? '到「设置 › 代码仓」把主目录改用真实路径' : '到「设置 › 代码仓」移除它，再按真实路径加回来'
    return reject('root_unavailable', `记录的目录 ${repo.resolved_path} 现在经符号链接指向 ${relinkedTo}，没有跟着读。确认是同一个目录后，${fix}。`)
  }

  async #linkTarget(root: string, link: string): Promise<ProjectLinkTarget> {
    const real = await realpath(link).catch(() => undefined)
    if (real === undefined) return 'broken'
    if (!inside(root, real) || touchesGit(root, real)) return 'outside'
    return (await stat(real).catch(() => undefined))?.isDirectory() === true ? 'directory' : 'file'
  }
}
