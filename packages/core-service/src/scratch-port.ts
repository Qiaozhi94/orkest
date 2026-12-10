/**
 * F043（`FR-004`，`NFR-002`；design §2「核对 git 工作树」、§5）—— 草稿目录的落盘端口。
 *
 * - 草稿根：插件配置 `scratchRoot`，否则 profile 数据根下的 `orkest/scratch`；都没有即 `no_root`，**不退回**临时目录、全局目录
 *   或启动目录（与 #16 zcode 私有库同一原则）。
 * - 准备一个草稿目录：先从它的**父目录**（不存在就取最近一个已存在的上级）按真实路径向上找 `.git`（文件或目录），命中即
 *   `inside_git`、不建目录；草稿目录自身的 `.git`（成员 `git init`）放行（F043-DOC-004）。再 `mkdir -p`（0700）、取真实路径。
 *   不看 `GIT_DIR` 等环境变量（#30 库包把它们墓碑掉，F043-DOC-010），不起任何子进程（#1）。
 * - 端口在 `DispatchDeps` 上是必填：漏接线即编译失败——缺端口绝不退回全局目录，也不当作旧工作（F043-DOC-006）。
 */
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

export type ScratchRoot =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: 'no_root'; readonly detail: string }

export type ScratchPrepared =
  | { readonly ok: true; readonly path: string; readonly created: boolean }
  | { readonly ok: false; readonly reason: 'mkdir_failed' | 'inside_git'; readonly path: string; readonly repoRoot?: string; readonly detail: string }

export interface ScratchPort {
  /** 草稿根（只读、不阻塞：产品端口只读缓存，真实路径在后台取或由 `prepare` 回填，不建目录）。 */
  root(): ScratchRoot
  /** 确保草稿目录存在且不在别的 git 工作树内；`created` = 本次新建（含被删后重建）。 */
  prepare(path: string): Promise<ScratchPrepared>
}

export const NO_SCRATCH_ROOT = '没有可用的草稿根：插件配置 scratchRoot 为空，宿主也没有提供 profile 数据目录'

/** 草稿根取值：配置优先，其次 `<profile 数据根>/orkest/scratch`；相对路径不收（不按启动目录解释）。 */
export function scratchRootOf(configured: string | undefined, profileDir: string | undefined): ScratchRoot {
  const trimmed = configured?.trim()
  if (trimmed !== undefined && trimmed !== '') {
    return isAbsolute(trimmed) ? { ok: true, path: trimmed } : { ok: false, reason: 'no_root', detail: `scratchRoot 需要绝对路径：${trimmed}` }
  }
  return profileDir === undefined || profileDir === '' ? { ok: false, reason: 'no_root', detail: NO_SCRATCH_ROOT } : { ok: true, path: join(profileDir, 'orkest', 'scratch') }
}

const exists = (p: string): Promise<boolean> => lstat(p).then(() => true, () => false)

/** 最近一个已存在的上级目录（含自身）的真实路径。 */
async function nearestExistingReal(path: string): Promise<string> {
  for (let dir = path; ; dir = dirname(dir)) {
    const real = await realpath(dir).catch(() => undefined)
    if (real !== undefined) return real
    if (dirname(dir) === dir) return dir
  }
}

/** 从 `start`（真实路径）向上找 `.git`；返回所在目录。 */
export async function enclosingGitRoot(start: string): Promise<string | undefined> {
  for (let dir = start; ; dir = dirname(dir)) {
    if (await exists(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return undefined
  }
}

/** 准备草稿目录（产品实现）。 */
export async function prepareScratchDir(path: string): Promise<ScratchPrepared> {
  const repoRoot = await enclosingGitRoot(await nearestExistingReal(dirname(path)))
  if (repoRoot !== undefined) return { ok: false, reason: 'inside_git', path, repoRoot, detail: `草稿目录位于 git 仓库 ${repoRoot} 内：${path}` }
  // F043-CODE-009：草稿目录自身是符号链接时，先按链接目标判（命中即拒、不建）；悬空链接建不出来。
  const link = await lstat(path).then(st => st.isSymbolicLink(), () => false)
  if (link) {
    const target = await realpath(path).catch(() => undefined)
    if (target === undefined) return { ok: false, reason: 'mkdir_failed', path, detail: `草稿目录是指向不存在位置的符号链接：${path}` }
    const targetRepo = await enclosingGitRoot(dirname(target))
    if (targetRepo !== undefined) return { ok: false, reason: 'inside_git', path: target, repoRoot: targetRepo, detail: `草稿目录位于 git 仓库 ${targetRepo} 内：${target}` }
  }
  const existed = await exists(path)
  try {
    await mkdir(path, { recursive: true, mode: 0o700 })
    const real = await realpath(path)
    // 真实路径可能经符号链接落进别的仓库：按真实路径的父目录再核一次。
    const realRepo = await enclosingGitRoot(dirname(real))
    if (realRepo !== undefined) return { ok: false, reason: 'inside_git', path: real, repoRoot: realRepo, detail: `草稿目录位于 git 仓库 ${realRepo} 内：${real}` }
    return { ok: true, path: real, created: !existed }
  } catch (error) {
    return { ok: false, reason: 'mkdir_failed', path, detail: `草稿目录建不出来：${path}（${error instanceof Error ? error.message : String(error)}）` }
  }
}

/**
 * 产品端口：根取值现读（改 `scratchRoot` 后新作用域即用新根）。`root()` **只读缓存、从不同步碰文件系统**（F043-CODE-014：任务列表每个
 * 待创建行都会调它，根在挂死的网络盘上时同步 realpath 会卡住整个进程）：某个根第一次被读到时在后台异步取一次它的真实路径；每次
 * `prepare` 成功后按实际建出的目录回填。根是符号链接、运行中改了指向时缓存不失效，要重启插件才按新指向取（F043-CODE-015；已记录的作用域用记录值，不受影响）。缓存命中前给原样的根——预览的待创建路径
 * 在那之前可能不是真实路径，交付写下的始终是 `prepare` 的真实路径（F043-CODE-010）。
 */
export function createScratchPort(root: () => ScratchRoot): ScratchPort {
  const real = new Map<string, string>()
  const warming = new Set<string>()
  const warm = (path: string): void => {
    if (real.has(path) || warming.has(path)) return
    warming.add(path)
    void realpath(path).then(r => { real.set(path, r) }, () => undefined).finally(() => { warming.delete(path) })
  }
  return {
    root: () => {
      const r = root()
      if (!r.ok) return r
      const hit = real.get(r.path)
      if (hit === undefined) warm(r.path)
      return { ok: true, path: hit ?? r.path }
    },
    prepare: async path => {
      const out = await prepareScratchDir(path)
      const r = root()
      // 回填：建出的目录就在当前根下时，它的父目录就是根的真实路径。
      if (out.ok && r.ok && (dirname(path) === r.path || dirname(path) === real.get(r.path))) real.set(r.path, dirname(out.path))
      return out
    },
  }
}
