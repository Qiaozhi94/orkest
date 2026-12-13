/** F054 DR-001 / NFR-001: verify the execution host and on-disk paths before constructing any private launch. */
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parse } from 'smol-toml'
import { codexAccountRejection, codexExecutorIdOf, codexPrivateHomeOf } from '@qiaozhi/orkest-contracts'
import type { LocalRunner, ManagedProcess, SpawnSpec } from '@qiaozhi/orkest-runner-local'

import { asRecord } from './json.ts'
import { checkDefaultStorage, checkPrivateStorage, checkTarget, launchSignature, metadata, within } from './private-storage.ts'

const BOOT_ID = '/proc/sys/kernel/random/boot_id'
const CREDENTIAL_ENV = new Set([
  'OPENAI_API_KEY', 'OPENAI_ACCESS_TOKEN', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN',
  'CODEX_EXTERNAL_ACCESS_TOKEN', 'CODEX_AUTH_TOKEN', 'CODEX_AUTH_JSON', 'CODEX_API_BASE_URL',
  'CODEX_CHATGPT_BASE_URL', 'CHATGPT_ACCESS_TOKEN', 'CHATGPT_BASE_URL',
])

export interface CodexHost {
  readonly home: string
  readonly codexHome?: string
  readonly sqliteHome?: string
}

export interface PrivateCodexAccount {
  readonly accountId: string
  readonly profileDir?: string | undefined
  readonly readHost?: () => Promise<CodexHost>
  readonly isCurrent?: () => boolean
}

export interface PrivateLaunch {
  readonly home: string
  readonly spec: SpawnSpec
  readonly signature?: string
}

export function codexAccountUnavailable(executorId: string, reason: string): Error {
  return codexAccountRejection(executorId, reason)
}

export function privateRunner(base: LocalRunner, account: PrivateCodexAccount): LocalRunner {
  const live = new Set<ManagedProcess>()
  return {
    runtimeId: base.runtimeId,
    cliPathOverride: id => base.cliPathOverride?.(id),
    detect: spec => base.detect(spec),
    run: spec => base.run(spec),
    spawn: spec => {
      checkCurrent(account)
      const child = base.spawn(spec)
      live.add(child)
      void child.exit.then(() => live.delete(child), () => live.delete(child))
      return child
    },
    disposeAll: async () => { await Promise.allSettled([...live].map(proc => proc.terminate())) },
  }
}

function checkCurrent(account: PrivateCodexAccount): void {
  if (account.isCurrent?.() === false) throw codexAccountRejection(codexExecutorIdOf(account.accountId), `Codex 账号 ${account.accountId} 已移除或换代`)
}

const HOST_SCRIPT = `const fs = require('node:fs'); const os = require('node:os');
const { dev, ino } = fs.statSync(process.argv[1], { bigint: true });
process.stdout.write(JSON.stringify({ boot: fs.readFileSync(${JSON.stringify(BOOT_ID)}, 'utf8').trim(),
uid: process.getuid(), dev: String(dev), ino: String(ino), home: os.homedir(),
codexHome: process.env.CODEX_HOME, sqliteHome: process.env.CODEX_SQLITE_HOME }));`

/** Verify that the active subprocess provider shares our execution host and user. */
export async function readCodexHost(runner: LocalRunner, cwd: string, profileDir?: string): Promise<CodexHost> {
  if (typeof process.getuid !== 'function') throw new Error('当前宿主无法核验 Codex 账号目录的所有者')
  if (profileDir === undefined || !isAbsolute(profileDir)) throw new Error('读不到 profile 数据根，无法核验 Codex 账号目录')
  const boot = (await readFile(BOOT_ID, 'utf8')).trim()
  const profile = await realpath(profileDir)
  const { dev, ino } = await lstat(profile, { bigint: true })
  const result = await runner.run({ argv: [process.execPath, '-e', HOST_SCRIPT, profile], cwd, maxLines: 2, timeoutMs: 2_000 })
  const host = asRecord(result.code === 0 && !result.truncated ? JSON.parse(result.lines.join('\n')) : undefined)
  if (host.boot !== boot || host.uid !== process.getuid() || host.dev !== String(dev) || host.ino !== String(ino) || typeof host.home !== 'string' || !isAbsolute(host.home)) {
    throw new Error('Codex 执行宿主与配置宿主不同，无法核验私有目录')
  }
  return {
    home: host.home,
    ...(typeof host.codexHome === 'string' && host.codexHome !== '' ? { codexHome: host.codexHome } : {}),
    ...(typeof host.sqliteHome === 'string' && host.sqliteHome !== '' ? { sqliteHome: host.sqliteHome } : {}),
  }
}

async function actualPath(path: string): Promise<string> {
  if (await metadata(path) !== undefined) return realpath(path)
  return join(await actualPath(dirname(path)), relative(dirname(path), path))
}

async function privateDirectory(path: string, privateMode: boolean): Promise<void> {
  try { await mkdir(path, { mode: 0o700 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const item = await lstat(path)
  const mode = item.mode & 0o777
  if (!item.isDirectory() || item.uid !== process.getuid?.() || (privateMode ? mode !== 0o700 : (mode & 0o022) !== 0)) {
    throw new Error(`Codex 账号目录的类型、所有者或权限不符合要求：${path}`)
  }
}

async function readConfig(path: string): Promise<Record<string, unknown>> {
  const item = await metadata(path)
  if (item === undefined) return {}
  if (!item.isFile() || item.size > 2_000_000) throw new Error('Codex 配置无法核验')
  // Parse only configuration. This code never opens credential files or state databases.
  return parse(await readFile(path, 'utf8'))
}

function settingsIn(root: Record<string, unknown>): readonly Record<string, unknown>[] {
  return [root, ...Object.values(asRecord(root.profiles)).map(asRecord)]
}

function configuredPaths(config: Record<string, unknown>, base: string): string[] {
  return settingsIn(config).flatMap(settings => ['sqlite_home', 'log_dir'].flatMap(key => {
    const value = settings[key]
    if (value === undefined) return []
    if (typeof value !== 'string' || value === '' || value.startsWith('~')) throw new Error(`Codex ${key} 的实际落点无法核验`)
    return [resolve(base, value)]
  }))
}

async function workspaceConfigs(cwd: string): Promise<readonly { dir: string; data: Record<string, unknown> }[]> {
  const layers: { dir: string; data: Record<string, unknown> }[] = []
  for (let path = await realpath(cwd); ; path = dirname(path)) {
    const dir = join(path, '.codex')
    layers.push({ dir, data: await readConfig(join(dir, 'config.toml')) })
    if (path === dirname(path)) return layers
  }
}

async function verifyPaths(account: PrivateCodexAccount, runner: LocalRunner, cwd: string): Promise<string> {
  if (account.profileDir === undefined || !isAbsolute(account.profileDir)) throw new Error('读不到 profile 数据根，无法核验 Codex 账号目录')
  const host = await (account.readHost?.() ?? readCodexHost(runner, cwd, account.profileDir))
  const profile = await realpath(account.profileDir)
  const home = codexPrivateHomeOf(profile, account.accountId)
  const rawDefault = host.codexHome ?? join(host.home, '.codex')
  if (!isAbsolute(rawDefault) || (host.sqliteHome !== undefined && !isAbsolute(host.sqliteHome))) throw new Error('默认 Codex 目录不是绝对路径')
  const defaultHome = await actualPath(rawDefault)
  const defaultConfig = await readConfig(join(defaultHome, 'config.toml'))
  const systemConfig = await readConfig('/etc/codex/config.toml')
  const projectConfigs = await workspaceConfigs(cwd)
  const candidates = [defaultHome, ...(host.sqliteHome === undefined ? [] : [host.sqliteHome]), ...configuredPaths(defaultConfig, defaultHome), ...configuredPaths(systemConfig, '/etc/codex'), ...projectConfigs.flatMap(config => configuredPaths(config.data, config.dir))]
  for (const candidate of candidates) {
    const actual = await actualPath(candidate)
    if (within(home, actual) || within(actual, home)) throw new Error('额外 Codex 账号与默认账号的有效目录相同或嵌套')
    await checkDefaultStorage(actual, home)
  }
  checkCurrent(account)
  await privateDirectory(join(profile, 'orkest'), false)
  await privateDirectory(dirname(home), true)
  await privateDirectory(home, true)
  await checkTarget(join(home, 'config.toml'))
  const config = await readConfig(join(home, 'config.toml'))
  for (const selected of settingsIn(config)) {
    if (selected.cli_auth_credentials_store !== undefined && selected.cli_auth_credentials_store !== 'file') throw new Error('私有 Codex 账号须使用文件凭据')
    if (selected.model_provider !== undefined && selected.model_provider !== 'openai') throw new Error('私有 Codex 账号须使用官方 ChatGPT provider')
  }
  if ([systemConfig, config].flatMap(settingsIn).some(layer => layer.chatgpt_base_url !== undefined || layer.openai_base_url !== undefined)) {
    throw new Error('额外 Codex 账号要求默认官方登录及 API 地址')
  }
  for (const candidate of configuredPaths(config, home)) {
    if (!within(await actualPath(candidate), home)) throw new Error('私有 Codex 配置的状态或日志落点超出账号目录')
  }
  await checkPrivateStorage(home)
  return home
}

/** Shared by probing, login, normal and sealed opens. Remove inherited and caller-supplied API credentials. */
export async function preparePrivateLaunch(input: {
  readonly account: PrivateCodexAccount
  readonly runner: LocalRunner
  readonly cliPath: string
  readonly version?: string | undefined
  readonly cwd: string
  readonly env?: SpawnSpec['env']
}): Promise<PrivateLaunch> {
  const { account, runner, cliPath, cwd } = input
  try {
    checkCurrent(account)
    if (!/^0\.174\.\d+$/u.test(input.version ?? '')) throw new Error('额外 Codex 账号需要已核验的 Codex 0.174.x')
    const home = await verifyPaths(account, runner, cwd)
    const inherited = Object.entries(input.env ?? {}).filter(([key]) => !CREDENTIAL_ENV.has(key))
    const env = { ...Object.fromEntries(inherited), CODEX_HOME: home, CODEX_SQLITE_HOME: home }
    const unsetEnv = [...CREDENTIAL_ENV]
    const overrides = { cli_auth_credentials_store: 'file', forced_login_method: 'chatgpt', model_provider: 'openai', sqlite_home: home, log_dir: join(home, 'log') }
    // Keep the host's stricter bits while preventing new private files from failing the next launch check.
    const argv = [
      '/bin/sh', '-c', 'umask go-w && exec "$@"', 'orkest-codex', cliPath, 'app-server',
      ...Object.entries(overrides).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]),
    ]
    checkCurrent(account)
    const result = await runner.run({ argv: [...argv, '--print-startup-config'], cwd, env, unsetEnv, timeoutMs: 3_000, maxLines: 8 })
    if (result.code !== 0 || result.timedOut || result.truncated) throw new Error('Codex 启动配置无法核验')
    const report = asRecord(JSON.parse(result.lines.join('\n')))
    const requirements = asRecord(asRecord(report.configRequirements).requirements)
    if (report.appServerVersion !== input.version || asRecord(report.configRequirements).requirements === undefined) throw new Error('Codex 未报告可核验的启动配置')
    for (const [key, value] of Object.entries({ sqliteHome: home, logDir: join(home, 'log'), cliAuthCredentialsStore: 'file', modelProvider: 'openai' })) {
      if (requirements[key] != null && requirements[key] !== value) throw new Error(`Codex 管理策略覆盖了私有账号设置：${key}`)
    }
    if (requirements.chatgptBaseUrl != null) throw new Error('Codex 管理策略覆盖了 ChatGPT 登录地址')
    checkCurrent(account)
    const signature = await launchSignature(home, cliPath)
    checkCurrent(account)
    return { home, spec: { argv: [...argv, '--listen', 'stdio://'], cwd, env, unsetEnv }, signature }
  } catch (error) {
    throw codexAccountUnavailable(codexExecutorIdOf(account.accountId), error instanceof Error && !(error instanceof SyntaxError) ? error.message : 'Codex 配置格式无法核验')
  }
}
