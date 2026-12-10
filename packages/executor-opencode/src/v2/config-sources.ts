/**
 * OpenCode 2.x 的用户配置来源（F040 design §4「用户配置来源」「插件判定」「注入名单」）。
 *
 * 2.x 没有「不加载插件」的开关，Orkest 以私有 `OPENCODE_CONFIG_DIR` 替换用户配置目录、只把用户配置**文件**经
 * `OPENCODE_CONFIG` 交回去。这里只读、不写用户的任何文件，也不读凭据（#9）。
 * - 用户配置目录 = 宿主环境 `OPENCODE_CONFIG_DIR`（用户自己设了时）否则 `$XDG_CONFIG_HOME/opencode`（缺省 `~/.config/opencode`）；
 * - 用户配置文件 = 宿主环境 `OPENCODE_CONFIG`（设了时）否则该目录下唯一存在的 `opencode.jsonc` / `opencode.json` / `config.json`；
 * - 插件判定：用户配置文件与调用方 `OPENCODE_CONFIG_CONTENT` 任一 JSONC 解析失败、或 `plugin` 非空 → 不可用（fail closed）。
 */

import { access, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { parseJsonc } from './jsonc.ts'

/** 用户配置目录下可能的配置文件名（OpenCode 自己认的三种）。 */
export const USER_CONFIG_FILE_NAMES = ['opencode.jsonc', 'opencode.json', 'config.json'] as const

/** 用户配置的落点。 */
export interface UserConfigLocation {
  /** 用户配置目录（不一定存在）。 */
  readonly dir: string
  /** 用户配置文件（没有任何配置文件时缺省）。 */
  readonly file?: string
}

/** 配置里声明的一个 agent（用户配置文件 `agent` 的键）。 */
export interface DeclaredAgent {
  readonly name: string
  /** 用户写了 mode 才有（注入时原样带上，不写就不带）。 */
  readonly mode?: string
}

/** 从用户配置读出的、隔离要用的事实。 */
export interface UserConfigFacts {
  readonly location: UserConfigLocation
  readonly agents: readonly DeclaredAgent[]
}

const exists = async (path: string): Promise<boolean> => access(path).then(() => true, () => false)

/** 不可用（2.x 隔离预检不过）：原因点名缺哪一项。 */
export function isolationUnavailable(message: string): ExecutorServiceError {
  return new ExecutorServiceError({ code: 'protocol', message: `OpenCode 2.x 隔离预检不通过，拒绝拉起成员：${message}` })
}

/**
 * 定位用户配置目录与配置文件。
 * @param hostEnv - 宿主进程环境（不含调用方 env：调用方顶不掉隔离项，也不能借此改配置来源）。
 * @param home - 用户家目录。
 * @throws ExecutorServiceError 配置目录下的配置文件多于一个（`OPENCODE_CONFIG` 只能交一个文件，不猜哪个生效）。
 */
export async function locateUserConfig(hostEnv: Readonly<Record<string, string | undefined>>, home: string): Promise<UserConfigLocation> {
  // F040-CODE-020：相对路径按 Orkest 的进程目录解析，成员却按工作区解析——两边判的可能不是同一个文件，不猜。
  for (const key of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME']) {
    const value = nonEmpty(hostEnv[key])
    if (value !== undefined && !isAbsolute(value)) throw isolationUnavailable(`宿主环境的 ${key}「${value}」是相对路径（成员按工作区解析、与 Orkest 判定的可能不是同一个文件），请改成绝对路径`)
  }
  const configHome = nonEmpty(hostEnv['XDG_CONFIG_HOME']) ?? join(home, '.config')
  const dir = nonEmpty(hostEnv['OPENCODE_CONFIG_DIR']) ?? join(configHome, 'opencode')
  const explicit = nonEmpty(hostEnv['OPENCODE_CONFIG'])
  if (explicit !== undefined) return { dir, file: explicit }
  const present: string[] = []
  for (const name of USER_CONFIG_FILE_NAMES) if (await exists(join(dir, name))) present.push(name)
  if (present.length > 1) throw isolationUnavailable(`用户配置目录 ${dir} 下有多个配置文件（${present.join('、')}），无法确定哪一个生效；请只保留一个`)
  return present[0] === undefined ? { dir } : { dir, file: join(dir, present[0]) }
}

/**
 * 读用户配置文件，判插件、取声明的 agent。
 * @param location - {@link locateUserConfig} 的结论。
 * @param callerContent - 调用方 / 宿主环境里的 `OPENCODE_CONFIG_CONTENT`（同样判插件）。
 * @throws ExecutorServiceError JSONC 解析失败或 `plugin` 非空（fail closed）。
 */
export async function readUserConfigFacts(location: UserConfigLocation, callerContent: string | undefined): Promise<UserConfigFacts> {
  let config: Record<string, unknown> = {}
  if (location.file !== undefined && (await exists(location.file))) {
    config = parseOrFail(await readFile(location.file, 'utf8'), `用户配置文件 ${location.file}`)
  }
  assertNoPlugins(config, `用户配置文件 ${location.file ?? ''}`)
  // 调用方配置内容里声明的 agent 同样是规则来源：一并进注入名单（注入按 agent 名压过它）。
  const content = callerContent === undefined || callerContent.trim() === '' ? undefined : parseOrFail(callerContent, 'OPENCODE_CONFIG_CONTENT')
  if (content !== undefined) assertNoPlugins(content, 'OPENCODE_CONFIG_CONTENT')
  return { location, agents: [...declaredAgents(config), ...(content === undefined ? [] : declaredAgents(content))] }
}

/** 用户配置 `agent` 的键（带用户写的 mode）。 */
export function declaredAgents(config: Readonly<Record<string, unknown>>): DeclaredAgent[] {
  const agent = config['agent']
  if (!isPlainObject(agent)) return []
  return Object.entries(agent).map(([name, value]) => {
    const mode = isPlainObject(value) && typeof value['mode'] === 'string' ? value['mode'] : undefined
    return mode === undefined ? { name } : { name, mode }
  })
}

function parseOrFail(text: string, source: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = parseJsonc(text)
  } catch (error) {
    throw isolationUnavailable(`${source} 解析失败（${error instanceof Error ? error.message : String(error)}），无法确认其中没有插件`)
  }
  if (!isPlainObject(parsed)) throw isolationUnavailable(`${source} 不是 JSON 对象，无法确认其中没有插件`)
  return parsed
}

function assertNoPlugins(config: Readonly<Record<string, unknown>>, source: string): void {
  const plugin = config['plugin']
  if (plugin === undefined || plugin === null) return
  if (Array.isArray(plugin) && plugin.length === 0) return
  throw isolationUnavailable(`OpenCode 2.x 下${source} 声明了插件（plugin），无法保证排除；请移除 plugin 或改用 OpenCode 1.x`)
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === '' ? undefined : value
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
