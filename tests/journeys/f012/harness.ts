/**
 * F012 旅程支架：在 F015 旅程支架（真实 Core + 真实 git + 真实 executor-shared，替身 CLI）上补项目操作。
 * 只经公开 Remote 建项目与任务，不直接写存储。
 */
import { join } from 'node:path'

import type { OrkestProjectsRemote } from '@qiaozhi/orkest-core-service'

import { accepted, makeRepo } from '../f015/harness.ts'
import type { Harness } from '../f015/harness.ts'

export { CLAUDE, accepted, createHarness, git, put, waitFor } from '../f015/harness.ts'
export type { Harness } from '../f015/harness.ts'

export const handoffOf = (path: string, combo: string): Record<string, unknown> => ({
  action: 'next_member', combo_ref: combo, mode: 'verify', instruction: `请检视 ${path}`, reason: '做完了', outputs: [{ path, title: path }],
})

export function projectsOf(h: Harness): OrkestProjectsRemote {
  const projects = h.service<OrkestProjectsRemote>('orkestProjects')
  if (projects === undefined) throw new Error('orkestProjects 服务不在')
  return projects
}

/** 在 `<home>/<name>/workspace-repo` 建一个真实 git 仓库。 */
export function repoIn(h: Harness, name: string, files: Record<string, string>): string {
  return makeRepo(join(h.home, name), files)
}

export async function projectWithTask(h: Harness, name: string, repo: string): Promise<{ readonly projectId: string; readonly primaryId: string; readonly taskId: string; readonly roomId: string }> {
  const project = accepted(await projectsOf(h).createProject({ title: name, path: repo, idempotencyKey: `project-${name}` }))
  const primaryId = project.primary?.repo_id
  if (primaryId === undefined) throw new Error('新项目应有主目录')
  const { task, room } = accepted(await h.services.tasks.createTask({ goal: `${name} 的任务`, idempotencyKey: `task-${name}`, projectId: project.project_id }))
  return { projectId: project.project_id, primaryId, taskId: task.task_id, roomId: room.room_id }
}
