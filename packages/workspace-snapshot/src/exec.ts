/**
 * 包内的 git 调用入口：把「仓库 + 私有对象库 + 临时 index」翻译成 `buildGitCommand` 的固定环境，
 * 在仓库根跑命令，并提供结果判定的小工具。所有模块的 git 调用都经 `git()`，不各自拼命令行。
 */
import { buildGitCommand } from './command.ts'
import { isMissingObject, SnapshotError } from './errors.ts'
import type { GitRunner, GitRunResult } from './runner.ts'

export interface RepoInfo {
  /** 仓库顶层目录（git 报告的规范路径）。 */
  readonly root: string
  /** 本工作树的 git 目录（worktree 时为 `.git/worktrees/<name>`）。 */
  readonly gitDir: string
  /** 共享的 git 目录（worktree 时为主仓的 `.git`）。 */
  readonly commonDir: string
  /** 仓库对象目录：作 alternates 只读借用，从不写入。 */
  readonly objectsDir: string
  /** 工作区相对仓库根的 POSIX 路径；工作区即仓库根时为 `''`。 */
  readonly workdirRel: string
  /** `sha256(realpath(commonDir))` 的前 16 位 hex。 */
  readonly repoKey: string
}

/** 持久的私有对象目录（调用方决定路径，缺失时由 `takeSnapshot` 创建；从不 gc）。 */
export interface SnapshotStore {
  readonly objectsDir: string
}

export interface ExecOptions {
  readonly paths?: readonly string[]
  readonly drivers?: readonly string[]
  /** 临时 index（`GIT_INDEX_FILE`）。 */
  readonly indexFile?: string
  readonly signal?: AbortSignal
  readonly maxStdoutBytes?: number
  readonly stdoutFile?: string
  readonly stdin?: string
}

/** 在仓库根跑一条 git：写入落私有对象目录，读取经 alternates 借仓库对象。 */
export function git(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, args: readonly string[], o: ExecOptions = {}): Promise<GitRunResult> {
  const fixedEnv: Record<string, string> = { GIT_OBJECT_DIRECTORY: store.objectsDir, GIT_ALTERNATE_OBJECT_DIRECTORIES: repo.objectsDir }
  if (o.indexFile !== undefined) fixedEnv.GIT_INDEX_FILE = o.indexFile
  const cmd = buildGitCommand({
    args,
    ...(o.paths === undefined ? {} : { paths: o.paths }),
    ...(o.drivers === undefined ? {} : { drivers: o.drivers }),
    fixedEnv,
  })
  return runner.run(cmd.args, {
    cwd: repo.root,
    env: cmd.env,
    ...(o.signal === undefined ? {} : { signal: o.signal }),
    ...(o.maxStdoutBytes === undefined ? {} : { maxStdoutBytes: o.maxStdoutBytes }),
    ...(o.stdoutFile === undefined ? {} : { stdoutFile: o.stdoutFile }),
    ...(o.stdin === undefined ? {} : { stdin: o.stdin }),
  })
}

/** 非零退出即失败：对象缺失记 `snapshot_incomplete`，其余记 `git_failed`；输出被截断记 `output_too_large`。 */
export function ok(result: GitRunResult, what: string): GitRunResult {
  if (result.truncated) throw new SnapshotError('output_too_large', `${what}: output exceeded the cap`)
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim().slice(0, 500)
    throw new SnapshotError(isMissingObject(result.stderr) ? 'snapshot_incomplete' : 'git_failed', `${what} failed (${String(result.exitCode)}): ${detail}`)
  }
  return result
}

const decoder = new TextDecoder()

/** stdout 按 UTF-8 解码。 */
export function text(result: GitRunResult): string {
  return decoder.decode(result.stdout)
}

/** 对象 id 必须是完整的 hex（SHA-1 / SHA-256）：挡住把选项当 id 塞进命令行。 */
export function requireOid(oid: string, what: string): string {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) throw new SnapshotError('git_failed', `${what}: not an object id: ${JSON.stringify(oid)}`)
  return oid
}

/** 与 `oid` 同一哈希算法的空树（git 内置，不必在库里存在）。 */
export function emptyTreeOf(oid: string): string {
  return oid.length === 64
    ? '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321'
    : '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
}
