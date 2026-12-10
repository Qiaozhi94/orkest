/**
 * F043 测试替身：内存草稿端口（design §8「草稿端口与测试夹具」）。缺省根 `/scratch`，不落盘、不碰 git；
 * 需要真实读写文件的用例改注入 `createScratchPort`（以临时目录为根的真实落盘端口，F043-DOC-017）。
 */
import type { ScratchPort, ScratchPrepared, ScratchRoot } from '../../src/scratch-port.ts'

export interface FakeScratch extends ScratchPort {
  /** 已「存在」的目录（`prepare` 过且没被 `remove`）。 */
  readonly dirs: Set<string>
  /** 每次 `prepare` 的入参（按调用顺序）。 */
  readonly prepared: string[]
  /** 模拟用户删掉某个草稿目录。 */
  remove(path: string): void
  /** 改根（模拟改 `scratchRoot`）；`undefined` = 没有可用的根。 */
  setRoot(path: string | undefined): void
  /** 让之后的 `prepare` 失败（`inside_git` / `mkdir_failed`）；`undefined` 恢复。 */
  failWith(reason: 'inside_git' | 'mkdir_failed' | undefined): void
}

/** @param root - 草稿根；`null` = 没有可用的根（不能用 `undefined`：缺省参数会把它换回 `/scratch`）。 */
export function fakeScratch(root: string | null = '/scratch'): FakeScratch {
  let current: string | undefined = root ?? undefined
  let failure: 'inside_git' | 'mkdir_failed' | undefined
  const dirs = new Set<string>()
  const prepared: string[] = []
  return {
    dirs, prepared,
    root: (): ScratchRoot => { const now = current; return now === undefined ? { ok: false, reason: 'no_root', detail: '没有可用的草稿根（测试）' } : { ok: true, path: now } },
    prepare: async (path: string): Promise<ScratchPrepared> => {
      prepared.push(path)
      if (failure === 'inside_git') return { ok: false, reason: 'inside_git', path, repoRoot: '/repo', detail: `草稿目录位于 git 仓库 /repo 内：${path}` }
      if (failure === 'mkdir_failed') return { ok: false, reason: 'mkdir_failed', path, detail: `草稿目录建不出来：${path}` }
      const created = !dirs.has(path)
      dirs.add(path)
      return { ok: true, path, created }
    },
    remove: path => { dirs.delete(path) },
    setRoot: path => { current = path },
    failWith: reason => { failure = reason },
  }
}
