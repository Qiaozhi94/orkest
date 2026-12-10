/**
 * OpenCode 2.x 的 Orkest 私有配置目录（F040 design §4「私有配置目录」；照 #16 先例）。
 *
 * `OPENCODE_CONFIG_DIR` 指向这里：用户配置目录的 `plugins/` 不加载，非插件资产（`AGENTS.md` 与 skills / commands / agents
 * 单复数目录）以符号链接带进来，不复制任何文件（#9）。规则（文档检视 F040-DOC-018 / 019 / 021）：
 * - 根目录 = 插件配置 `configRoot`，否则 profile 数据根下 `orkest/opencode-config/`；都没有即拒绝，不退回临时目录；0700；
 * - **只建不改**：按链接集合摘要建 `v1-<摘要>/`（临时目录 `.tmp-*` 填好后 `rename`；目标已存在即核对内容后复用、从不修改，内容不符即不可用，F040-CODE-003）；
 * - **重叠即拒绝**：根目录等于 `$HOME` / `~/.config` 或是其祖先；根目录与用户配置目录任一方向重叠；
 *   根目录里出现 `v1-*` / `.tmp-*` 以外的条目（`configRoot` 指到了别人的目录）——都拒绝，且不碰任何文件；
 * - **只删自己的**：清扫只删全部条目都是符号链接、超过 7 天、不是当前摘要的目录，`unlink` 不跟随链接。
 */

import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rmdir, symlink, unlink, utimes } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

import { isolationUnavailable } from './config-sources.ts'
import type { DeclaredAgent } from './config-sources.ts'

/** 带进私有目录的用户资产（单复数目录 OpenCode 都加载，round3 `DOC019`）。 */
export const LINKED_ASSETS = ['AGENTS.md', 'agents', 'agent', 'commands', 'command', 'skills', 'skill'] as const
/** markdown agent 所在目录。 */
export const MARKDOWN_AGENT_DIRS = ['agents', 'agent'] as const
export const SWEEP_AGE_MS = 7 * 24 * 60 * 60_000

const DIGEST_DIR = /^v1-[0-9a-f]{16}$/u
const TMP_PREFIX = '.tmp-'
/** F040-CODE-015：深度探测的工作目录名（私有配置根目录下）。 */
export const PROBE_DIR = '.probe'

/** 准备好的私有配置目录。 */
export interface PrivateConfigDir {
  readonly dir: string
  readonly digest: string
  /** 带进来的资产名。 */
  readonly linked: readonly string[]
  /** 链接进来的 markdown agent（注入名单的一部分）。 */
  readonly markdownAgents: readonly DeclaredAgent[]
}

const lstatOrUndefined = (path: string): Promise<Stats | undefined> => lstat(path).catch(() => undefined)
/**
 * 真实路径：存在即 realpath；不存在时对最近的已存在祖先取 realpath 再接上其余段（F040-CODE-021：上级是链接时 `resolve` 看不出重叠）。
 */
async function realOrResolved(path: string): Promise<string> {
  const absolute = resolve(path)
  const rest: string[] = []
  let current = absolute
  for (;;) {
    const real = await realpath(current).catch(() => undefined)
    if (real !== undefined) return rest.length === 0 ? real : join(real, ...rest.reverse())
    const parent = dirname(current)
    if (parent === current) return absolute
    rest.push(basename(current))
    current = parent
  }
}
const within = (ancestor: string, path: string): boolean => path === ancestor || path.startsWith(ancestor.endsWith(sep) ? ancestor : ancestor + sep)

/**
 * 准备私有配置目录（不存在就建；已有同摘要目录即复用）。
 * @param input.root - 根目录（缺省 = 没有可用根目录）。
 * @param input.userDir - 用户配置目录。
 * @param input.home - 用户家目录。
 * @throws ExecutorServiceError 根目录缺失 / 重叠 / 有陌生条目。
 */
export async function preparePrivateConfigDir(input: { readonly root: string | undefined; readonly userDir: string; readonly home: string }): Promise<PrivateConfigDir> {
  if (input.root === undefined || input.root.trim() === '') throw isolationUnavailable('没有可用的私有配置目录（插件配置 configRoot 未设、宿主也没有 profile 数据根），不退回临时目录')
  const root = await guardRoot(input.root, input.userDir, input.home)
  const { links, digest } = await linkPlanOf(input.userDir)
  const dir = join(root, `v1-${digest}`)
  if ((await lstatOrUndefined(dir))?.isDirectory() !== true) await buildAtomically(root, dir, links)
  else {
    await verifyContents(dir, links)
    // F040-CODE-002：复用即刷新 mtime——摘要目录建后不改，不刷新的话用着的目录 7 天后会被启动清扫当成旧目录删掉。
    const now = new Date()
    await utimes(dir, now, now)
  }
  return { dir, digest, linked: links.map(([name]) => name), markdownAgents: await markdownAgentsOf(input.userDir) }
}

/** 要带进来的链接（名字 → 用户配置目录里的目标）与它们的摘要。 */
async function linkPlanOf(userDir: string): Promise<{ readonly links: [string, string][]; readonly digest: string }> {
  const links: [string, string][] = []
  for (const name of LINKED_ASSETS) if ((await lstatOrUndefined(join(userDir, name))) !== undefined) links.push([name, join(userDir, name)])
  return { links, digest: createHash('sha256').update(links.map(([name, target]) => `${name}\0${target}\n`).join('')).digest('hex').slice(0, 16) }
}

/** 当前链接集合的摘要（F040-CODE-002：启动清扫据此保留当前目录）。 */
export async function privateDirDigestOf(userDir: string): Promise<string> {
  return (await linkPlanOf(userDir)).digest
}

/** 建根目录（0700）并做重叠与陌生条目检查；返回根目录的真实路径。 */
async function guardRoot(rootPath: string, userDir: string, home: string): Promise<string> {
  const [homeReal, configReal, userReal, rootResolved] = await Promise.all([realOrResolved(home), realOrResolved(join(home, '.config')), realOrResolved(userDir), realOrResolved(rootPath)])
  // 先判重叠再建目录：配错时连空目录都不留在用户目录里。
  const overlap = (root: string): string | undefined => {
    if (within(root, homeReal) || within(root, configReal)) return `私有配置目录 ${root} 等于家目录 / ~/.config 或是它们的上级`
    if (within(root, userReal) || within(userReal, root)) return `OpenCode 私有配置目录与用户配置目录重叠（${root} ↔ ${userReal}）`
    return undefined
  }
  const early = overlap(rootResolved)
  if (early !== undefined) throw isolationUnavailable(early)
  await mkdir(rootPath, { recursive: true, mode: 0o700 })
  const root = await realpath(rootPath)
  const late = overlap(root)
  if (late !== undefined) throw isolationUnavailable(late)
  const stranger = (await readdir(root)).find(name => !DIGEST_DIR.test(name) && !name.startsWith(TMP_PREFIX) && name !== PROBE_DIR)
  if (stranger !== undefined) throw isolationUnavailable(`私有配置目录 ${root} 里有不是 Orkest 建的条目「${stranger}」（configRoot 可能指到了别人的目录），不碰它`)
  await chmod(root, 0o700)
  return root
}

/** 临时目录填好链接后 `rename`；目标已被别的拉起建好即复用，删掉自己的临时目录。 */
async function buildAtomically(root: string, dir: string, links: readonly (readonly [string, string])[]): Promise<void> {
  const tmp = await mkdtemp(join(root, TMP_PREFIX))
  try {
    for (const [name, target] of links) await symlink(target, join(tmp, name))
    await rename(tmp, dir)
  } catch (error) {
    await removeOwnLinkDir(tmp)
    const code = (error as NodeJS.ErrnoException).code
    if ((code === 'EEXIST' || code === 'ENOTEMPTY') && (await lstatOrUndefined(dir))?.isDirectory() === true) return
    throw error
  }
}

/**
 * F040-CODE-003：复用前核对摘要目录的内容与期望完全相等——同名集合、都是符号链接、`readlink` 等于目标。
 * `OPENCODE_CONFIG_DIR` 对成员 bash 可见：一次获批的写入就能往这里放插件或带 `plugin` 的配置，此后每个 2.x 成员都加载它。
 * 不符即不可用（fail closed，写明哪一项），不碰该目录（里面可能有非 Orkest 的文件）。
 */
async function verifyContents(dir: string, links: readonly (readonly [string, string])[]): Promise<void> {
  const expected = new Map(links.map(([name, target]) => [name, target]))
  const tampered = (what: string): never => { throw isolationUnavailable(`私有配置目录 ${dir} 被改动过（${what}），不再复用；确认后删除该目录即可重建`) }
  for (const name of await readdir(dir)) {
    const target = expected.get(name)
    if (target === undefined) tampered(`多出条目「${name}」`)
    if ((await lstat(join(dir, name))).isSymbolicLink() !== true) tampered(`「${name}」不是符号链接`)
    const actual = await readlink(join(dir, name))
    if (actual !== target) tampered(`「${name}」指向 ${actual}，应为 ${String(target)}`)
    expected.delete(name)
  }
  if (expected.size > 0) tampered(`缺少条目「${[...expected.keys()].join('、')}」`)
}

/** 删一个只含符号链接的目录（`unlink` 不跟随）；有任何非链接条目即不删、返回 false。 */
async function removeOwnLinkDir(dir: string): Promise<boolean> {
  const entries = await readdir(dir).catch(() => undefined)
  if (entries === undefined) return false
  for (const name of entries) if ((await lstat(join(dir, name))).isSymbolicLink() !== true) return false
  for (const name of entries) await unlink(join(dir, name))
  await rmdir(dir)
  return true
}

/**
 * 启动清扫：只删 `v1-*` / `.tmp-*`、超过 7 天、不是当前摘要、全部条目都是符号链接的目录。
 * @returns 跳过的目录与原因（调用方写告警日志）。
 */
export async function sweepPrivateConfigDirs(root: string, options: { readonly keep?: string; readonly now?: number } = {}): Promise<string[]> {
  const skipped: string[] = []
  const now = options.now ?? Date.now()
  const entries = await readdir(root).catch(() => [] as string[])
  for (const name of entries) {
    if (!DIGEST_DIR.test(name) && !name.startsWith(TMP_PREFIX)) continue
    if (options.keep !== undefined && name === `v1-${options.keep}`) continue
    const path = join(root, name)
    const stat = await lstatOrUndefined(path)
    if (stat?.isDirectory() !== true || now - stat.mtimeMs < SWEEP_AGE_MS) continue
    if (!(await removeOwnLinkDir(path))) skipped.push(`${path}：含非符号链接条目，未删除`)
  }
  return skipped
}

/**
 * F040-CODE-002：生产路径的启动清扫——先算当前摘要并保留它（读不出用户配置目录时不传 keep，靠复用时刷新的 mtime 兜底）。
 * @param userDir - 取用户配置目录（`locateUserConfig`；抛错按读不出处理）。
 */
export async function sweepKeepingCurrent(root: string | undefined, userDir: () => Promise<string>, home: string): Promise<string[]> {
  if (root === undefined) return []
  const dir = await userDir().catch(() => undefined)
  if (dir === undefined) return [`${root}：读不出用户配置目录，本次不清扫`]
  // F040-CODE-021：清扫前过同一套守卫（重叠 / 陌生条目），不通过就不碰根目录里的任何东西。
  let guarded: string
  try {
    guarded = await guardRoot(root, dir, home)
  } catch (error) {
    return [`${root}：守卫不通过，本次不清扫（${error instanceof Error ? error.message : String(error)}）`]
  }
  const keep = await privateDirDigestOf(dir).catch(() => undefined)
  return sweepPrivateConfigDirs(guarded, keep === undefined ? {} : { keep })
}

/**
 * F040-CODE-015：确保深度探测的工作目录可用——建成 0700；必须是普通目录（不是链接）、属主是当前用户，否则抛错（不探测）。
 */
export async function ensureProbeDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const st = await lstat(path)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`深度探测工作目录 ${path} 不是普通目录`)
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(`深度探测工作目录 ${path} 的属主不是当前用户`)
  if ((st.mode & 0o077) !== 0) await chmod(path, 0o700)
}

/** 用户配置目录 `agents/`、`agent/` 下全部 `*.md`（含子目录；名字 = 相对路径去掉 `.md`；mode 取 frontmatter）。 */
export async function markdownAgentsOf(userDir: string): Promise<DeclaredAgent[]> {
  const found: DeclaredAgent[] = []
  for (const base of MARKDOWN_AGENT_DIRS) {
    const top = join(userDir, base)
    const files = await readdir(top, { recursive: true }).catch(() => [] as string[])
    for (const file of files.map(String).filter(f => f.endsWith('.md')).sort()) {
      const name = relative(top, join(top, file)).slice(0, -'.md'.length).split(sep).join('/')
      const mode = frontmatterMode(await readFile(join(top, file), 'utf8').catch(() => ''))
      found.push(mode === undefined ? { name } : { name, mode })
    }
  }
  return found
}

/** frontmatter 里的 `mode:`（读不出 = 不写 mode）。 */
export function frontmatterMode(text: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  return match?.[1] === undefined ? undefined : /^mode:\s*["']?([A-Za-z]+)["']?\s*$/mu.exec(match[1])?.[1]
}
