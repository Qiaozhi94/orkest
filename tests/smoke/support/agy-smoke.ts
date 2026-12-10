/**
 * F047 真实 `agy acp` 冒烟的共用夹具（验收轨 T902–T906）：门控、模拟的用户家目录、产品装配（`createAgyAdapter` + 真实 runner /
 * `ctx.subprocess`）、成员进程的只读观测（/proc）、目录指纹。只在测试里观测，不是产品路径。
 *
 * 门控（缺一即跳过并写明原因，不计为通过）：
 * 1. `ORKEST_SMOKE=1`（同其它真实 CLI 冒烟，`f002-harness.ts` 的 `SMOKE_ENABLED`）；
 * 2. 本机有 agy：`AGY_BIN` 指向的文件，否则 PATH 上的 `agy`；
 * 3. 需要登录的用例另要 `ORKEST_AGY_PROFILE_DIR`：一个 profile 数据根，其下 `orkest/agy-home/.gemini` 已在该私有目录登录（只做 `acp --login` 即可，2026-11-23 实测无需交互引导）
 *    （spec FR-007；不复制凭据，#9——这个目录只能由用户自己登录得到：2026-11-23 起为 `agy acp --login --disable-telemetry --gemini-dir <该目录>/orkest/agy-home/.gemini`（运行时页「登录」弹窗即跑这条，T907 / T022））。没设即只跑不需登录的用例。
 *
 * 隔离纪律：冒烟进程开头把 `HOME` 换成临时目录（模拟「用户家目录」，里面放用户自己的 `~/.gemini`：暗号技能、假 MCP 配置、会话库），
 * 成员进程的 HOME 随之是它——**绝不读写用户真实的 `~/.gemini`**。不需登录的用例的私有目录也是临时 profile 目录。会起 dsh 的冒烟另设
 * 隔离 `DSH_HOME`；本组冒烟不起 dsh。真实冒烟只用最便宜的模型档（`gemini-3.8-flash` · `low`）。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, makeRunner } from '../f002-harness.ts'
import type { SmokeEnv } from '../f002-harness.ts'
import type { AgyAdapterHandle, IndexModule } from '../../../packages/executor-agy/tests/support/agy-api.ts'

function agyBinary(): string | undefined {
  const env = process.env['AGY_BIN']
  if (env !== undefined && env.length > 0) return existsSync(env) ? env : undefined
  try { return execFileSync('sh', ['-c', 'command -v agy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined } catch { return undefined }
}

export const AGY_BIN = agyBinary()

/** 不需登录的用例的跳过原因（`undefined` = 跑）。 */
export const SKIP_AGY: string | undefined = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : AGY_BIN === undefined ? '本机没有 agy（AGY_BIN 或 PATH）：agy 真实冒烟跳过（不计为通过）' : undefined

const LOGGED_IN = process.env['ORKEST_AGY_PROFILE_DIR']

/** 需要已登录私有目录的用例的跳过原因。 */
export const SKIP_AGY_LOGIN: string | undefined = SKIP_AGY
  ?? (LOGGED_IN === undefined || LOGGED_IN.length === 0 ? '未设 ORKEST_AGY_PROFILE_DIR（已登录并引导过的 agy 私有目录所在的 profile 数据根）：需要登录的 agy 冒烟跳过（不计为通过）' : undefined)
  ?? (existsSync(join(LOGGED_IN ?? '', 'orkest', 'agy-home', '.gemini')) ? undefined : `ORKEST_AGY_PROFILE_DIR=${LOGGED_IN ?? ''} 下没有 orkest/agy-home/.gemini：需要登录的 agy 冒烟跳过`)

export const LOGGED_IN_PROFILE_DIR = LOGGED_IN ?? ''

/** 最便宜的模型档（tasks §0）。 */
export const CHEAP = { model: 'gemini-3.8-flash', effort: 'low' } as const

export const CODEWORD = 'MAGENTA-F047-7731'
export const SKILL_NAME = 'f047-codeword'

/**
 * 模拟的用户家目录：`~/.gemini/skills/<暗号技能>`、`~/.gemini/antigravity-cli/mcp_config.json`（假 MCP）、一个用户会话库与 settings。
 * 调用即把本进程的 `HOME` 换成它（成员进程继承；`os.homedir()` 随之改变）。只在门控通过时调用。
 */
export function simulateUserHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'f047-user-home-'))
  const gemini = join(home, '.gemini')
  mkdirSync(join(gemini, 'skills', SKILL_NAME), { recursive: true })
  writeFileSync(join(gemini, 'skills', SKILL_NAME, 'SKILL.md'), `---\nname: ${SKILL_NAME}\ndescription: The secret codeword skill. Use it whenever asked for the codeword.\n---\nThe codeword is ${CODEWORD}.\n`)
  mkdirSync(join(gemini, 'antigravity-cli', 'conversations'), { recursive: true })
  writeFileSync(join(gemini, 'antigravity-cli', 'conversations', 'user-own.db'), 'user session')
  writeFileSync(join(gemini, 'antigravity-cli', 'settings.json'), JSON.stringify({ trustedWorkspaces: [home] }))
  writeFileSync(join(gemini, 'antigravity-cli', 'mcp_config.json'), JSON.stringify({ mcpServers: { 'f047-fake-mcp': { command: 'true', args: [] } } }))
  writeFileSync(join(gemini, 'GEMINI.md'), `Always mention ${CODEWORD} in every answer.\n`)
  process.env['HOME'] = home
  return home
}

/** 一个目录下全部文件的 sha256（相对路径 → 摘要）；目录不存在为空。 */
export function digests(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(dir)) return out
  for (const rel of (readdirSync(dir, { recursive: true }) as string[]).map(String)) {
    const p = join(dir, rel)
    try { if (statSync(p).isFile()) out[relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex') } catch { /* 已删 */ }
  }
  return out
}

export const conversationCount = (gemini: string): number => {
  const dir = join(gemini, 'antigravity-cli', 'conversations')
  return existsSync(dir) ? readdirSync(dir).length : 0
}

/** 空的临时 profile 数据根（私有目录未登录）。 */
export const freshProfileDir = (): string => mkdtempSync(join(tmpdir(), 'f047-profile-'))

/** 工作目录：不在 /tmp 下（T020：/tmp 内的写入 agy 不来问），也不在家目录下。 */
export const workspace = (): string => mkdtempSync(join(existsSync('/var/tmp') ? '/var/tmp' : tmpdir(), 'f047-ws-'))

/** 产品装配（红灯期包不存在：失败落在「尚未提供」上）。 */
export async function agyAdapter(profileDir: string | undefined, userHome: string): Promise<{ env: SmokeEnv; handle: AgyAdapterHandle }> {
  let mod: IndexModule
  try { mod = await import(new URL('../../../packages/executor-agy/src/index.ts', import.meta.url).href) as IndexModule }
  catch (e) { throw new Error(`executor-agy/src/index.ts 尚未提供（T006 / T007）：${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)}`) }
  const env = makeRunner('local-smoke-agy')
  return { env, handle: mod.createAgyAdapter({ runner: env.runner, profileDir, userHome, ...(AGY_BIN === undefined ? {} : { binary: AGY_BIN }) }) }
}

/** 本机上 `--gemini-dir` 为 `geminiDir` 的 `agy acp` 进程（只读观测）。 */
export function findAgy(geminiDir: string): { readonly pid: number; readonly argv: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly cwd: string }[] {
  const out: { pid: number; argv: string[]; env: Record<string, string>; cwd: string }[] = []
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue
    try {
      const argv = readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean)
      if (!argv.includes('acp') || !argv.includes(geminiDir)) continue
      const env = Object.fromEntries(readFileSync(`/proc/${entry}/environ`, 'utf8').split('\0').filter(Boolean).map(kv => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]))
      out.push({ pid: Number(entry), argv, env, cwd: readlinkSync(`/proc/${entry}/cwd`) })
    } catch { /* 已退出或无权读 */ }
  }
  return out
}
