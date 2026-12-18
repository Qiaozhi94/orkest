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
  none: '未归属',
  noneItem: '不归属项目',
  loading: '正在读取项目…',
  failed: '项目读取失败，将不带项目创建',
  /** F012-CODE-002：项目列表没读完就提交，会把任务静默建成不带项目、首派后改不回来。 */
  loadingBlocker: '项目还在读取，读完再发送',
  /** F056-CODE-008：明确指定了目标项目但项目列表读取失败，严禁静默降级为无项目创建。 */
  explicitFailedBlocker: '所选项目无法核实（项目列表读取失败），请重试或改选不归属项目后再提交',
  /** F056-CODE-008：明确指定的项目已归档或不存在，严禁静默降级为无项目创建。 */
  explicitInvalidBlocker: '所选项目已失效或已归档，请重新选择项目或改选不归属项目后再提交',
} as const

export interface ProjectChip {
  readonly text: string
  readonly items: readonly { readonly id: string; readonly label: string }[]
  readonly selectedId: string | undefined
  readonly onSelect: (id: string) => void
}

export interface ProjectChoice {
  readonly selectedId: string | undefined
  /** 当前意图目标项目 ID（全局范围或用户手选；即便列表尚未就绪或读取失败也保留，供草稿隔离与 F056-CODE-008 守卫使用）。 */
  readonly wantedId?: string | undefined
  readonly chip: ProjectChip
  /** 有值时阻止发送（F012-CODE-002）。 */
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
 * F056-CODE-008：判定当前是否带有「必须核实归属」的明确目标项目意图。
 * - 用户显式选了「不归属项目」（`manualPick === 'none'`）→ 无明确项目意图；
 * - 用户手选了某项目或全局范围锁定在某项目 → 明确项目意图；
 * - 在全部范围下恢复了 `lastProject` 且该归属下存在非空草稿 → 同样视为明确项目意图，防止失效/归档/读取失败时静默无归属发出。
 */
export function explicitWantedProjectOf(input: {
  readonly scope: string | undefined
  readonly manualPick: 'none' | string | undefined
  readonly wanted: string | undefined
  readonly hasRestoredDraftForWanted: boolean
}): string | undefined {
  if (input.manualPick === 'none') return undefined
  if (input.manualPick !== undefined) return input.manualPick
  const scopeExplicit = input.scope !== undefined && input.scope !== 'all' && input.scope !== 'unowned' ? input.scope : undefined
  if (scopeExplicit !== undefined) return scopeExplicit
  if (input.wanted !== undefined && input.hasRestoredDraftForWanted) return input.wanted
  return undefined
}

/**
 * F012-CODE-002：读取中挡住提交——此时 `selectedProjectOf` 恒为不选，用户上次选的项目会被静默丢掉。
 * 读取失败不挡（有意：项目读不到不该挡住建任务），触发键文案写明「将不带项目创建」。
 */
export function projectBlockerOf(loaded: Loaded, explicitWanted?: string, selectedId?: string): string | undefined {
  if (loaded.status === 'loading') return PROJECT_CHOICE_COPY.loadingBlocker
  if (explicitWanted !== undefined) {
    if (loaded.status === 'failed') return PROJECT_CHOICE_COPY.explicitFailedBlocker
    if (selectedId !== explicitWanted) return PROJECT_CHOICE_COPY.explicitInvalidBlocker
  }
  return undefined
}

export function chipTextOf(loaded: Loaded, selectedId: string | undefined, explicitWanted?: string): string {
  if (loaded.status === 'loading') return PROJECT_CHOICE_COPY.loading
  if (loaded.status === 'failed') return explicitWanted !== undefined ? '所选项目读取失败（待核实）' : PROJECT_CHOICE_COPY.failed
  if (explicitWanted !== undefined && selectedId !== explicitWanted) return '所选项目已失效'
  return loaded.projects.find(p => p.project_id === selectedId)?.title ?? PROJECT_CHOICE_COPY.none
}
