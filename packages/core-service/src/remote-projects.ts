/**
 * F012（`IR-001` / `IR-003`）：项目、代码仓与项目文件的 Remote 门面。拒绝一律结构化（不抛错），未就绪由门控统一拒绝。
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import type { CoreGate } from './gate.ts'
import type { ProjectDirListing, ProjectFileContent, ProjectFilesInput } from './project-files.ts'
import type { RuntimeHost } from './project-paths.ts'
import type { ProjectFileDiffInput, ProjectFileDiffView, ProjectGitInput, ProjectGitStatus } from './project-git.ts'
import type { InspectProjectDirInput, ProjectDirInspection, ProjectRepoView, ProjectView } from './project-service.ts'
import type { Rejection, RepoRef } from './types.ts'

export class OrkestProjectsRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestProjects'); this.gate = config.gate }

  @Remote('listProjects')
  async listProjects(input: { includeArchived?: boolean }): Promise<readonly ProjectView[] | Rejection> { return this.gate.call(core => core.projects.listProjects(input)) }

  @Remote('createProject')
  async createProject(input: { title?: string; description?: string; icon?: string; path: string; idempotencyKey: string }): Promise<ProjectView | Rejection> { return this.gate.call(core => core.projects.createProject(input)) }

  /** BUG-20261109002：新建项目选中目录即检查（只读）；F042 IR-002 透传 `entry` / `projectId`。 */
  @Remote('inspectProjectDir')
  async inspectProjectDir(input: InspectProjectDirInput): Promise<ProjectDirInspection | Rejection> { return this.gate.call(core => core.projects.inspectProjectDir(input)) }

  /** BUG-20261201001：运行时所在的机器（主机名、WSL 发行版、Windows 盘挂载点），目录选择写明「这是哪台机器上的目录」。 */
  @Remote('runtimeHost')
  async runtimeHost(_input: Record<string, never>): Promise<RuntimeHost | Rejection> { return this.gate.call(core => core.projects.runtimeHost()) }

  @Remote('updateProject')
  async updateProject(input: { projectId: string; title?: string; description?: string; icon?: string | null }): Promise<ProjectView | Rejection> { return this.gate.call(core => core.projects.updateProject(input)) }

  @Remote('setProjectArchived')
  async setProjectArchived(input: { projectId: string; archived: boolean }): Promise<ProjectView | Rejection> { return this.gate.call(core => core.projects.setProjectArchived(input)) }

  @Remote('deleteProject')
  async deleteProject(input: { projectId: string }): Promise<ProjectView | Rejection> { return this.gate.call(core => core.projects.deleteProject(input)) }

  @Remote('addRepo')
  async addRepo(input: { projectId: string; path: string }): Promise<RepoRef | Rejection> { return this.gate.call(core => core.projects.addRepo(input)) }

  @Remote('removeRepo')
  async removeRepo(input: { projectId: string; repoId: string }): Promise<RepoRef | Rejection> { return this.gate.call(core => core.projects.removeRepo(input)) }

  @Remote('setPrimaryRepo')
  async setPrimaryRepo(input: { projectId: string; path: string }): Promise<RepoRef | Rejection> { return this.gate.call(core => core.projects.setPrimaryRepo(input)) }

  /** 不传项目 = 全部（F013 的只读总览）。 */
  @Remote('listRepos')
  async listRepos(input: { projectId?: string }): Promise<readonly ProjectRepoView[] | Rejection> { return this.gate.call(core => core.projects.listRepos(input)) }

  @Remote('listProjectDir')
  async listProjectDir(input: ProjectFilesInput): Promise<ProjectDirListing | Rejection> { return this.gate.call(core => core.projectFiles.listDir(input)) }

  @Remote('readProjectFile')
  async readProjectFile(input: ProjectFilesInput): Promise<ProjectFileContent | Rejection> { return this.gate.call(core => core.projectFiles.readFile(input)) }

  /** F042 IR-003：分支与项目根以内的改动（只读、可重试；一次读取总时长上限 5 秒）。 */
  @Remote('projectGitStatus')
  async projectGitStatus(input: ProjectGitInput, signal?: AbortSignal): Promise<ProjectGitStatus | Rejection> { return this.gate.call(core => core.projectGit.status(input, signal)) }

  /** F042 IR-003：一个文件相对 `HEAD` 的行级差异；路径与 `readProjectFile` 同一白名单。 */
  @Remote('projectFileDiff')
  async projectFileDiff(input: ProjectFileDiffInput, signal?: AbortSignal): Promise<ProjectFileDiffView | Rejection> { return this.gate.call(core => core.projectGit.fileDiff(input, signal)) }
}
