/**
 * agy 成员的私有目录（F047 FR-002 / NFR-005、design §2 `private-dir.ts`、§7 隔离机制表 (a)(b)(c)(g)）。
 *
 * 布局：私有 HOME = `<profile 数据根>/orkest/agy-home`，成员以 `--gemini-dir <私有 HOME>/.gemini` 拉起（两层都 0700，不存在即建）。
 * 登录同样指向这个 `.gemini`（`agy acp --login --gemini-dir <私有 HOME>/.gemini`，运行时页登录弹窗，FR-007）；成员进程自己的 `HOME` 仍是用户的。
 *
 * 拉起前核验（不通过即拒绝拉起，不退回用户 `~/.gemini` 或临时目录，同 #16 口径）：
 * - 拿得到 profile 目录；私有目录不是用户 `~/.gemini`，也不在其下；
 * - 已存在的两层属主是当前用户、权限恰为 0700（不代为 chmod）；
 * - 内容核验（§7 (g)）：成员的 shell 能写私有目录，写进去的技能 / hooks / 规则 / MCP 会被之后的成员加载——见 {@link verifyPrivateContent}。
 *
 * 只读目录项与 JSON，不读、不复制任何凭据文件（#9）。
 */

import { lstat, mkdir, readFile, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { AGY_ACCOUNTS_SUBDIR, AGY_HOME_SUBDIR, agyAccountIdProblem, agyGeminiDirOf, agyPrivateHomeOf } from '@qiaozhi/orkest-contracts'

// 路径规则唯一一处定义在 contracts（运行时页的登录命令用同一规则，#5）；这里只再导出。
export { AGY_ACCOUNTS_SUBDIR, AGY_HOME_SUBDIR, agyGeminiDirOf, agyPrivateHomeOf }

export type PrivateDirVerdict = { readonly ok: true; readonly home: string; readonly geminiDir: string } | { readonly ok: false; readonly reason: string }

/** `.gemini` 与 `.gemini/antigravity-cli` 下不得出现（非空）的扩展目录：会被成员加载。agy 自带的 `antigravity-cli/builtin` 不在此列。 */
export const FORBIDDEN_DIRS: readonly string[] = Object.freeze(['skills', 'hooks', 'plugins', 'agents', 'workflows'])

/** MCP 配置文件名与可能的位置（相对 `.gemini`；用户目录实测在 `config/` 下，空文件）。 */
export const MCP_CONFIG_FILE = 'mcp_config.json'
const MCP_CONFIG_LOCATIONS: readonly string[] = Object.freeze(['', 'config', 'antigravity-cli'])

/** 规则文件：被写入私有目录后会进之后成员的上下文（NFR-001 同一威胁，实现期补充：非空即拒绝）。 */
export const RULES_FILE = 'GEMINI.md'

/** `antigravity-cli/settings.json` 允许出现的键（首次引导写 `trustedWorkspaces`；`permissions` 可缺省，存在时三个列表全空）。 */
const SETTINGS_ALLOWED_KEYS: readonly string[] = Object.freeze(['trustedWorkspaces', 'permissions'])
const PERMISSION_LISTS: readonly string[] = Object.freeze(['allow', 'ask', 'deny'])

const isWithin = (child: string, parent: string): boolean => {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true } catch { return false }
}

/** 已存在的目录：是真目录（不是符号链接）、属主是当前用户、权限恰为 0700。 */
async function checkDir(path: string): Promise<string | undefined> {
  const info = await lstat(path)
  if (!info.isDirectory()) return `${path} 不是目录（或是符号链接）`
  if (typeof process.getuid === 'function' && info.uid !== process.getuid()) return `${path} 的属主不是当前用户（uid ${String(info.uid)}）`
  const mode = info.mode & 0o777
  if (mode !== 0o700) return `${path} 的权限是 ${mode.toString(8).padStart(4, '0')}，要求 0700`
  return undefined
}

/** 已存在的路径层：是真目录（不是符号链接）、属主是当前用户；`orkest` 这一层与 Orkest 其它数据共用，不要求 0700。 */
async function checkLayer(path: string, requirePrivate: boolean): Promise<string | undefined> {
  if (requirePrivate) return checkDir(path)
  const info = await lstat(path)
  if (!info.isDirectory()) return `${path} 不是目录（或是符号链接）`
  if (typeof process.getuid === 'function' && info.uid !== process.getuid()) return `${path} 的属主不是当前用户（uid ${String(info.uid)}）`
  return undefined
}

/**
 * 从 `<profileDir>/orkest` 往下到 `.gemini` 的各层（F050 design §7「实际落点核验」）：缺省 `orkest → agy-home → .gemini`，
 * 额外账号 `orkest → agy-accounts → <id> → .gemini`。除 `orkest` 外各层要求 0700。
 */
function layersOf(profileDir: string, accountId: string | undefined): readonly { readonly path: string; readonly private: boolean }[] {
  const orkest = resolve(profileDir, 'orkest')
  const rest = (accountId === undefined ? AGY_HOME_SUBDIR : `${AGY_ACCOUNTS_SUBDIR}/${accountId}`).split('/').slice(1)
  const out: { path: string; private: boolean }[] = [{ path: orkest, private: false }]
  let at = orkest
  for (const part of [...rest, '.gemini']) { at = join(at, part); out.push({ path: at, private: true }) }
  return out
}

/** 用户 `~/.gemini` 的实际落点：存在就取 realpath（悬空 / 循环链接即失败），不存在取 `realpath(~)` 拼 `.gemini`。 */
async function userGeminiLanding(userHome: string): Promise<{ readonly path: string } | { readonly error: string }> {
  const lexical = resolve(userHome, '.gemini')
  try {
    await lstat(lexical)
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') return { error: `用户 ${lexical} 读不出（${error instanceof Error ? error.message : String(error)}）` }
    try { return { path: join(await realpath(userHome), '.gemini') } } catch (inner) { return { error: `用户家目录 ${userHome} 的 realpath 解析失败（${inner instanceof Error ? inner.message : String(inner)}）` } }
  }
  try { return { path: await realpath(lexical) } } catch (error) { return { error: `用户 ${lexical} 的 realpath 解析失败（悬空或循环的符号链接：${error instanceof Error ? error.message : String(error)}）` } }
}

/**
 * 按实际落点核验（F050 design §7）：私有 HOME 的 realpath 必须等于 `realpath(<profileDir>/orkest)` 拼期望的相对路径；私有 `.gemini` 的落点
 * 与用户 `~/.gemini` 的落点相同或互为祖先即拒绝（`<profileDir>` 自身或祖先可以是链接，逐层核验管不到）。确认不了即拒绝。
 */
async function landingProblem(profileDir: string, accountId: string | undefined, home: string, geminiDir: string, userHome: string): Promise<string | undefined> {
  let realHome: string
  let realOrkest: string
  let realGemini: string
  try {
    realOrkest = await realpath(resolve(profileDir, 'orkest'))
    realHome = await realpath(home)
    realGemini = await realpath(geminiDir)
  } catch (error) {
    return `私有目录的 realpath 解析失败（${error instanceof Error ? error.message : String(error)}），确认不了实际落点即不拉起`
  }
  const expected = join(realOrkest, ...(accountId === undefined ? AGY_HOME_SUBDIR : `${AGY_ACCOUNTS_SUBDIR}/${accountId}`).split('/').slice(1))
  if (realHome !== expected) return `私有目录的实际落点 ${realHome} 不是期望的 ${expected}（路径上有符号链接）：两个账号可能落到同一目录`
  const user = await userGeminiLanding(userHome)
  if ('error' in user) return `${user.error}：确认不了私有目录与用户 ~/.gemini 是否重叠，不拉起`
  if (isWithin(realGemini, user.path) || isWithin(user.path, realGemini)) return `私有目录的实际落点 ${realGemini} 与用户 ~/.gemini 的落点 ${user.path} 相同或嵌套：拒绝拉起（会话会混进用户 agy 历史、加载用户技能）`
  return undefined
}

/**
 * 确保并核验私有目录。拒绝时不创建、不改动任何目录（坏权限不代修）。
 * @param input.profileDir - dsh profile 数据根（`ProfileContext.dir`）；缺省 = 不可用。
 * @param input.userHome - 用户家目录（「不得是用户 `~/.gemini`、不在其下、也不包含它」，按实际落点）。
 * @param input.accountId - 额外账号 id（F050）；省略 = 缺省账号。
 */
export async function preparePrivateDir(input: { readonly profileDir: string | undefined; readonly userHome: string; readonly accountId?: string }): Promise<PrivateDirVerdict> {
  if (input.profileDir === undefined || input.profileDir.length === 0) return { ok: false, reason: '读不到 dsh profile 数据根（profileContext）：不知道 agy 私有目录放在哪，不退回用户 ~/.gemini 或临时目录' }
  const accountId = input.accountId
  if (accountId !== undefined) {
    const problem = agyAccountIdProblem(accountId)
    if (problem !== undefined) return { ok: false, reason: `agy 账号不合规：${problem}` }
  }
  const home = resolve(agyPrivateHomeOf(input.profileDir, accountId))
  const geminiDir = join(home, '.gemini')
  const userGemini = resolve(input.userHome, '.gemini')
  if (isWithin(geminiDir, userGemini) || isWithin(home, userGemini) || isWithin(userGemini, geminiDir)) return { ok: false, reason: `私有目录 ${geminiDir} 与用户的 ~/.gemini 相同或嵌套：拒绝拉起（会话会混进用户 agy 历史、加载用户技能）` }
  const layers = layersOf(input.profileDir, accountId)
  for (const layer of layers) {
    if (!(await exists(layer.path))) continue
    const bad = await checkLayer(layer.path, layer.private)
    if (bad !== undefined) return { ok: false, reason: `私有目录核验不通过：${bad}` }
  }
  if (await exists(geminiDir)) {
    const landing = await landingProblem(input.profileDir, accountId, home, geminiDir, input.userHome)
    if (landing !== undefined) return { ok: false, reason: `私有目录核验不通过：${landing}` }
  }
  const content = await verifyPrivateContent(geminiDir).catch((error: unknown) => `内容读不出（${error instanceof Error ? error.message : String(error)}）`)
  if (content !== undefined) return { ok: false, reason: `私有目录内容核验不通过：${content}` }
  try {
    await mkdir(home, { recursive: true, mode: 0o700 })
    await mkdir(geminiDir, { mode: 0o700 }).catch((error: unknown) => { if ((error as { code?: string }).code !== 'EEXIST') throw error })
  } catch (error) {
    return { ok: false, reason: `建不出私有目录 ${geminiDir}：${error instanceof Error ? error.message : String(error)}` }
  }
  for (const layer of layers) {
    const bad = await checkLayer(layer.path, layer.private)
    if (bad !== undefined) return { ok: false, reason: `私有目录核验不通过：${bad}` }
  }
  const landing = await landingProblem(input.profileDir, accountId, home, geminiDir, input.userHome)
  if (landing !== undefined) return { ok: false, reason: `私有目录核验不通过：${landing}` }
  return { ok: true, home, geminiDir }
}

/** 目录存在且非空（空目录里没有可加载的东西）。 */
async function nonEmptyDir(path: string): Promise<boolean> {
  try {
    const info = await stat(path)
    if (!info.isDirectory()) return true
    return (await readdir(path)).length > 0
  } catch { return false }
}

/** 文件存在且有内容（去空白后非空）。 */
async function nonEmptyFile(path: string): Promise<string | undefined> {
  try { const text = await readFile(path, 'utf8'); return text.trim().length > 0 ? text : undefined } catch { return undefined }
}

/** MCP 配置是否声明了任何服务（读不出 JSON 视为声明了：不确定即拒绝）。 */
function declaresMcp(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== 'object' || parsed === null) return true
    const servers = (parsed as { mcpServers?: unknown }).mcpServers
    if (servers === undefined) return Object.keys(parsed).length > 0
    return typeof servers !== 'object' || servers === null || Object.keys(servers).length > 0
  } catch { return true }
}

function settingsProblem(text: string): string | undefined {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return '不是合法 JSON' }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return '不是 JSON 对象'
  const extra = Object.keys(parsed).filter(k => !SETTINGS_ALLOWED_KEYS.includes(k))
  if (extra.length > 0) return `多出 Orkest 不管理的键 ${extra.join('、')}`
  const permissions = (parsed as { permissions?: unknown }).permissions
  if (permissions === undefined) return undefined
  if (typeof permissions !== 'object' || permissions === null || Array.isArray(permissions)) return 'permissions 不是对象'
  for (const [key, value] of Object.entries(permissions)) {
    if (!PERMISSION_LISTS.includes(key)) return `permissions 多出 ${key}`
    if (!Array.isArray(value) || value.length > 0) return `permissions.${key} 非空（任何权限规则都会改变 agy 是否来问，Orkest 不写权限规则）`
  }
  return undefined
}

/** 遍历深度上限：会话库、brain 等在三层以内；超出的层不再看（防极深的树拖慢每次拉起）。 */
const LINK_SCAN_DEPTH = 6

/**
 * 私有目录里指向外面的符号链接（F047-CODE-010）：成员的 shell 能写私有目录，把 `antigravity-cli`（或会话库文件）换成指向用户
 * `~/.gemini` 的链接后，其余核验照样通过、成员会话却写进用户自己的 agy 历史（design §7 (a)）。agy 自己建的 `cli.log` 指向私有目录内的
 * 日志，所以不一概拒绝符号链接：链接目标（解析后；悬空时按链接文本解析）必须仍在私有 `.gemini` 之内。
 */
async function escapingLink(geminiDir: string): Promise<string | undefined> {
  const root = await realpath(geminiDir)
  const inside = (p: string): boolean => p === root || p.startsWith(`${root}/`)
  const walk = async (dir: string, depth: number): Promise<string | undefined> => {
    let entries: string[]
    try { entries = await readdir(dir) } catch { return undefined }
    for (const name of entries) {
      const path = join(dir, name)
      let info
      try { info = await lstat(path) } catch { continue }
      if (info.isSymbolicLink()) {
        const target = await realpath(path).catch(async () => resolve(dirname(path), await readlink(path)))
        if (!inside(target)) return `${path} 是指向私有目录外（${target}）的符号链接`
      } else if (info.isDirectory() && depth < LINK_SCAN_DEPTH) {
        const bad = await walk(path, depth + 1)
        if (bad !== undefined) return bad
      }
    }
    return undefined
  }
  return walk(root, 1)
}

/**
 * 内容核验（design §7 (g)、NFR-005）：禁止清单。agy 登录后自己写的凭据、会话库、brain、日志、`antigravity-cli/builtin` 不在清单里。
 * @returns 不通过的原因（写明哪一项）；通过返回 undefined。私有目录还不存在 = 通过（随后创建）。
 */
export async function verifyPrivateContent(geminiDir: string): Promise<string | undefined> {
  if (!(await exists(geminiDir))) return undefined
  const link = await escapingLink(geminiDir)
  if (link !== undefined) return `符号链接：${link}，成员会话与配置会落到私有目录之外`
  for (const base of ['', 'antigravity-cli']) {
    for (const name of FORBIDDEN_DIRS) {
      const path = join(geminiDir, base, name)
      if (await nonEmptyDir(path)) return `${join(base, name) || name}（${path}）：私有目录里不得有 ${name}，被写入的会被之后的成员加载`
    }
  }
  for (const base of MCP_CONFIG_LOCATIONS) {
    const path = join(geminiDir, base, MCP_CONFIG_FILE)
    const text = await nonEmptyFile(path)
    if (text !== undefined && declaresMcp(text)) return `${join(base, MCP_CONFIG_FILE)}（${path}）：私有目录里不得配置 MCP 服务`
  }
  const rules = join(geminiDir, RULES_FILE)
  if ((await nonEmptyFile(rules)) !== undefined) return `${RULES_FILE}（${rules}）：私有目录里不得有规则文件`
  const settingsPath = join(geminiDir, 'antigravity-cli', 'settings.json')
  if (await exists(settingsPath)) {
    let text: string
    try { text = await readFile(settingsPath, 'utf8') } catch (error) { return `antigravity-cli/settings.json 读不出（${error instanceof Error ? error.message : String(error)}）` }
    const problem = settingsProblem(text)
    if (problem !== undefined) return `antigravity-cli/settings.json ${problem}（只允许 trustedWorkspaces 与全空的 permissions）`
  }
  return undefined
}
