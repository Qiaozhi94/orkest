/**
 * F015：快照后端的内存替身（测时序、超时与幂等；真实 git 的行为由 workspace-snapshot 库包与集成用例测）。
 *
 * 每次 `snapshot` 记一条日志（标签 = `before:<执行>` / `after:<执行>`），返回递增的树 id。可挂起下一次快照、
 * 注入失败，并在快照开始时调一个钩子（用例据此确认「快照开始时执行器还没收到指令」）。
 */
import type { BackendLocation, RepoRef, SnapshotBackend } from '../../src/workspace-backend.ts'
import { SnapshotFailure } from '../../src/workspace-backend.ts'

export type FakeLocation = { readonly ok: true; readonly repo: { readonly repoKey: string; readonly workdirRel: string } } | Extract<BackendLocation, { ok: false }>

export class FakeSnapshotBackend implements SnapshotBackend {
  /** 定位结果（`workspace` / `root` 由 `locate` 按传入目录补上）。 */
  location: FakeLocation = { ok: true, repo: { repoKey: 'repo0000000000aa', workdirRel: '' } }
  /** 快照日志：`start:<标签>` / `done:<标签>` / `aborted:<标签>`。 */
  readonly log: string[] = []
  /** 树里的文件（`<tree>:<path>` → 条目），用例按需预置。 */
  readonly entries = new Map<string, { mode: string; blob: string; size: number }>()
  /** 变更清单（`<before>..<after>` → 清单），用例按需预置；读接口的调用记在 `reads`。 */
  readonly changes = new Map<string, { files: { path: string; status: 'added' | 'modified' | 'deleted' | 'renamed'; added: number; deleted: number; outsideWorkspace?: true }[] }>()
  readonly reads: string[] = []
  /** 每次快照开始时调用（用例记录当时执行器收到的调用数）。 */
  onSnapshot: ((label: string) => void) | undefined
  private n = 0
  private readonly gates: Promise<void>[] = []
  private failure: SnapshotFailure['code'] | undefined

  /** 挂起下一次快照，直到返回的放行函数被调用（被 abort 时立即以 aborted 结束）。 */
  hold(): () => void {
    let release!: () => void
    this.gates.push(new Promise<void>(resolve => { release = resolve }))
    return () => { release() }
  }

  failNext(code: SnapshotFailure['code']): void {
    this.failure = code
  }

  count(prefix: string): number {
    return this.log.filter(l => l.startsWith(`done:${prefix}`)).length
  }

  /** 下一次 locate 挂起直到放行（被 abort 时以 git_unavailable 结束）；`locateQueue` 依次给出结果，用完回到 `location`。 */
  locateGate: Promise<void> | undefined
  readonly locateQueue: FakeLocation[] = []
  locateCalls = 0

  async locate(workspace: string, signal?: AbortSignal): Promise<BackendLocation> {
    this.locateCalls++
    const gate = this.locateGate
    if (gate !== undefined) {
      this.locateGate = undefined
      const aborted = new Promise<'aborted'>(resolve => { signal?.addEventListener('abort', () => { resolve('aborted') }, { once: true }) })
      if (await Promise.race([gate.then(() => 'released' as const), aborted]) === 'aborted') return { ok: false, reason: 'git_unavailable', detail: 'aborted' }
    }
    const found = this.locateQueue.shift() ?? this.location
    return found.ok ? { ok: true, repo: { ...found.repo, workspace, root: workspace } } : found
  }

  async snapshot(_repo: RepoRef, opts: { signal?: AbortSignal; label: string }): Promise<{ tree: string }> {
    this.log.push(`start:${opts.label}`)
    this.onSnapshot?.(opts.label)
    const gate = this.gates.shift()
    if (gate !== undefined) {
      const aborted = new Promise<never>((_, reject) => {
        if (opts.signal?.aborted === true) reject(new SnapshotFailure('aborted', 'aborted'))
        opts.signal?.addEventListener('abort', () => { reject(new SnapshotFailure('aborted', 'aborted')) }, { once: true })
      })
      try { await Promise.race([gate, aborted]) } catch (error) { this.log.push(`aborted:${opts.label}`); throw error }
    }
    const failure = this.failure
    this.failure = undefined
    if (failure !== undefined) throw new SnapshotFailure(failure, `injected ${failure}`)
    this.log.push(`done:${opts.label}`)
    return { tree: `tree${String(++this.n).padStart(4, '0')}` }
  }

  async treeEntry(_repo: RepoRef, tree: string, path: string): Promise<{ mode: string; blob: string; size: number } | undefined> {
    return this.entries.get(`${tree}:${path}`)
  }

  async readBlob(_repo: RepoRef, blob: string): Promise<Uint8Array> {
    this.reads.push(`blob:${blob}`)
    return new TextEncoder().encode(`content of ${blob}`)
  }

  async listChanges(_repo: RepoRef, before: string, after: string) {
    this.reads.push(`changes:${before}..${after}`)
    const files = this.changes.get(`${before}..${after}`)?.files ?? []
    return { files, total: files.length, added: files.reduce((n, f) => n + f.added, 0), deleted: files.reduce((n, f) => n + f.deleted, 0) }
  }

  async fileDiff(_repo: RepoRef, before: string | undefined, after: string, path: string) {
    this.reads.push(`diff:${before ?? '-'}..${after}:${path}`)
    return { kind: 'text' as const, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }], coarse: false }
  }

  async writePatch(_repo: RepoRef, before: string, after: string, direction: 'forward' | 'reverse', paths: readonly string[] | undefined) {
    this.reads.push(`patch:${direction}:${before}..${after}:${(paths ?? ['*']).join(',')}`)
    return { ok: true as const, bytes: 42 }
  }

  async restorePreview(_repo: RepoRef, _before: string, _after: string, paths: readonly string[]) {
    this.reads.push(`restore:${paths.join(',')}`)
    return paths.map(path => ({ path, diff: { kind: 'text' as const, hunks: [], coarse: false }, modifiedSinceAfter: false }))
  }
}
