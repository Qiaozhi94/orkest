/**
 * F046 改版 T025a（spec FR-007 / FR-008 / NFR-001；design §4「登录输出解析」）——从登录终端的累积输出里解析授权网址、一次性码、
 * 贴码提示与「授权码无效」。纯函数：输入只来自 Orkest 自建的登录终端，结果只给弹窗，不落盘、不记日志。
 * 网址只认 https 且主机名是该执行器官方授权域名（或其子域名）；白名单外的一律不认（不显示「打开授权页」）。
 * agy（F047 FR-007）：`acp --login` 打印「Open this link…」+ Google 授权网址 +「Then paste the authorization code…」；错码即退出，不判「无效」。
 * @module @qiaozhi/orkest-core-ui/client/login-parse
 */

import { AGY_FAMILY_ID, isAgyFamily } from '@qiaozhi/orkest-contracts'

/**
 * 登录规则按执行器家族取（F050：agy 各账号 `agy-<id>` 与缺省 `agy` 同一套登录输出、白名单与贴码提示）。
 * @param executorId - 执行器 id。
 */
export function loginFamilyOf(executorId: string): string {
  return isAgyFamily(executorId) ? AGY_FAMILY_ID : executorId
}

/** 弹窗是否由用户贴回授权码（按家族判定）。 */
export function pastesCode(executorId: string): boolean {
  return PASTES_CODE.has(loginFamilyOf(executorId))
}

export const LOGIN_URL_HOSTS: Readonly<Record<string, readonly string[]>> = {
  codex: ['auth.openai.com'],
  'claude-code': ['claude.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com'],
  agy: ['accounts.google.com'],
}

/**
 * 弹窗里由用户贴回授权码的执行器（Claude Code、agy：CLI 打印授权网址后等授权码）；其余（codex）显示一次性码、不收授权码。
 * 登录会话的就绪判据（等到贴码提示才进入等你授权）与弹窗的提示句都按它判定（F047-QA-001：不在各处写死执行器 id）。
 */
export const PASTES_CODE: ReadonlySet<string> = new Set(['claude-code', 'agy'])

export interface LoginOutput {
  readonly url?: string
  readonly code?: string
  readonly needsCode: boolean
  readonly invalidCode: boolean
  readonly lastLine?: string
}

const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
// ECMA-48：参数字节 0x30–0x3F（含 `< = > ?`）、中间字节 0x20–0x2F、终止字节 0x40–0x7E（F046-CODE-007）
const CSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'gu')
const OSC = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'gu')
const OTHER_ESC = new RegExp(`${ESC}[@-Z\\\\-_]`, 'gu')

/** 去掉 ANSI CSI / OSC / 单字符转义与回车，保留换行。 */
export function stripAnsi(text: string): string {
  return text.replace(OSC, '').replace(CSI, '').replace(OTHER_ESC, '').replace(/\r/gu, '')
}

const URL_RE = /https?:\/\/[^\s"'<>)\]]+/gu
const CODE_RE = /\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/u

/** 白名单校验：https，且主机名等于白名单域名或是其子域名。 */
export function allowedLoginUrl(executorId: string, raw: string): boolean {
  const hosts = LOGIN_URL_HOSTS[loginFamilyOf(executorId)]
  if (hosts === undefined) return false
  let u: URL
  try { u = new URL(raw) } catch { return false }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '') return false
  const host = u.hostname.toLowerCase()
  return hosts.some(h => host === h || host.endsWith(`.${h}`))
}

function firstAllowedUrl(executorId: string, text: string): string | undefined {
  for (const m of text.matchAll(URL_RE)) if (allowedLoginUrl(executorId, m[0])) return m[0]
  return undefined
}

/**
 * Claude 拒收授权码的几种说法：服务端拒码「Invalid code」（≤ 2.1.280 等）；2.1.3xx 起先在本地校验形态——缺「#」说
 * 「That doesn't look like the full code…」、只有 4–10 位数字说「That looks like a verification code…」（BUG-20261123001）。
 */
const CLAUDE_REJECTED_RE = /invalid code|doesn['\u2019]t look like the full code|looks like a verification code/iu

export function parseLoginOutput(id: string, raw: string): LoginOutput {
  const executorId = loginFamilyOf(id)
  const text = stripAnsi(raw)
  const lines = text.split('\n').map(l => l.trim()).filter(l => l !== '')
  const lastLine = lines.at(-1)
  const base = lastLine === undefined ? {} : { lastLine }
  if (executorId === 'codex') {
    const after = text.split(/one-time code/iu)[1]
    const code = after === undefined ? undefined : CODE_RE.exec(after)?.[0]
    const link = text.split(/open this link/iu).slice(1).join('open this link')
    const url = link === '' ? undefined : firstAllowedUrl(executorId, link)
    return { ...base, ...(url === undefined ? {} : { url }), ...(code === undefined ? {} : { code }), needsCode: false, invalidCode: false }
  }
  if (executorId === 'claude-code') {
    const visit = text.split(/visit:/iu).slice(1).join('visit:')
    const url = visit === '' ? undefined : firstAllowedUrl(executorId, visit)
    // 「无效」只说明这段输出里出现过；调用方按提交授权码时的输出位置切片后再判（login-session 的 submitCode）
    return { ...base, ...(url === undefined ? {} : { url }), needsCode: /paste code here/iu.test(text), invalidCode: CLAUDE_REJECTED_RE.test(text) }
  }
  if (executorId === 'agy') {
    const link = text.split(/open this link/iu).slice(1).join('open this link')
    const url = link === '' ? undefined : firstAllowedUrl(executorId, link)
    // 错码时 agy 打印「couldn't log in: …」后退出（不重新等待）：走结束流程，原因取末行，这里不判「无效」
    return { ...base, ...(url === undefined ? {} : { url }), needsCode: /paste the authorization code/iu.test(text), invalidCode: false }
  }
  return { ...base, needsCode: false, invalidCode: false }
}
