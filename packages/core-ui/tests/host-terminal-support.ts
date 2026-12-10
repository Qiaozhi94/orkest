/**
 * F046 T903 / T905 [TEST] 支架：替身 dsh 客户端服务（`uiWorkspace` / `workspaces` / `sidebarRight` / `webTerminals`）与运行时入口，
 * 形状照 design §4 与 dsh 0.2.1 源码（`ui-workspace/src/client/navigation.ts`、`ui-sidebar-right/src/client/service.ts`、
 * `ui-sidebar-terminal/src/client/index.ts:39-49`、`terminal-controller/src/client/model.ts`）。验收轨只依据公开约定，不读 F046 产品实现。
 *
 * 替身记下每一步（`log`，按发生顺序）、终端视图状态的每一次字段读取（`reads`，供 AC-007「只读五个状态字段、不读帧数据」）、
 * 服务成员的每一次访问（`touched`），以及写入终端的内容与时刻（`writes`）。
 */

export interface Snap<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }

function store<T>(initial: T): Snap<T> & { set(next: T): void } {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(next) { value = next; for (const l of listeners) l() },
  }
}

export const PROFILE_DIR = '/home/u/.dsh/profiles/orkest'
export const DEDICATED = `${PROFILE_DIR}/orkest/host-terminal`
export const COMMAND = "'/opt/cli bin/codex' login --device-auth"

/** 终端视图脚本：从 `webTerminals.view` 被调起算的毫秒数 → 合并进视图状态的字段。 */
export type TerminalStep = { readonly at: number; readonly patch: Readonly<Record<string, unknown>> }

const frame = (type: 'snapshot' | 'output', data: string): Record<string, unknown> => ({ type, sequence: 1, data, info: { title: 'secret-title' } })

/** 预置脚本。`normal`：10 ms 可写 + 快照帧，30 / 60 ms 各一帧 output，此后静止。 */
export const SCRIPTS: Readonly<Record<string, readonly TerminalStep[]>> = {
  normal: [
    { at: 10, patch: { phase: 'connected', writable: true, render: { revision: 1, frame: frame('snapshot', 'SNAPSHOT-SECRET') } } },
    { at: 30, patch: { render: { revision: 2, frame: frame('output', 'OUTPUT-SECRET-1') } } },
    { at: 60, patch: { render: { revision: 3, frame: frame('output', 'OUTPUT-SECRET-2') } } },
  ],
  /** 只有快照、一直没有 output 帧（提示符多半已在快照里）。 */
  snapshotOnly: [{ at: 10, patch: { phase: 'connected', writable: true, render: { revision: 1, frame: frame('snapshot', 'SNAPSHOT-SECRET') } } }],
  limit: [{ at: 10, patch: { phase: 'failed', writable: false, issue: 'terminalLimit', error: 'terminal/limit-reached' } }],
  missing: [{ at: 10, patch: { phase: 'failed', writable: false, issue: 'missingTerminal', error: 'terminal/unavailable' } }],
  failedNoIssue: [{ at: 10, patch: { phase: 'failed', writable: false, error: 'boom' } }],
  neverWritable: [{ at: 5, patch: { phase: 'connecting', writable: false } }],
}

export interface WorldOptions {
  readonly profileDir?: string | null
  /** 专用目录的现状：`both` = orkest 与 host-terminal 都在；`orkest` = 只有 orkest；`none` = 都不在。 */
  readonly dirs?: 'both' | 'orkest' | 'none'
  /** 专用工作区是否已登记。 */
  readonly registered?: boolean
  readonly omit?: readonly ('uiWorkspace' | 'workspaces' | 'sidebarRight' | 'webTerminals')[]
  readonly fail?: { readonly listDirectory?: string; readonly createDirectory?: string; readonly create?: string; readonly connect?: string; readonly openSession?: string }
  /** BUG-20261127001：列目录与建目录之间这一级被别处先建出来——建目录报「已存在」，目录实际在。 */
  readonly raceCreate?: string
  /** `openSession` 之后右栏多久挂到该会话；`never` = 一直不挂。 */
  readonly mount?: number | 'never'
  readonly script?: readonly TerminalStep[]
  /** 右栏挂载后多少毫秒用户自行切走：`other` = 切到别的会话，`orkest` = 选回 Orkest 面板（右栏卸载）。 */
  readonly away?: { readonly at: number; readonly to: 'other' | 'orkest' }
}

export interface World {
  readonly deps: Record<string, unknown>
  readonly log: string[]
  readonly reads: Set<string>
  readonly touched: Set<string>
  readonly writes: { readonly data: string; readonly at: number }[]
  readonly focus: unknown[]
  readonly viewCalls: unknown[][]
  readonly dirs: Set<string>
  readonly items: { workspaceId: string; path: string; sessionIds: string[]; updatedAt: string }[]
  /** 视图被调起的时刻（`Date.now()`）。 */
  viewAt: number | undefined
  /** 最后一次 revision 变化的时刻。 */
  lastRevisionAt: number | undefined
  /** 本次新开的终端 tab 与它的导航（与右栏同一推导的期望值）。 */
  expected: { tabId: string; address: string; terminalId: string; shellPath: string } | undefined
  sessionId: string | undefined
  stop(): void
}

const ignoredKey = (p: PropertyKey): boolean => typeof p === 'symbol' || p === 'then' || p === 'toJSON' || p === 'constructor'

/** 记录字段读取的只读代理（嵌套的 `render` / `render.frame` 一并代理）。 */
function audited(value: Record<string, unknown>, prefix: string, reads: Set<string>): Record<string, unknown> {
  return new Proxy(value, {
    get(target, p, receiver) {
      if (!ignoredKey(p)) reads.add(`${prefix}.${String(p)}`)
      const v = Reflect.get(target, p, receiver) as unknown
      if (prefix === 'state' && p === 'render' && v !== undefined) return audited(v as Record<string, unknown>, 'render', reads)
      if (prefix === 'render' && p === 'frame' && v !== undefined) return audited(v as Record<string, unknown>, 'frame', reads)
      return v
    },
    ownKeys(target) { reads.add(`${prefix}.*`); return Reflect.ownKeys(target) },
  })
}

/** 记录成员访问的代理（`touched` 里是 `<name>.<member>`）。 */
function watched<T extends object>(name: string, value: T, touched: Set<string>): T {
  return new Proxy(value, { get(target, p, receiver) { if (!ignoredKey(p)) touched.add(`${name}.${String(p)}`); return Reflect.get(target, p, receiver) as unknown } })
}

export function createWorld(o: WorldOptions = {}): World {
  const profileDir = o.profileDir === null ? undefined : (o.profileDir ?? PROFILE_DIR)
  const base = profileDir ?? PROFILE_DIR
  const dedicated = `${base}/orkest/host-terminal`
  const dirsMode = o.dirs ?? 'both'
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const later = (ms: number, fn: () => void): void => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t) }
  const log: string[] = []
  const reads = new Set<string>()
  const touched = new Set<string>()
  const writes: { data: string; at: number }[] = []
  const focus: unknown[] = []
  const viewCalls: unknown[][] = []
  const dirs = new Set<string>(['/', '/home', '/home/u', '/home/u/.dsh', '/home/u/.dsh/profiles', base])
  if (dirsMode !== 'none') dirs.add(`${base}/orkest`)
  if (dirsMode === 'both') dirs.add(dedicated)
  let n = 0
  const items: World['items'] = o.registered === true ? [{ workspaceId: 'ws-dedicated', path: dedicated, sessionIds: [], updatedAt: '2026-11-22T00:00:00Z' }] : []
  items.push({ workspaceId: 'ws-default', path: '/home/u/Documents/dsh', sessionIds: ['ses-user'], updatedAt: '2026-11-22T00:00:00Z' })
  const list = store({ items: items.map(i => ({ ...i })), archivedSessionIds: [] as string[] })
  const publish = (): void => { list.set({ items: items.map(i => ({ ...i, sessionIds: [...i.sessionIds] })), archivedSessionIds: [] }) }
  const mounted = store<string | undefined>(undefined)
  /** 会话 → 已有 tab（每个会话预置一个旧终端 tab：取「新出现的」那一个才对）。 */
  const tabs = new Map<string, { id: string; kind: string; contentId: string; title: string }[]>()
  const navigation = new Map<string, { address: string; params: { terminalId: string; shellPath: string } }>()
  const addTab = (sessionId: string): { id: string } => {
    n += 1
    const id = `tab-${String(n)}`
    // TabRecord.contentId 故意与导航地址不同：视图的 contentId 必须取 occurrence 的 navigation.address（与右栏同一推导，#52）。
    const tab = { id, kind: 'terminal', contentId: `stale-content-${String(n)}`, title: 'Terminal' }
    tabs.set(sessionId, [...(tabs.get(sessionId) ?? []), tab])
    navigation.set(`${sessionId}/${id}`, { address: `sidebar://terminal/${sessionId}-${String(n)}`, params: { terminalId: `wt-${String(n)}`, shellPath: '/bin/bash' } })
    return tab
  }
  const world: World = {
    deps: {}, log, reads, touched, writes, focus, viewCalls, dirs, items,
    viewAt: undefined, lastRevisionAt: undefined, expected: undefined, sessionId: undefined,
    stop() { for (const t of timers) clearTimeout(t); timers.clear() },
  }

  const listing = (path: string): unknown => {
    if (!dirs.has(path)) throw new Error(`directory-unreadable: ${path}`)
    const prefix = path === '/' ? '/' : `${path}/`
    const entries = [...dirs].filter(d => d !== path && d.startsWith(prefix) && !d.slice(prefix.length).includes('/'))
      .map(d => ({ name: d.slice(prefix.length), path: d, hidden: d.slice(prefix.length).startsWith('.') }))
    return { path, home: '/home/u', crumbs: [], entries, truncated: false }
  }
  const uiWorkspace = {
    async listDirectory(path?: string): Promise<unknown> {
      log.push(`listDirectory:${String(path)}`)
      if (o.fail?.listDirectory !== undefined) throw new Error(o.fail.listDirectory)
      return listing(path ?? '/home/u')
    },
    async createDirectory(path: string, name: string): Promise<string> {
      log.push(`createDirectory:${path}:${name}`)
      if (o.fail?.createDirectory !== undefined) throw new Error(o.fail.createDirectory)
      if (!dirs.has(path)) throw new Error(`directory-unreadable: ${path}`)
      if (o.raceCreate === name && !dirs.has(`${path}/${name}`)) { dirs.add(`${path}/${name}`); throw new Error(`directory-picker/exists: ${path}/${name} already exists`) }
      const made = `${path}/${name}`
      dirs.add(made)
      return made
    },
    async connectWorkspace(workspaceId: string): Promise<string> {
      log.push(`connectWorkspace:${workspaceId}`)
      if (o.fail?.connect !== undefined) throw new Error(o.fail.connect)
      const ws = items.find(i => i.workspaceId === workspaceId)
      if (ws === undefined) throw new Error(`workspace/not-found: ${workspaceId}`)
      if (!dirs.has(ws.path)) throw new Error(`session/invalid-cwd: ENOENT ${ws.path}`)
      n += 1
      const sessionId = `ses-${String(n)}`
      ws.sessionIds.push(sessionId)
      publish()
      addTab(sessionId)
      world.sessionId = sessionId
      return sessionId
    },
    openSession(sessionId: string): void {
      log.push(`openSession:${sessionId}`)
      if (o.fail?.openSession !== undefined) throw new Error(o.fail.openSession)
      if (o.mount === 'never') return
      later(o.mount ?? 2, () => {
        mounted.set(sessionId)
        log.push(`mounted:${sessionId}`)
        if (o.away !== undefined) {
          const to = o.away.to
          later(o.away.at, () => { mounted.set(to === 'other' ? 'ses-user' : undefined); log.push(`away:${to}`) })
        }
      })
    },
  }
  const workspaces = {
    list,
    async create(input: { readonly path: string }): Promise<{ workspaceId: string }> {
      log.push(`workspaces.create:${input.path}`)
      if (o.fail?.create !== undefined) throw new Error(o.fail.create)
      if (!dirs.has(input.path)) throw new Error(`workspace/invalid-path: ENOENT ${input.path}`)
      const existing = items.find(i => i.path === input.path)
      if (existing !== undefined) return { workspaceId: existing.workspaceId }
      items.unshift({ workspaceId: 'ws-dedicated', path: input.path, sessionIds: [], updatedAt: '2026-11-22T00:00:01Z' })
      publish()
      return { workspaceId: 'ws-dedicated' }
    },
  }
  const sidebarRight = {
    mounted,
    openTab(kind: string, options?: unknown): void {
      log.push(`openTab:${kind}:${JSON.stringify(options ?? {})}`)
      const sid = mounted.getSnapshot()
      if (sid === undefined) throw new Error('sidebarRight: no session surface is mounted')
      const tab = addTab(sid)
      const nav = navigation.get(`${sid}/${tab.id}`)
      if (nav !== undefined) world.expected = { tabId: tab.id, address: nav.address, terminalId: nav.params.terminalId, shellPath: nav.params.shellPath }
    },
    tabsIn(sessionId: string): readonly unknown[] { return [...(tabs.get(sessionId) ?? [])] },
    tabDomain: {
      occurrence(sessionId: string, tab: { readonly id: string }): unknown {
        const nav = navigation.get(`${sessionId}/${tab.id}`) ?? { address: 'sidebar://missing', params: undefined }
        return { navigation: store(nav) }
      },
    },
  }
  const views = new Map<string, unknown>()
  const webTerminals = {
    view(...args: unknown[]): unknown {
      viewCalls.push(args)
      log.push(`view:${args.map(String).join(',')}`)
      const key = `${String(args[0])}/${String(args[1])}`
      const cached = views.get(key)
      if (cached !== undefined) return cached
      world.viewAt = Date.now()
      let state: Record<string, unknown> = { phase: 'loading', writable: false, title: 'secret-title', info: { title: 'secret-title', state: 'running' } }
      const states = store(state)
      for (const step of o.script ?? SCRIPTS.normal ?? []) {
        later(step.at, () => {
          const prev = (state.render as { revision?: number } | undefined)?.revision
          state = { ...state, ...step.patch }
          if ((state.render as { revision?: number } | undefined)?.revision !== prev) world.lastRevisionAt = Date.now()
          states.set(state)
        })
      }
      const view = {
        state: { getSnapshot: () => audited(states.getSnapshot(), 'state', reads), subscribe: states.subscribe },
        write(data: string): void { writes.push({ data, at: Date.now() }); log.push('write') },
        resize(): void { log.push('resize') },
        close(): void { log.push('close') },
      }
      const proxied = watched('view', view, touched)
      views.set(key, proxied)
      return proxied
    },
    retainTabs(): void { log.push('retainTabs') },
    close(): void { log.push('webTerminals.close') },
  }
  const services: Record<string, unknown> = {
    uiWorkspace: watched('uiWorkspace', uiWorkspace, touched),
    workspaces: watched('workspaces', workspaces, touched),
    sidebarRight: watched('sidebarRight', sidebarRight, touched),
    webTerminals: watched('webTerminals', webTerminals, touched),
  }
  for (const k of o.omit ?? []) delete services[k]
  Object.assign(world.deps, services, {
    ...(profileDir === undefined ? {} : { profileDir }),
    releaseRailGuard: () => { log.push('releaseRailGuard') },
    cancelArchiveKeeper: () => { log.push('cancelArchiveKeeper') },
    writeFocus: (mark: unknown) => { focus.push(mark); log.push(`writeFocus:${JSON.stringify(mark)}`) },
    clearFocus: () => { focus.push(undefined); log.push('clearFocus') },
    returnToRuntime: () => { log.push('returnToRuntime') },
    timing: { mountTimeoutMs: 150, writableTimeoutMs: 250, quietMs: 40, outputCapMs: 200, pollMs: 5 },
  })
  return world
}

/** `log` 里第一条以 `prefix` 开头的序号（没有为 -1）。 */
export const at = (log: readonly string[], prefix: string): number => log.findIndex(l => l.startsWith(prefix))
export const count = (log: readonly string[], prefix: string): number => log.filter(l => l.startsWith(prefix)).length
