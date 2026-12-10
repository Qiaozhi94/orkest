/**
 * git 调用的统一约束（design §4，DQ-002 实测）——本包每一条 git 命令都经 `buildGitCommand` 构造。
 *
 * 环境：子进程的基底是 seam 清洗过的父环境（上游 `scrubbedParentEnv`：去掉名含 KEY|PASSWORD|SECRET|TOKEN 与 `DSH_*`
 * 的变量），之上依次合并调用方 env（去掉保留键）→ 对象目录 / 临时 index → `GIT_FIXED_ENV`，**固定项最后合并**，
 * 调用方顶不掉。父环境里遗留的仓库定位类变量（`GIT_DIR` 等，比如 dsh 从 git hook 里被拉起）由执行器墓碑掉
 * （`AMBIENT_GIT_VARS`），不让它们把快照引到别的仓库或别的 index。
 *
 * 命令级覆盖（`GIT_CONFIG_COUNT=0` 只清空命令级配置项，挡不住仓库 / 全局 / 系统配置）：每条命令在子命令之前带
 * `-c core.splitIndex=false -c core.fsmonitor=false -c core.hooksPath=/dev/null`；拍快照时另对 `git config --get-regexp`
 * 列出的每个 filter 驱动加 `-c filter.<d>.clean= -c filter.<d>.process= -c filter.<d>.required=false`——否则 split index
 * 往 `$GIT_DIR` 写 `sharedindex.*`、git-lfs 一类的 clean 过滤器往 `.git/lfs` 写对象，用户仓库被悄悄改写；`hooksPath`
 * 不置空时，写临时 index 的 `add` / `read-tree` 照样调用仓库的 `post-index-change` 等 hook（`.git/hooks` 或仓库配置的
 * `core.hooksPath`）——成员写进 hook 的命令会在宿主进程里不经审批地执行（F015-CODE-001）。
 *
 * 路径：任何带路径的调用一律把路径放在 `--` 之后，且 `GIT_LITERAL_PATHSPECS=1`，路径不会被当作选项或 pathspec magic。
 */
import { SnapshotError } from './errors.ts'

/** 最后合并的固定环境（上游 GitRunner 的四项 + 字面 pathspec）。 */
export const GIT_FIXED_ENV: Readonly<Record<string, string>> = Object.freeze({
  GIT_CONFIG_COUNT: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
  GIT_LITERAL_PATHSPECS: '1',
})

/** 每条命令都带的命令级覆盖（`-c` 在子命令之前）。`/dev/null` 不是目录，任何 hook 都找不到、不会运行。 */
export const CORE_OVERRIDES: readonly string[] = Object.freeze([
  '-c', 'core.splitIndex=false', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
])

/**
 * 只能由本库设定的 git 环境变量：调用方 env 里的同名键被丢弃，父环境里遗留的同名键由执行器墓碑掉。
 * 它们决定 git 读写哪个仓库 / index / 对象库、配置从哪来、pathspec 怎么解释。
 */
export const AMBIENT_GIT_VARS: readonly string[] = Object.freeze([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_INDEX_VERSION', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_QUARANTINE_PATH', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_EXTERNAL_DIFF', 'GIT_DIFF_OPTS',
  'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS', 'GIT_REPLACE_REF_BASE', 'GIT_NO_REPLACE_OBJECTS',
  'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE',
])

const RESERVED = new Set<string>([...AMBIENT_GIT_VARS, ...Object.keys(GIT_FIXED_ENV)])

/**
 * 拍快照时对每个已配置 filter 驱动的覆盖：clean / process 置空、required=false——过滤器不运行，重新哈希的文件按未经
 * clean 的工作区内容入库。
 *
 * 已知限制（F015-CODE-010）：这**不是**「快照存盘上原始字节」。`.gitattributes` 的 `text` / `eol` / `working-tree-encoding`
 * / `ident` 与 `core.autocrlf` 的转换照常进行，快照 blob 与用户自己 `git add` 得到的一致（与 HEAD、前后快照同一口径），
 * 但可能与盘上字节的换行 / 编码不同——从快照登记的交付件 revision 内容因此可能与交付文件不同。不用 `GIT_ATTR_SOURCE`
 * 中和：stat 干净的条目沿用 index 里规范化过的 blob、只有重新哈希的条目存原始字节，口径混杂、差异整文件按换行变化；
 * 且 `$GIT_DIR/info/attributes` 仍生效、该变量要 git ≥ 2.40。
 */
export function filterOverrides(drivers: readonly string[]): string[] {
  const out: string[] = []
  for (const d of drivers) {
    // `-c` 在第一个 `=` 处切分键值：驱动名带 `=` 或换行就覆盖不了，fail closed（不拍快照）而不是放过它
    if (d.includes('=') || d.includes('\n')) {
      throw new SnapshotError('git_failed', `filter driver ${JSON.stringify(d)} cannot be overridden on the command line`)
    }
    out.push('-c', `filter.${d}.clean=`, '-c', `filter.${d}.process=`, '-c', `filter.${d}.required=false`)
  }
  return out
}

/**
 * 解析 `git config -z --name-only --get-regexp '^filter\..*\.(clean|process|required)$'` 的输出为驱动名（去重、保序）。
 * 带 `required` 是为了只有 smudge、`required=true` 的驱动（F015-CODE-009）：它没有 clean，不覆盖 `required` 时 `add` 以
 * 「clean filter failed」中止，该仓库每次快照都失败。
 */
export function parseFilterDrivers(stdout: string): string[] {
  const drivers: string[] = []
  for (const key of stdout.split('\0')) {
    const m = /^filter\.(.+)\.(?:clean|process|required)$/s.exec(key)
    if (m !== null && !drivers.includes(m[1] as string)) drivers.push(m[1] as string)
  }
  return drivers
}

/** 列出 filter 驱动的那条命令的参数（子命令及其后）。 */
export const FILTER_DRIVER_QUERY: readonly string[] = Object.freeze(['config', '-z', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process|required)$'])

export interface CommandSpec {
  /** 子命令与选项（不含 `git`、不含路径）。 */
  readonly args: readonly string[]
  /** 路径：放在 `--` 之后；不给则不加 `--`。 */
  readonly paths?: readonly string[]
  /** 拍快照时要置空的 filter 驱动。 */
  readonly drivers?: readonly string[]
  /** 调用方 env（保留键被丢弃）。 */
  readonly env?: Readonly<Record<string, string>>
  /** 本库设定的对象目录 / 临时 index（`GIT_OBJECT_DIRECTORY` / `GIT_ALTERNATE_OBJECT_DIRECTORIES` / `GIT_INDEX_FILE`）。 */
  readonly fixedEnv?: Readonly<Record<string, string>>
}

export interface GitCommand {
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

/** 按统一约束构造一条 git 命令：`[...CORE_OVERRIDES, ...filter 覆盖, ...args, '--', ...paths]`，env 固定项最后合并。 */
export function buildGitCommand(spec: CommandSpec): GitCommand {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(spec.env ?? {})) if (!RESERVED.has(k)) env[k] = v
  Object.assign(env, spec.fixedEnv ?? {}, GIT_FIXED_ENV)
  const args = [...CORE_OVERRIDES, ...filterOverrides(spec.drivers ?? []), ...spec.args]
  if (spec.paths !== undefined) args.push('--', ...spec.paths)
  return { args, env }
}
