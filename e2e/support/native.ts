/**
 * F041：dsh 原生成员 e2e 的共用助手——成员进程、成员会话所有权、浏览器按 id 查会话的帧判定。测试代码，直接读 `/proc` 不受 #1 约束。
 */
import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'

import type { Page } from 'playwright'

import { PROBE_DIR } from '../../packages/executor-dsh-native/src/member-profile.ts'
import { mention } from './orkest.ts'
import type { Env } from './orkest.ts'
import { DSH_HOME } from './dsh.ts'

/** 脚本化 provider 下的两个原生组合：缺省深度（实现）、high（另一位成员）。 */
export const NATIVE_IMPL = 'dsh-native//fake-e2e%2Ffake-model/'
export const NATIVE_HIGH = 'dsh-native//fake-e2e%2Ffake-model/high'

/** 私有成员 profile 名（design §2.3：`orkest-member-<所属 profile>`）。 */
export const memberProfileOf = (profileDir: string): string => `orkest-member-${basename(profileDir)}`

/**
 * 正在跑的成员进程（argv 带 `--profile <私有 profile>`、不是 `--dump-config`）的 pid，只算本实例 `DSH_HOME` 下的。
 *
 * 成员 argv 末尾是私有数据根补丁 `--patch <DSH_HOME>/profiles/<私有 profile>/…`（`member-profile.ts` 的 `memberArgvOf`）：按它限定到本 home。
 * 只按 profile 名会把别的 `DSH_HOME` 里同名 profile 的成员算进来——ci:local 的 E2E 分片与冒烟分道并行、profile 基名相同
 * （`<基名>-s<i>-n`），第 i 片 e2e 与第 i 道冒烟的成员同名（F052 T060 实测：`member-exit-resume` 前提「一个成员进程」数到 2）。
 * 只读模型探测复用私有 profile 和补丁，用它的专用工作目录识别并排除。
 */
export function memberPids(memberProfile: string, home: string = DSH_HOME): number[] {
  const ownPatch = join(home, 'profiles', memberProfile) + '/'
  const probeCwd = join(realpathSync(home), 'profiles', memberProfile, PROBE_DIR)
  const out: number[] = []
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/u.test(name)) continue
    let argv: string[]
    try { argv = readFileSync(join('/proc', name, 'cmdline'), 'utf8').split('\0') } catch { continue }
    const at = argv.indexOf('--profile')
    if (at < 0 || argv[at + 1] !== memberProfile || argv.includes('--dump-config')) continue
    if (!argv.some((a, i) => argv[i - 1] === '--patch' && a.startsWith(ownPatch))) continue
    try {
      if (readlinkSync(join('/proc', name, 'cwd')) === probeCwd) continue
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ESRCH') continue
      throw error
    }
    out.push(Number(name))
  }
  return out
}

/** e2e 数据根里 Orkest 持有的成员会话 id（`orkest_executor.owned_sessions`）。 */
export function ownedSessionIds(root: string): string[] {
  const doc = JSON.parse(readFileSync(join(root, 'storages', 'orkest_executor.json'), 'utf8')) as { tables: { owned_sessions: Record<string, unknown> } }
  return Object.keys(doc.tables.owned_sessions)
}

/** 页面实际发出的「按 id 跟随会话」订阅（与 startup-gate-open-page.spec 同口径）。 */
export function followsSession(payload: unknown, sessionId: string): boolean {
  try {
    const message = JSON.parse(String(payload)) as { type?: string; endpoint?: string; payload?: { args?: { request?: { address?: { kind?: string; sessionId?: string } } } } }
    const address = message?.payload?.args?.request?.address
    return message?.type === 'open' && message.endpoint === 'session/follow' && address?.kind === 'session' && address.sessionId === sessionId
  } catch {
    return false
  }
}

/**
 * 另开一页，浏览器里预置指向该成员会话的 `dsh.sessions.current`（应用启动前写入，BUG-20261014001），dsh 自带恢复按 id 查它；
 * 返回该页与「查询 / 拒绝帧」记录。调用方负责 `close()`。
 */
export async function pageHoldingSession(env: Env, sessionId: string): Promise<{ readonly page: Page; readonly follows: number[]; readonly refusals: { at: number; payload: string }[] }> {
  const follows: number[] = []
  const refusals: { at: number; payload: string }[] = []
  const page = await env.open({
    beforeGoto: async p => {
      p.on('websocket', ws => {
        ws.on('framesent', f => { if (followsSession(f.payload, sessionId)) follows.push(Date.now()) })
        ws.on('framereceived', f => { const t = String(f.payload); if (t.includes('api-session/error') && t.includes(sessionId)) refusals.push({ at: Date.now(), payload: t }) })
      })
      await p.addInitScript(id => { localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: id })) }, sessionId)
    },
  })
  return { page, follows, refusals }
}

/** @ 已有成员里第一个文字匹配的（缺省第一个）。 */
export async function mentionMember(page: Page, match?: RegExp): Promise<void> {
  await page.click('[data-mention-picker]')
  const options = page.locator('[data-mention-option^="p:"]:not([data-effort])')
  await options.first().waitFor({ timeout: 15_000 })
  await (match === undefined ? options.first() : options.filter({ hasText: match }).first()).click()
}

export { mention }
