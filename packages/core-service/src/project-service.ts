/**
 * F012 T005（`FR-001` / `FR-002` / `FR-003`、`IR-001` / `IR-006`）—— Project、RepoRef 的唯一写者，写入只经 `CoreStore.put`（#11）。
 *
 * - **路径校验在队列外**（`queue.ts`：耗时外部调用不进队列，挂死的网络盘不能堵住所有写入），结果带进队列再判重。
 * - **幂等**：项目 id 由幂等键与创建参数派生，同键异参 id 不同，幂等记录比对即冲突；比的是创建时的值，之后改名、改主目录不影响原请求重试。
 * - **改主目录**：获取顺序固定为「派工队列 → 项目队列」，锁定判定在派工队列内，排在前面的首派看得到（design §5「并发」）。
 *   `Task.project_id` 不归这里写（系统设计 §6.1：`TaskService` 唯一写 Task）。
 */
import { isProjectIcon, primaryRepoIdOf, projectCreationIdsOf, projectWorkspaceLocked, referenceRepoIdOf } from '@qiaozhi/orkest-core-domain'
import type { Project, RepoRef } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { Rejection } from './dispatch-types.ts'
import { defaultPathEnv, directoryAvailable, directoryFactsOf, directoryGone, relinkedTargetOf, resolveRepoPath, runtimeHostOf } from './project-paths.ts'
import type { DirectoryFacts, PathEnv, RuntimeHost } from './project-paths.ts'
import { SerialQueue } from './queue.ts'
import { reject } from './rejection.ts'
import { putIfAbsent } from './room-writer.ts'
import { serializeTaskKey } from './task-writes.ts'

export interface ProjectServiceDeps {
  readonly store: CoreStore
  readonly now: () => string
  /** 派工的串行队列（`DispatchService.lifecycleHost.inQueue`）：`pending_start` 在其内写入，锁定判定要与它排序。 */
  readonly inDispatchQueue: <T>(task: () => Promise<T>) => Promise<T>
  /** F042：路径规整的环境（WSL 发行版、主目录）；缺省取本进程的（启动时取一次）。测试注入。 */
  readonly pathEnv?: PathEnv
  /** BUG-20261201001：运行时所在机器的事实；缺省现读本进程的（主机名、WSL、`/proc/mounts`）。测试注入。 */
  readonly runtimeHost?: () => RuntimeHost
}

/** F042 IR-002：只读检查是替哪个入口查的（缺省 `create`，向后兼容）。 */
export type ProjectDirCheckEntry = 'create' | 'add_repo' | 'set_primary'
const DIR_ENTRIES: ReadonlySet<string> = new Set<ProjectDirCheckEntry>(['create', 'add_repo', 'set_primary'])
export interface InspectProjectDirInput {
  readonly path: string
  readonly entry?: ProjectDirCheckEntry
  /** `add_repo` / `set_primary` 必填。 */
  readonly projectId?: string
}

export type ProjectView = Project & { readonly primary?: RepoRef; readonly references: readonly RepoRef[] }
/**
 * 代码仓视图。`primary_locked` 只在主目录行上、且项目下已有任务锁定时为 true（与 `setPrimaryRepo` 同一谓词，F012-CODE-001）：
 * 界面据此分三态——可改 / 锁定并写原因 / 目录已不存在时可改并先提示换会话。
 */
/** BUG-20261109002：新建项目选中目录即检查的结果（只读，不写记录）。 */
export type ProjectDirInspection = DirectoryFacts & {
  /** 解析软链后的真实路径（项目会存这个）。 */
  readonly resolved_path: string
  /** 用户给的路径的目录名（名称输入框的缺省值）。 */
  readonly name: string
  /** 已是这个未归档项目的主目录：新建会被拒。 */
  readonly in_use_by?: { readonly project_id: string; readonly title: string }
}
/**
 * `relinked_to`（BUG-20261202002）：记录的路径还能当目录用、但真实路径不是它（换机器后经符号链接指到别处）时写出真实路径；
 * 主目录锁定时，改主目录只放行到这一条（`#setPrimaryVerdict`）。
 */
export type ProjectRepoView = RepoRef & { readonly status: 'available' | 'missing'; readonly project_title: string; readonly project_state: Project['state']; readonly primary_locked?: true; readonly relinked_to?: string }

type PrimaryCheck = { readonly path: string | undefined; readonly gone: boolean; readonly relinkedTo?: string }

const isRejection = (v: unknown): v is Rejection => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
const trimmedOrUndefined = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined)
const ICON_INVALID = '项目图标须是单个 emoji'

export class ProjectService {
  readonly #deps: ProjectServiceDeps
  readonly #queue = new SerialQueue()

  constructor(deps: ProjectServiceDeps) {
    this.#deps = deps
  }

  listProjects(input: { readonly includeArchived?: boolean }): Promise<readonly ProjectView[]> {
    const rows = this.#deps.store.list('projects').filter(p => p.deleted_at === undefined && (input.includeArchived === true || p.state === 'active'))
    return Promise.resolve([...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.project_id.localeCompare(b.project_id)).map(p => this.#viewOf(p)))
  }

  /** F042 IR-004 / DR-003：`icon` 可选、不进幂等派生——同键重试只换图标返回已建项目，图标以首次为准。 */
  async createProject(input: { readonly title?: string; readonly description?: string; readonly icon?: string; readonly path: string; readonly idempotencyKey: string }): Promise<ProjectView | Rejection> {
    if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey === '') return reject('invalid_input', '缺少幂等键')
    const icon = input.icon ?? undefined
    if (icon !== undefined && !isProjectIcon(icon)) return reject('invalid_input', ICON_INVALID)
    const resolved = await resolveRepoPath(input.path, this.#pathEnv)
    if (isRejection(resolved)) return resolved
    const title = trimmedOrUndefined(input.title) ?? resolved.name
    const description = trimmedOrUndefined(input.description)
    return this.#queue.run(async () => {
      const { store, now } = this.#deps
      const ids = projectCreationIdsOf(input.idempotencyKey, { title, ...(description === undefined ? {} : { description }), path: resolved.real })
      const done = store.get('idempotency', ids.idempotency_key)
      if (done !== undefined) {
        const existing = store.get('projects', done.object_id)
        if (done.object_id !== ids.project_id || existing === undefined) return reject('idempotency_conflict', '这个新建请求已用于另一个项目')
        if (existing.deleted_at !== undefined) return reject('project_not_found', '该请求创建的项目已删除，请使用新的请求')
        return this.#viewOf(existing)
      }
      const taken = this.#activeOwnerOf(resolved.real, ids.project_id)
      if (taken !== undefined) return reject('primary_in_use', `这个目录已是项目「${taken.title}」的主目录`)
      const at = now()
      const repoId = primaryRepoIdOf(ids.project_id)
      await putIfAbsent(store, 'repo_refs', repoId, { repo_id: repoId, project_id: ids.project_id, role: 'primary', resolved_path: resolved.real, display_name: resolved.name, created_at: at, updated_at: at })
      const project = await putIfAbsent(store, 'projects', ids.project_id, { project_id: ids.project_id, title, ...(description === undefined ? {} : { description }), ...(icon === undefined ? {} : { icon }), state: 'active', created_at: at, updated_at: at })
      await putIfAbsent(store, 'idempotency', ids.idempotency_key, { idempotency_key: ids.idempotency_key, kind: 'create_project', object_id: ids.project_id, created_at: at })
      return this.#viewOf(project)
    })
  }

  /**
   * BUG-20261109002：只读检查，校验口径同写入口；不进队列（耗时的文件系统调用不堵写入）、不写记录。
   * F042 IR-002：`entry` 缺省 `create`（照旧以 `in_use_by` 报主目录占用，不算拒绝）；`add_repo` / `set_primary` 须带
   * `projectId`，冲突与对应写入口共用同一段判定（`#addRepoVerdict` / `#setPrimaryVerdict`），以写入口同码拒绝。
   */
  async inspectProjectDir(input: InspectProjectDirInput): Promise<ProjectDirInspection | Rejection> {
    const entry = input.entry ?? 'create'
    if (!DIR_ENTRIES.has(entry)) return reject('invalid_input', `不认识的检查入口：${String(entry)}`)
    const projectId = trimmedOrUndefined(input.projectId)
    if (entry !== 'create' && projectId === undefined) return reject('invalid_input', '缺少项目 id')
    const resolved = await resolveRepoPath(input.path, this.#pathEnv)
    if (isRejection(resolved)) return resolved
    if (entry === 'add_repo') {
      const verdict = this.#addRepoVerdict(projectId as string, resolved.real)
      if (verdict !== undefined) return verdict
    } else if (entry === 'set_primary') {
      const verdict = this.#setPrimaryVerdict(projectId as string, resolved.real, await this.#primaryGoneCheck(projectId as string))
      if (isRejection(verdict)) return verdict
    }
    const facts = await directoryFactsOf(resolved.real)
    const owner = entry === 'create' ? this.#activeOwnerOf(resolved.real, '') : undefined
    return { ...facts, resolved_path: resolved.real, name: resolved.name, ...(owner === undefined ? {} : { in_use_by: { project_id: owner.project_id, title: owner.title } }) }
  }

  /** F042 IR-004：`icon` 为字符串时设置、为 `null` 时删掉字段、缺省不变；非法值以 `invalid_input` 拒绝、不改记录。 */
  updateProject(input: { readonly projectId: string; readonly title?: string; readonly description?: string; readonly icon?: string | null }): Promise<ProjectView | Rejection> {
    return this.#queue.run(async () => {
      const current = this.#deps.store.get('projects', input.projectId)
      if (current === undefined || current.deleted_at !== undefined) return reject('project_not_found', '项目不存在或已删除')
      if (input.title !== undefined && trimmedOrUndefined(input.title) === undefined) return reject('invalid_input', '项目名称不能为空')
      if (input.icon !== undefined && input.icon !== null && !isProjectIcon(input.icon)) return reject('invalid_input', ICON_INVALID)
      const title = trimmedOrUndefined(input.title) ?? current.title
      const { description: oldDescription, icon: oldIcon, ...rest } = current
      const description = input.description === undefined ? oldDescription : trimmedOrUndefined(input.description)
      const icon = input.icon === undefined ? oldIcon : input.icon ?? undefined
      const next: Project = { ...rest, title, ...(description === undefined ? {} : { description }), ...(icon === undefined ? {} : { icon }), updated_at: this.#deps.now() }
      await this.#deps.store.put('projects', next)
      return this.#viewOf(next)
    })
  }

  /** 归档不影响已有任务（项目状态不进作用域闸，#40）；恢复时主目录被别的项目占了就拒绝。 */
  setProjectArchived(input: { readonly projectId: string; readonly archived: boolean }): Promise<ProjectView | Rejection> {
    return this.#queue.run(async () => {
      const current = this.#deps.store.get('projects', input.projectId)
      if (current === undefined || current.deleted_at !== undefined) return reject('project_not_found', '项目不存在或已删除')
      if (!input.archived) {
        const primary = this.#primaryOf(input.projectId)
        const taken = primary === undefined ? undefined : this.#activeOwnerOf(primary.resolved_path, input.projectId)
        if (taken !== undefined) return reject('primary_in_use', `主目录已被项目「${taken.title}」使用，不能恢复`)
      }
      const next: Project = { ...current, state: input.archived ? 'archived' : 'active', updated_at: this.#deps.now() }
      await this.#deps.store.put('projects', next)
      return this.#viewOf(next)
    })
  }

  /** 软删仅写项目记录。与项目归属、会话创建及任务编号写入排序。 */
  deleteProject(input: { readonly projectId: string }): Promise<ProjectView | Rejection> {
    const { store, now } = this.#deps
    return this.#deps.inDispatchQueue(() => this.#queue.run(() => serializeTaskKey(store, async () => {
      const current = store.get('projects', input.projectId)
      if (current === undefined) return reject('project_not_found', '项目不存在')
      if (current.deleted_at !== undefined) return this.#viewOf(current)
      if (store.list('tasks').some(task => task.project_id === current.project_id)
        || store.list('rooms').some(room => room.project_id === current.project_id)) {
        return reject('invalid_input', '项目关联了任务或会话，请使用归档')
      }
      const at = now()
      const next: Project = { ...current, state: 'archived', deleted_at: at, updated_at: at }
      await store.put('projects', next)
      return this.#viewOf(next)
    })))
  }

  async addRepo(input: { readonly projectId: string; readonly path: string }): Promise<RepoRef | Rejection> {
    const resolved = await resolveRepoPath(input.path, this.#pathEnv)
    if (isRejection(resolved)) return resolved
    return this.#queue.run(async () => {
      const { store, now } = this.#deps
      const conflict = this.#addRepoVerdict(input.projectId, resolved.real)
      if (conflict !== undefined) return conflict
      const repoId = referenceRepoIdOf(input.projectId, resolved.real)
      const at = now()
      const removed = store.get('repo_refs', repoId)
      // 路径决定 id：移除后再加回来仍是同一条，历史派工的引用不断。
      const next: RepoRef = { repo_id: repoId, project_id: input.projectId, role: 'reference', resolved_path: resolved.real, display_name: resolved.name, created_at: removed?.created_at ?? at, updated_at: at }
      await store.put('repo_refs', next)
      return next
    })
  }

  /** 软删：`CoreStore` 没有删除，历史派工的「这次给了它什么」还要显示它。 */
  removeRepo(input: { readonly projectId: string; readonly repoId: string }): Promise<RepoRef | Rejection> {
    return this.#queue.run(async () => {
      const project = this.#deps.store.get('projects', input.projectId)
      if (project === undefined || project.deleted_at !== undefined) return reject('project_not_found', '项目不存在或已删除')
      const current = this.#deps.store.get('repo_refs', input.repoId)
      if (current?.project_id !== input.projectId) return reject('repo_not_found', '代码仓不存在')
      if (current.role === 'primary') return reject('repo_is_primary', '主目录不能移除')
      if (current.removed_at !== undefined) return current
      const at = this.#deps.now()
      const next: RepoRef = { ...current, removed_at: at, updated_at: at }
      await this.#deps.store.put('repo_refs', next)
      return next
    })
  }

  /**
   * 改主目录（FR-003）：原地改，`repo_id` 不变；历史派工靠自己的 `workspace_path` 不受影响。
   * 目录检查都在队列外，结果带进去；检查期间主目录又被改过，就不凭旧结果解锁。
   */
  async setPrimaryRepo(input: { readonly projectId: string; readonly path: string }): Promise<RepoRef | Rejection> {
    const resolved = await resolveRepoPath(input.path, this.#pathEnv)
    if (isRejection(resolved)) return resolved
    const checked = await this.#primaryGoneCheck(input.projectId)
    return this.#deps.inDispatchQueue(() => this.#queue.run(async () => {
      const verdict = this.#setPrimaryVerdict(input.projectId, resolved.real, checked)
      if (isRejection(verdict)) return verdict
      if (verdict.same) return verdict.primary
      const next: RepoRef = { ...verdict.primary, resolved_path: resolved.real, display_name: resolved.name, updated_at: this.#deps.now() }
      await this.#deps.store.put('repo_refs', next)
      return next
    }))
  }

  /** BUG-20261201001：目录选择写明是哪台机器上的目录（只读，每次现取）。 */
  runtimeHost(): Promise<RuntimeHost> {
    return Promise.resolve(this.#deps.runtimeHost?.() ?? runtimeHostOf(this.#pathEnv.wsl))
  }

  get #pathEnv(): PathEnv {
    return this.#deps.pathEnv ?? defaultPathEnv()
  }

  /** 加参考仓的冲突判定（`addRepo` 在项目队列内调、`inspectProjectDir` 的 `add_repo` 只读调）：无冲突返回 undefined。 */
  #addRepoVerdict(projectId: string, real: string): Rejection | undefined {
    const project = this.#deps.store.get('projects', projectId)
    if (project === undefined || project.deleted_at !== undefined) return reject('project_not_found', '项目不存在或已删除')
    const live = this.#liveReposOf(projectId).find(r => r.resolved_path === real)
    if (live?.role === 'primary') return reject('repo_is_primary', '这个目录已是本项目的主目录')
    if (live !== undefined) return reject('repo_duplicate', '这个目录已在参考仓里')
    return undefined
  }

  /**
   * 改主目录前在队列外查一次原目录（FR-003 解锁条件）：是否确实不在；还在但真实路径变了时记下真实路径（BUG-20261202002）。
   * 记下查的是哪条路径，查完又被改过就不凭它解锁。
   */
  async #primaryGoneCheck(projectId: string): Promise<PrimaryCheck> {
    const path = this.#primaryOf(projectId)?.resolved_path
    if (path === undefined) return { path, gone: false }
    const relinkedTo = await relinkedTargetOf(path)
    return { path, gone: await directoryGone(path), ...(relinkedTo === undefined ? {} : { relinkedTo }) }
  }

  /**
   * 改主目录的判定（`setPrimaryRepo` 在派工队列 → 项目队列内调、`inspectProjectDir` 的 `set_primary` 只读调）：
   * 同一目录原样返回（`same`）；锁定（与 `listRepos` 的 `primary_locked` 同一谓词，F012-CODE-001）、本项目参考仓、别的项目主目录拒。
   */
  #setPrimaryVerdict(projectId: string, real: string, checked: PrimaryCheck): { readonly primary: RepoRef; readonly same: boolean } | Rejection {
    const { store } = this.#deps
    const project = store.get('projects', projectId)
    if (project === undefined || project.deleted_at !== undefined) return reject('project_not_found', '项目不存在或已删除')
    const primary = this.#primaryOf(projectId)
    if (primary === undefined) return reject('repo_not_found', '项目记录不完整：读不到主目录')
    if (primary.resolved_path === real) return { primary, same: true }
    // 解锁两种：原目录确实不在（FR-003）；原路径还在但真实路径变了，且新目录正是它（BUG-20261202002：只是把记录落回成员实际干活的目录）。
    const checkedNow = primary.resolved_path === checked.path
    const unlocked = checkedNow && (checked.gone || (checked.relinkedTo !== undefined && checked.relinkedTo === real))
    if (!unlocked && projectWorkspaceLocked({ tasks: store.list('tasks'), dispatches: store.list('dispatches'), rooms: store.list('rooms') }, projectId)) {
      return reject('project_workspace_locked', '已有派工在这个目录里工作，不能修改；要换目录请新建项目')
    }
    if (this.#liveReposOf(projectId).some(r => r.role === 'reference' && r.resolved_path === real)) return reject('repo_is_reference', '这个目录已是本项目的参考仓，先移除再设为主目录')
    const taken = this.#activeOwnerOf(real, projectId)
    if (taken !== undefined) return reject('primary_in_use', `这个目录已是项目「${taken.title}」的主目录`)
    return { primary, same: false }
  }

  /** 全部未移除的代码仓（F013 的只读总览不传项目）。 */
  async listRepos(input: { readonly projectId?: string }): Promise<readonly ProjectRepoView[]> {
    const { store } = this.#deps
    const rows = store.list('repo_refs').filter(r => r.removed_at === undefined && (input.projectId === undefined || r.project_id === input.projectId))
    const facts = { tasks: store.list('tasks'), dispatches: store.list('dispatches'), rooms: store.list('rooms') }
    const views = await Promise.all(rows.map(async (r): Promise<ProjectRepoView | undefined> => {
      const project = store.get('projects', r.project_id)
      if (project === undefined || project.deleted_at !== undefined) return undefined
      const locked = r.role === 'primary' && projectWorkspaceLocked(facts, r.project_id)
      const relinkedTo = await relinkedTargetOf(r.resolved_path)
      return { ...r, status: await directoryAvailable(r.resolved_path) ? 'available' : 'missing', project_title: project.title, project_state: project.state, ...(locked ? { primary_locked: true as const } : {}), ...(relinkedTo === undefined ? {} : { relinked_to: relinkedTo }) }
    }))
    return views.filter(v => v !== undefined).sort((a, b) => a.project_title.localeCompare(b.project_title) || (a.role === b.role ? a.display_name.localeCompare(b.display_name) : a.role === 'primary' ? -1 : 1))
  }

  #liveReposOf(projectId: string): readonly RepoRef[] {
    return this.#deps.store.list('repo_refs').filter(r => r.project_id === projectId && r.removed_at === undefined)
  }

  #primaryOf(projectId: string): RepoRef | undefined {
    return this.#liveReposOf(projectId).find(r => r.role === 'primary')
  }

  /** 把这个目录当主目录的未归档项目（除了 `exceptId`）。 */
  #activeOwnerOf(realPath: string, exceptId: string): Project | undefined {
    const { store } = this.#deps
    for (const r of store.list('repo_refs')) {
      if (r.role !== 'primary' || r.removed_at !== undefined || r.resolved_path !== realPath || r.project_id === exceptId) continue
      const owner = store.get('projects', r.project_id)
      if (owner?.state === 'active' && owner.deleted_at === undefined) return owner
    }
    return undefined
  }

  #viewOf(project: Project): ProjectView {
    const repos = this.#liveReposOf(project.project_id)
    const primary = repos.find(r => r.role === 'primary')
    return { ...project, ...(primary === undefined ? {} : { primary }), references: repos.filter(r => r.role === 'reference') }
  }
}
