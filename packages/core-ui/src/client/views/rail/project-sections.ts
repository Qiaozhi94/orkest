/**
 * F012 T020（`FR-009`）—— 任务左栏与会话面「任务」档共用的按项目分节：有任务的项目才出分节，按分节内最近活动倒序；
 * 没有项目的行留在「未归属项目」。行的顺序不动（排序菜单只影响分节内顺序）。
 * @module @qiaozhi/orkest-core-ui/client/views/rail/project-sections
 */

export interface ProjectOfRow {
  readonly projectId?: string
  readonly projectTitle?: string
  readonly lastActivityAt: string
}

export interface ProjectSection<R> {
  readonly projectId: string
  readonly title: string
  readonly rows: readonly R[]
}

export const PROJECT_SECTION_COPY = {
  unassigned: '未归属项目',
  /** 项目记录读不到时也不能把任务藏起来。 */
  unknownProject: '未知项目',
} as const

export function projectSectionsOf<R extends ProjectOfRow>(rows: readonly R[]): { readonly sections: readonly ProjectSection<R>[]; readonly rest: readonly R[] } {
  const groups = new Map<string, { title: string; rows: R[]; latest: string }>()
  const rest: R[] = []
  for (const row of rows) {
    if (row.projectId === undefined) { rest.push(row); continue }
    const group = groups.get(row.projectId)
    if (group === undefined) groups.set(row.projectId, { title: row.projectTitle ?? PROJECT_SECTION_COPY.unknownProject, rows: [row], latest: row.lastActivityAt })
    else {
      group.rows.push(row)
      if (row.lastActivityAt > group.latest) group.latest = row.lastActivityAt
    }
  }
  const sections = [...groups.entries()]
    .sort(([aId, a], [bId, b]) => (a.latest === b.latest ? aId.localeCompare(bId) : a.latest > b.latest ? -1 : 1))
    .map(([projectId, g]) => ({ projectId, title: g.title, rows: g.rows }))
  return { sections, rest }
}
