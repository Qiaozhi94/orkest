/**
 * F011 T021（FR-001）—— Orkest 工作台面板里当前显示哪个工作面（任务面 / 会话面 / 运行时 F014 / 项目 F012）。竖栏（`sidebar` 座位）与工作台（`main` 面板）
 * 是两个独立挂载的组件，经这份共享状态同步。不持久化：启动与刷新仍落在任务面（任务是默认入口，BUG-20261006002）。
 * @module @qiaozhi/orkest-core-ui/client/surface-state
 */

export type Surface = 'tasks' | 'threads' | 'runtime' | 'projects'

export interface SurfaceState {
  get(): Surface
  set(next: Surface): void
  subscribe(listener: () => void): () => void
}

export function createSurfaceState(initial: Surface = 'tasks'): SurfaceState {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(next) {
      if (next === current) return
      current = next
      for (const l of listeners) l()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** 浏览器半边的单例：竖栏与工作台共用。 */
export const surfaceState = createSurfaceState()

/** F013（DOC-014）：跳到项目面时落到哪个 tab；缺省为文件。 */
export interface ProjectFocusTarget {
  readonly projectId: string
  readonly tab?: 'files' | 'settings'
}

/** F012 `UX-004`：任务头（F013 起还有设置「代码仓」页）跳到项目面时要打开哪个项目。项目面取走后清空，同一项目可以再跳一次。 */
export interface ProjectFocus {
  get(): ProjectFocusTarget | undefined
  set(next: ProjectFocusTarget | undefined): void
  subscribe(listener: () => void): () => void
}

export function createProjectFocus(): ProjectFocus {
  let current: ProjectFocusTarget | undefined
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(next) {
      if (next === current) return
      current = next
      for (const l of listeners) l()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export const projectFocus = createProjectFocus()
