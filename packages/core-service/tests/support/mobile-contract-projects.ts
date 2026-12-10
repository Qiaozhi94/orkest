/**
 * F044 T005 —— 项目面（P3，只读）的契约样例：在真实门面的 `projects` / `projectFiles` / `projectGit` 上，对一个临时 git 仓库
 * （一处修改、一个未跟踪文件）取项目、代码仓、目录、文件、git 状态与单文件 diff。仓库路径由调用方规整成 `/fixture/repo`。
 */
import type { CoreFacade } from '../../src/wiring-types.ts'

type Add = (contract: string, label: string, value: unknown) => void

function ok<T>(v: T, what: string): Exclude<T, { readonly ok: false }> {
  if (typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false) throw new Error(`契约剧情：${what} 被拒 ${JSON.stringify(v)}`)
  return v as Exclude<T, { readonly ok: false }>
}

export const PROJECT = { title: '示例项目', description: '契约快照用的假项目', idempotencyKey: 'k-project' } as const

export async function projectSamples(core: CoreFacade, repo: string, add: Add): Promise<{ readonly projectId: string; readonly repoId: string }> {
  const made = ok(await core.projects.createProject({ ...PROJECT, path: repo }), 'createProject')
  const projectId = made.project_id
  const repoId = made.primary?.repo_id
  if (repoId === undefined) throw new Error('契约剧情：项目没有主目录行')
  for (const p of await core.projects.listProjects({})) add('ProjectView', p.title, p)
  for (const r of await core.projects.listRepos({ projectId })) add('ProjectRepoView', r.display_name, r)
  add('ProjectDirListing', '根目录', ok(await core.projectFiles.listDir({ projectId, repoId, path: '' }), 'listDir'))
  add('ProjectDirListing', 'src', ok(await core.projectFiles.listDir({ projectId, repoId, path: 'src' }), 'listDir src'))
  add('ProjectFileContent', 'README.md', ok(await core.projectFiles.readFile({ projectId, repoId, path: 'README.md' }), 'readFile'))
  add('ProjectGitStatus', '一处修改、一个未跟踪', ok(await core.projectGit.status({ projectId, repoId }), 'projectGitStatus'))
  add('ProjectFileDiffView', 'README.md 修改', ok(await core.projectGit.fileDiff({ projectId, repoId, path: 'README.md' }), 'projectFileDiff'))
  add('ProjectFileDiffView', 'notes.md 未跟踪', ok(await core.projectGit.fileDiff({ projectId, repoId, path: 'notes.md' }), 'projectFileDiff notes'))
  add('Rejection', 'listProjectDir：项目不存在', await core.projectFiles.listDir({ projectId: 'prj_missing', repoId, path: '' }))
  return { projectId, repoId }
}
