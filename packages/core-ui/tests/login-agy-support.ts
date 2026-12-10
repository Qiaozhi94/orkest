/**
 * F047 T907 [TEST] 支架：agy `acp --login` 的登录输出样本（弹窗登录，用户 2026-11-23 裁决）。
 * 验收轨只依据 F047 spec FR-007 / AC-003、design §1「登录入口（变更）」/ §4「登录」与 F046 design §4「弹窗登录（改版）」，不读 T022 产品实现。
 *
 * 样本照 2026-11-23 实测 agy 1.5.14 `agy acp --login --disable-telemetry --gemini-dir <dir>` 的输出重建（agy 1.5.13 同形：
 * 「Open this link…」行、空行、两格缩进的 `accounts.google.com` 网址、空行、贴码提示；授权码错误即打印「couldn't log in: …」并以 1 退出、
 * 不重新等待；正确即「Logged in as <email>.」并以 0 退出）。查询串里的 code_challenge / state 换成假的；加上终端的 CRLF、命令回显与
 * 授权码回显，并在网址中间切块，模拟登录终端累积的原始输出。
 */
import type { LoginScript } from './login-support.ts'

const E = String.fromCharCode(27)

export const AGY_COMMAND = "'/opt/cli bin/agy' acp --login --disable-telemetry --gemini-dir /p/prof/orkest/agy-home/.gemini"

export const AGY_URL = 'https://accounts.google.com/o/oauth2/auth?access_type=offline'
  + '&client_id=1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com'
  + '&code_challenge=F047testChallenge0123456789abcdefABCDEF-_xyz&code_challenge_method=S256&prompt=consent'
  + '&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code'
  + '&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email'
  + '&state=f047-test-state-0123456789'

export const AGY_PROMPT = 'Then paste the authorization code, or the full URL of the page you land on, and press Enter: '
export const AGY_BAD_LINE = 'couldn\'t log in: token exchange failed: oauth2: "invalid_grant" "Bad Request"'
export const AGY_OK_LINE = 'Logged in as f047-user@example.com.'
export const AGY_BAD_CODE = '4/0AVG7fiQ-f047-bad-code'
export const AGY_GOOD_CODE = '4/0AVG7fiQ-f047-good-code'

/** `exec <命令>` 之后 agy 的输出：网址中间切块；贴码提示单独一块（晚于网址到达）。 */
export const AGY_CHUNKS: readonly string[] = [
  `exec ${AGY_COMMAND}\r\n`,
  `Open this link in a browser to log in with Google:\r\n\r\n  ${AGY_URL.slice(0, 120)}`,
  `${AGY_URL.slice(120)}\r\n\r\n`,
  AGY_PROMPT,
]

/** 授权码错误：终端回显授权码，agy 打印原因后退出（不重新等待）。 */
export const agyBadReply = (code: string): string => `${code}\r\n${AGY_BAD_LINE}\r\n`
/** 授权码正确：回显后打印「Logged in as …」并退出。 */
export const agyGoodReply = (code: string): string => `${code}\r\n${AGY_OK_LINE}\r\n`

/** 同一段输出加上 SGR 着色（网址、提示加粗），检验去控制序列后照样解析。 */
export const AGY_ANSI_TEXT = `exec ${AGY_COMMAND}\r\n${E}[1mOpen this link in a browser to log in with Google:${E}[0m\r\n\r\n  ${E}[4;34m${AGY_URL}${E}[0m\r\n\r\n${E}[1m${AGY_PROMPT}${E}[0m`

/**
 * 登录终端替身脚本：网址先到、贴码提示晚 120 ms 才到（模拟 agy 先印网址再印提示；就绪判据须等到提示才进 awaiting-user）。
 * `onCode` 由用例给（错码：回原因并退出；正确码：回「Logged in as」并退出）。
 */
export const agyScript = (onCode?: LoginScript['onCode']): LoginScript => ({
  afterExec: [
    { at: 5, data: AGY_CHUNKS[0] as string },
    { at: 20, data: AGY_CHUNKS[1] as string },
    { at: 35, data: AGY_CHUNKS[2] as string },
    { at: 155, data: AGY_CHUNKS[3] as string },
  ],
  ...(onCode === undefined ? {} : { onCode }),
})

export const agyJoined = (n = AGY_CHUNKS.length): string => AGY_CHUNKS.slice(0, n).join('')
