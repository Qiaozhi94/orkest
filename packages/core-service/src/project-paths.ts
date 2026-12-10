/**
 * F012（`FR-001`、`NFR-003`）—— 代码仓路径校验。只用 `node:fs`：不经 shell、不跑仓库内任何脚本。
 * BUG-20261109002：新建项目选中目录即检查——可写、是否 git 仓库；git 只看 `.git` 在不在，**不跑 git 进程**（#30）。
 * F042（`FR-001` / `FR-002` / `NFR-001`）：粘贴路径先规整（七步，纯字符串运算，对 UNC 路径不做任何文件系统访问），
 * 再按原因校验：不存在 / 读不到 / 不是目录 / 危险根（按 realpath）。四个入口共用 `resolveRepoPath`。
 */
import { constants, existsSync, readFileSync } from 'node:fs'
import { access, lstat, realpath, stat } from 'node:fs/promises'
import { homedir, hostname as osHostname } from 'node:os'
import { basename, dirname, isAbsolute, join, posix } from 'node:path'

import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'

export interface ResolvedRepoPath {
  /** 解析软链、worktree 后的真实路径。 */
  readonly real: string
  /** 取用户给的路径（规整后）的目录名：用户认得的是它，不是软链指向的地方。 */
  readonly name: string
}

/** 规整所需的服务端环境（启动时取一次，测试注入）。`wsl` 为 null 即不在 WSL；`distro` 缺省即在 WSL 但取不到发行版名。 */
export interface PathEnv {
  readonly wsl: { readonly distro?: string } | null
  readonly home: string
}

export type PathInputCode = 'invalid_input' | 'unc_unsupported' | 'wsl_other_distro' | 'wsl_distro_unknown' | 'windows_drive_path'
export type NormalizedInputPath =
  | { readonly ok: true; readonly path: string }
  /** `hint`：`windows_drive_path` 的换算建议（`/mnt/<盘符>/…`，不读 `wsl.conf`，只作建议；文案里同样写出）。 */
  | { readonly ok: false; readonly code: PathInputCode; readonly message: string; readonly hint?: string }

const errorCode = (error: unknown): string | undefined => (error as { code?: string } | null)?.code
const isGone = (error: unknown): boolean => errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR'

const WSL_HOSTS: ReadonlySet<string> = new Set(['wsl.localhost', 'wsl$'])
const DRIVE = /^([A-Za-z]):(?:[\\/]|$)/u
const SEPARATORS = /[\\/]+/u
const ASK_LINUX = '请粘贴服务端上的 Linux 路径（如 /home/…）'
const EMPTY = '请填写代码目录的绝对路径'

const fail = (code: PathInputCode, message: string, hint?: string): NormalizedInputPath =>
  (hint === undefined ? { ok: false, code, message } : { ok: false, code, message, hint })

/**
 * 粘贴路径的规整（spec FR-001 七步）。纯函数：不访问文件系统（NFR-001），UNC 只做字符串换算。
 * 返回的路径是服务端的绝对路径（未解析软链）；拒绝时带码与给用户看的文案（UX-001：不含内部术语、说下一步）。
 */
export function normalizeInputPath(raw: unknown, env: PathEnv): NormalizedInputPath {
  if (typeof raw !== 'string') return fail('invalid_input', EMPTY)
  // 1. 首尾空白与一对成对的引号
  let s = raw.trim()
  const quote = s[0]
  if (s.length >= 2 && (quote === '"' || quote === "'") && s.endsWith(quote)) s = s.slice(1, -1).trim()
  if (s === '') return fail('invalid_input', EMPTY)
  const shown = s
  // 2. file:// 前缀：去掉前缀后百分号解码，再按盘符 / 本机绝对路径 / WSL 主机分流；其余主机拒
  if (/^file:\/\//iu.test(s)) {
    let rest: string
    try {
      rest = decodeURIComponent(s.slice('file://'.length))
    } catch {
      return fail('invalid_input', `路径里的百分号编码不完整：${shown}`)
    }
    // 主机名 localhost（不区分大小写）就是本机：`file://localhost/…` 等同 `file:///…`（F042-CODE-006）
    const local = /^localhost(?=[\\/]|$)/iu.exec(rest)
    if (local !== null) {
      rest = rest.slice(local[0].length)
      if (rest === '') return fail('invalid_input', `需要绝对路径：${shown}`)
    }
    if (rest.startsWith('/')) {
      s = DRIVE.test(rest.slice(1)) ? rest.slice(1) : rest
    } else {
      const host = (rest.split(SEPARATORS)[0] ?? '').toLowerCase()
      if (host === '') return fail('invalid_input', `需要绝对路径：${shown}`)
      if (!WSL_HOSTS.has(host)) return fail('unc_unsupported', `不支持其它机器上的路径：${shown}。${ASK_LINUX}`)
      s = `//${rest}`
    }
  }
  // 3. / 4. UNC：反斜杠写法一律按 UNC；正斜杠写法只认 WSL 主机（`//home/u` 在 Linux 上仍是本机路径）
  if (/^[\\/][\\/]/u.test(s)) {
    const parts = s.slice(2).split(SEPARATORS)
    const wslHost = WSL_HOSTS.has((parts[0] ?? '').toLowerCase())
    if (s.startsWith('\\') || wslHost) {
      if (!wslHost || env.wsl === null) return fail('unc_unsupported', `不支持这种网络路径：${shown}。${ASK_LINUX}`)
      const distro = parts[1] ?? ''
      if (distro === '') return fail('invalid_input', `路径里缺少 WSL 发行版名：${shown}`)
      const current = env.wsl.distro
      if (current === undefined) return fail('wsl_distro_unknown', `认不出 Orkest 所在的 WSL 发行版名，没法换算这个路径。${ASK_LINUX}`)
      if (distro.toLowerCase() !== current.toLowerCase()) {
        return fail('wsl_other_distro', `这是发行版 ${distro} 的路径，Orkest 运行在发行版 ${current}。请选 ${current} 里的目录，或粘贴它的 Linux 路径`)
      }
      s = `/${parts.slice(2).filter(p => p !== '').join('/')}`
    }
  }
  // 5. 盘符路径：只给换算建议，不自动换算（automount 根可改）
  const drive = DRIVE.exec(s)
  if (drive !== null) {
    const rest = s.slice(2).split(SEPARATORS).filter(p => p !== '')
    const hint = [`/mnt/${(drive[1] as string).toLowerCase()}`, ...rest].join('/')
    return fail('windows_drive_path', `这是 Windows 盘符路径，Orkest 在 WSL 里读不到它。它在 WSL 里通常是 ${hint}，请确认后粘贴这个路径`, hint)
  }
  // 6. ~ 与 ~/…
  if (s === '~') s = env.home
  else if (s.startsWith('~/')) s = posix.join(env.home, s.slice(2))
  // 7. 末尾分隔符（/ 本身除外）
  if (s.length > 1) s = s.replace(/\/+$/u, '') || '/'
  if (s.includes('\0')) return fail('invalid_input', `路径里有非法字符：${shown}`)
  if (!isAbsolute(s)) return fail('invalid_input', `需要绝对路径：${shown}`)
  return { ok: true, path: s }
}

/** WSL 判定的探针（测试注入）。 */
export interface WslProbe {
  readonly env: Readonly<Record<string, string | undefined>>
  exists(path: string): boolean
  read(path: string): string | undefined
}

const SYSTEM_PROBE: WslProbe = {
  env: process.env,
  exists: (path) => existsSync(path),
  read: (path) => { try { return readFileSync(path, 'utf8') } catch { return undefined } },
}

/**
 * WSL 判定（spec FR-001）：`WSL_DISTRO_NAME` 在即 WSL 且取它为发行版名；否则 `WSLInterop` 在、或内核 osrelease 含
 * `microsoft`（不区分大小写）即 WSL、发行版未知；都不是即 null。
 */
export function detectWsl(probe: WslProbe = SYSTEM_PROBE): { readonly distro?: string } | null {
  const distro = probe.env.WSL_DISTRO_NAME
  if (distro !== undefined && distro !== '') return { distro }
  if (probe.exists('/proc/sys/fs/binfmt_misc/WSLInterop')) return {}
  if (/microsoft/iu.test(probe.read('/proc/sys/kernel/osrelease') ?? '')) return {}
  return null
}

/** WSL 下一个 Windows 盘在运行时里的真实挂载点（`/proc/mounts` 的 drvfs 行，不猜 `/mnt/<盘符>`）。 */
export interface WindowsDrive { readonly letter: string; readonly path: string }

/**
 * BUG-20261201001：运行时（dsh 宿主）所在的机器——目录选择写明「这是哪台机器上的目录」；WSL 下另列 Windows 盘的挂载点，
 * 供浏览器与运行时同机时直接进到 `/mnt/c` 一类位置去选。
 */
export interface RuntimeHost {
  readonly hostname: string
  /** 在 WSL 里运行；`distro` 缺省即取不到发行版名。 */
  readonly wsl?: { readonly distro?: string }
  /** 只在 WSL 里有；按盘符排序。 */
  readonly drives: readonly WindowsDrive[]
}

const unescapeMount = (s: string): string => s.replace(/\\([0-7]{3})/gu, (_, o: string) => String.fromCharCode(Number.parseInt(o, 8)))

/**
 * 从 `/proc/mounts` 正文里取 drvfs 挂载（WSL2 是 `9p` + `aname=drvfs`，WSL1 是 `drvfs`）：盘符取挂载源（`C:\`，八进制转义已还原），
 * 取不到再看选项里的 `path=C:\`。同一盘符只取第一条。
 */
export function drvfsDrivesOf(mounts: string): readonly WindowsDrive[] {
  const seen = new Map<string, string>()
  for (const line of mounts.split('\n')) {
    const [rawSource, rawTarget, fstype, options = ''] = line.split(' ')
    if (rawSource === undefined || rawTarget === undefined || fstype === undefined) continue
    if (fstype !== 'drvfs' && !/(?:^|[,;])aname=drvfs(?:[,;]|$)/u.test(options)) continue
    const letter = (/^([A-Za-z]):/u.exec(unescapeMount(rawSource)) ?? /(?:^|[,;])path=([A-Za-z]):/u.exec(options))?.[1]?.toUpperCase()
    const target = unescapeMount(rawTarget)
    if (letter === undefined || !target.startsWith('/') || seen.has(letter)) continue
    seen.set(letter, target)
  }
  return [...seen].sort(([a], [b]) => a.localeCompare(b)).map(([letter, path]) => ({ letter, path }))
}

/** 运行时所在机器的事实（测试注入 `read` / `hostname`）。挂载表每次现读：盘可以在运行中挂上。 */
export function runtimeHostOf(wsl: PathEnv['wsl'], probe: { readonly hostname?: () => string; readonly read?: (path: string) => string | undefined } = {}): RuntimeHost {
  const hostname = (probe.hostname ?? osHostname)()
  if (wsl === null) return { hostname, drives: [] }
  const read = probe.read ?? SYSTEM_PROBE.read
  return { hostname, wsl, drives: drvfsDrivesOf(read('/proc/mounts') ?? '') }
}

let processPathEnv: PathEnv | undefined
/** 本进程的规整环境：首次使用时取一次（WSL 判定读 `/proc`，主目录取当前用户）。 */
export function defaultPathEnv(): PathEnv {
  processPathEnv ??= { wsl: detectWsl(), home: homedir() }
  return processPathEnv
}

/** 危险根的封闭名单（spec FR-002），另加 `/mnt/<单个字母>` 与服务端主目录本身。 */
const DANGEROUS_ROOTS: readonly string[] = Object.freeze(['/', '/home', '/root', '/var', '/etc', '/tmp', '/usr', '/opt', '/mnt'])
const MNT_DRIVE = /^\/mnt\/[A-Za-z]$/u
let fixedRealRoots: Promise<ReadonlySet<string>> | undefined

/** 名单本身也取 realpath（如 `/tmp` 是链接的系统），与输入的 realpath 两边比。 */
async function dangerousSet(home: string): Promise<ReadonlySet<string>> {
  fixedRealRoots ??= Promise.all(DANGEROUS_ROOTS.map(p => realpath(p).catch(() => p))).then(r => new Set([...DANGEROUS_ROOTS, ...r]))
  const set = new Set(await fixedRealRoots)
  set.add(home)
  set.add(await realpath(home).catch(() => home))
  return set
}

const isDangerous = (path: string, set: ReadonlySet<string>): boolean => set.has(path) || MNT_DRIVE.test(path)

/**
 * 规整 → realpath → 危险根 → 是目录 → 可读（spec FR-002）。目录不存在（ENOENT / ENOTDIR）报 `path_not_found`，
 * 其它读取错误（EACCES 等）报 `path_not_readable`；文案里的路径是规整后的 Linux 路径。
 */
export async function resolveRepoPath(path: unknown, env: PathEnv = defaultPathEnv()): Promise<ResolvedRepoPath | Rejection> {
  const normalized = normalizeInputPath(path, env)
  if (!normalized.ok) return reject(normalized.code, normalized.message)
  const target = normalized.path
  const dangerous = await dangerousSet(env.home)
  const refuse = (p: string): Rejection => reject('dangerous_root', `不能把 ${p} 当作项目目录：它是系统目录或主目录本身，范围太大。请选择具体的代码目录`)
  const unreadable = (): Rejection => reject('path_not_readable', `读不到这个目录（没有权限或无法访问）：${target}`)
  let real: string
  try {
    real = await realpath(target)
  } catch (error) {
    if (!isGone(error)) return unreadable()
    // 不存在的 `/mnt/<盘符>` 一类：照字面也是危险根（存在的已按 realpath 判）
    const lexical = posix.normalize(target).replace(/(.)\/+$/u, '$1')
    return isDangerous(lexical, dangerous) ? refuse(lexical) : reject('path_not_found', `目录不存在：${target}`)
  }
  if (isDangerous(real, dangerous)) return refuse(real)
  try {
    if (!(await stat(real)).isDirectory()) return reject('path_not_directory', `不是目录：${target}`)
    await access(real, constants.R_OK | constants.X_OK)
  } catch (error) {
    return isGone(error) ? reject('path_not_found', `目录不存在：${target}`) : unreadable()
  }
  return { real, name: basename(target) || real }
}

/** 目录**确实不存在**才算移走（FR-003）；权限等别的读取错误不算，不能借此解锁主目录。 */
export async function directoryGone(path: string): Promise<boolean> {
  try { await stat(path); return false } catch (error) { return isGone(error) }
}

/**
 * BUG-20261202002：记录的路径还能当目录用、但真实路径不是它本身（profile 换机后 `/home/<u>` 或 `~/projects` 是符号链接）时，
 * 返回真实路径；路径不在、不是目录、或真实路径就是它，返回 undefined。
 */
export async function relinkedTargetOf(path: string): Promise<string | undefined> {
  const real = await realpath(path).catch(() => undefined)
  if (real === undefined || real === path) return undefined
  return await directoryAvailable(real) ? real : undefined
}

/** 现在能不能当目录用（代码仓状态、派工前检查）。 */
export async function directoryAvailable(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory() } catch { return false }
}

/** 目录与 git 的关系：仓库根（`.git` 是目录，或 worktree 的 `.git` 文件）、在某个仓库里面、不在任何仓库里。 */
export type DirectoryGitFact = { readonly kind: 'repo_root' } | { readonly kind: 'inside_repo'; readonly root: string } | { readonly kind: 'none' }

export interface DirectoryFacts {
  /** 当前进程（即成员）能不能在这里写文件。 */
  readonly writable: boolean
  readonly git: DirectoryGitFact
}

const present = async (path: string): Promise<boolean> => { try { await lstat(path); return true } catch { return false } }

/** 只读检查一个已解析的真实目录（BUG-20261109002）。 */
export async function directoryFactsOf(real: string): Promise<DirectoryFacts> {
  const writable = await access(real, constants.W_OK).then(() => true, () => false)
  for (let d = real; ; d = dirname(d)) {
    if (await present(join(d, '.git'))) return { writable, git: d === real ? { kind: 'repo_root' } : { kind: 'inside_repo', root: d } }
    if (dirname(d) === d) return { writable, git: { kind: 'none' } }
  }
}
