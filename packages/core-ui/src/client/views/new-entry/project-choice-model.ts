/**
 * F012 T019（`FR-004`）—— 新建页项目选择的纯逻辑（F053：新建独立会话页同一套，缺省值另记一个键）。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/project-choice-model
 */
import type { ProjectView } from '@qiaozhi/orkest-core-service/types'

export const NO_PROJECT_ITEM = '__no_project__'
export const PROJECT_CHOICE_KEY = 'orkest.newEntry.lastProject'
/** F053 UX-001：会话页的缺省项目单独记——随手会话与正式任务的项目习惯不同，共用一个键会互相覆盖。 */
export const ROOM_PROJECT_CHOICE_KEY = 'orkest.newEntry.lastRoomProject'
export const PROJECT_CHOICE_COPY = {
  none: '未归属项目',
  noneItem: '不归属项目',
  loading: '正在读取项目…',
  failed: '项目读取失败，将不带项目创建',
  /** F012-CODE-002：项目列表没读完就提交，会把任务静默建成不带项目、首派后改不回来。 */
  loadingBlocker: '项目还在读取，读完再发送',
} as const

export interface ProjectChip {
  readonly text: string
  readonly items: readonly { readonly id: string; readonly label: string }[]
  readonly selectedId: string | undefined
  readonly onSelect: (id: string) => void
}

export interface ProjectChoice {
  readonly selectedId: string | undefined
  readonly chip: ProjectChip
  /** 有值时发送与「仅创建」都不提交（F012-CODE-002）。 */
  readonly blocker: string | undefined
}

export type Loaded = { readonly status: 'loading' } | { readonly status: 'failed' } | { readonly status: 'ready'; readonly projects: readonly ProjectView[] }

export interface ChoiceStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

export function readLastProject(storage: ChoiceStorage | undefined, key: string = PROJECT_CHOICE_KEY): string | undefined {
  try { return storage?.getItem(key) ?? undefined } catch { return undefined }
}

export function writeLastProject(storage: ChoiceStorage | undefined, projectId: string | undefined, key: string = PROJECT_CHOICE_KEY): void {
  try {
    if (projectId === undefined) storage?.removeItem(key)
    else storage?.setItem(key, projectId)
  } catch { /* 记不住只影响下次的缺省 */ }
}

/** 当前选中：只有还在可选列表里才算，否则按不选（不能把任务建到归档项目上）。 */
export function selectedProjectOf(wanted: string | undefined, projects: readonly Pick<ProjectView, 'project_id' | 'state'>[]): string | undefined {
  return projects.some(p => p.project_id === wanted && p.state === 'active') ? wanted : undefined
}

/**
 * F012-CODE-002：读取中挡住提交——此时 `selectedProjectOf` 恒为不选，用户上次选的项目会被静默丢掉。
 * 读取失败不挡（有意：项目读不到不该挡住建任务），触发键文案写明「将不带项目创建」。
 */
export function projectBlockerOf(loaded: Loaded): string | undefined {
  return loaded.status === 'loading' ? PROJECT_CHOICE_COPY.loadingBlocker : undefined
}

export function chipTextOf(loaded: Loaded, selectedId: string | undefined): string {
  if (loaded.status === 'loading') return PROJECT_CHOICE_COPY.loading
  if (loaded.status === 'failed') return PROJECT_CHOICE_COPY.failed
  return loaded.projects.find(p => p.project_id === selectedId)?.title ?? PROJECT_CHOICE_COPY.none
}
