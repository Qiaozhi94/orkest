/**
 * F046 改版 T926 [TEST]（`FR-007`、`FR-008`、`AC-010`；兼作 T025a 的 verify）—— 登录输出解析纯函数。
 * 验收轨，只依据 spec FR-007 / FR-008 / NFR-001、design §4「登录输出解析」与探针 H2 / H3 的实测输出形状（样本见 `./login-support.ts`），
 * 不读改版产品文件。
 *
 * 被测接口（实现轨照此实现）：`packages/core-ui/src/client/login-parse.ts`
 * - `stripAnsi(text): string`；
 * - `parseLoginOutput(executorId: 'codex' | 'claude-code', text): { url?, code?, needsCode, invalidCode, lastLine? }`，
 *   输入是**累积的原始输出**（含 ANSI、`\r`），函数内部自己去控制序列；
 * - `LOGIN_URL_HOSTS`：codex `['auth.openai.com']`，claude-code `['claude.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com']`；
 *   按 URL 解析后的 hostname 精确匹配或为其子域名，且必须 https。
 *
 * 验收轨补充假设（实现轨照此实现；有异议在检视里提）：
 * 1. `url` 是输出里那段网址原文（不改写；样本网址的 `new URL().href` 与原文相同，规范化也不影响断言）。
 * 2. 网址按 design §4 的锚点取：codex 取「Open this link」之后的首个网址，claude-code 取「visit:」之后的首个网址；锚点之前的网址不算。
 * 3. 一次性码只对 codex：「Enter this one-time code」之后首个 `[A-Z0-9]{4}-[A-Z0-9]{4,6}`；claude-code 恒无 `code`。
 * 4. `needsCode` 只对 claude-code（出现「Paste code here」）；`invalidCode` = 出现「Invalid code」或 2.1.3xx 的本地拒码句（BUG-20261123001）。codex 两者恒为 false。
 * 5. `lastLine` = 去控制序列后最后一个非空行（trim 后）。
 * 6. `stripAnsi` 去掉 CSI（含私有模式 `?25l`）、OSC（BEL 或 ST 结尾，含 OSC 8 超链接）与 `\r`；可见文字顺序不变。
 *
 * 红灯期（2026-11-22）全部用例挂 `todo`；转绿时由实现轨去掉 `todo`，断言不改（Phase 0 纪律）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  CLAUDE_CHUNKS, CLAUDE_INVALID_CHUNK, CLAUDE_INVALID_LINE, CLAUDE_URL, CODEX_CHUNKS, CODEX_CODE, CODEX_LAST_LINE, CODEX_URL, joined,
} from './login-support.ts'
import { AGY_ANSI_TEXT, AGY_BAD_CODE, AGY_BAD_LINE, AGY_OK_LINE, AGY_URL, agyBadReply, agyGoodReply, agyJoined } from './login-agy-support.ts'

interface Parsed {
  readonly url?: string
  readonly code?: string
  readonly needsCode: boolean
  readonly invalidCode: boolean
  readonly lastLine?: string
}

interface LoginParseApi {
  stripAnsi(text: string): string
  parseLoginOutput(executorId: 'codex' | 'claude-code' | 'agy', text: string): Parsed
  readonly LOGIN_URL_HOSTS: Readonly<Record<string, readonly string[]>>
}

const TODO = {}
const E = String.fromCharCode(27)
const BEL = String.fromCharCode(7)

/** 动态加载尚未提供的模块：缺模块 / 缺导出时失败在这一句上（不让整个文件加载失败）。 */
async function load(): Promise<LoginParseApi> {
  let mod: Record<string, unknown>
  try { mod = await import(new URL('../src/client/login-parse.ts', import.meta.url).href) as Record<string, unknown> }
  catch (e) { return assert.fail(`login-parse.ts 尚未提供（T025a）：${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)}`) }
  for (const n of ['stripAnsi', 'parseLoginOutput']) assert.equal(typeof mod[n], 'function', `login-parse.ts 尚未导出 ${n}（T025a）`)
  assert.equal(typeof mod.LOGIN_URL_HOSTS, 'object', 'login-parse.ts 尚未导出 LOGIN_URL_HOSTS（T025a）')
  return mod as unknown as LoginParseApi
}

const CODEX_TEXT = joined(CODEX_CHUNKS)
const CLAUDE_TEXT = joined(CLAUDE_CHUNKS)
const codexLink = (url: string): string => `1. Open this link in your browser and sign in to your account\r\n   ${E}[94m${url}${E}[0m\r\n\r\n`
const claudeLink = (url: string): string => `Opening browser to sign in…\r\nIf the browser didn't open, visit: ${url}\r\nPaste code here if prompted > `

// ---------------------------------------------------------------- 白名单与去控制序列

test('LOGIN_URL_HOSTS：codex 只认 auth.openai.com；claude-code 认 claude.com / claude.ai / console.anthropic.com / platform.claude.com', TODO, async () => {
  const { LOGIN_URL_HOSTS } = await load()
  assert.deepEqual([...(LOGIN_URL_HOSTS.codex ?? [])], ['auth.openai.com'])
  assert.deepEqual([...(LOGIN_URL_HOSTS['claude-code'] ?? [])].sort(), ['claude.ai', 'claude.com', 'console.anthropic.com', 'platform.claude.com'])
})

test('stripAnsi：去掉 CSI（着色、清行、光标、私有模式）、OSC（BEL / ST 结尾，含 OSC 8 超链接）与回车，可见文字按序保留', TODO, async () => {
  const { stripAnsi } = await load()
  const raw = `${E}[1;32mgreen${E}[0m plain\r\n${E}[2K${E}[1Gline2${E}[?25l${E}[?25h\r\n`
    + `${E}]0;window title${BEL}after-osc\r\n${E}]8;;https://claude.com/x${E}\\link${E}]8;;${E}\\\r\n`
  assert.ok(raw.includes(E) && raw.includes('\r'), '前提：输入含 ESC 与回车')
  const out = stripAnsi(raw)
  assert.doesNotMatch(out, new RegExp(`[${E}${BEL}\\r]`, 'u'), '不剩 ESC / BEL / 回车')
  assert.deepEqual(out.split('\n').map(l => l.trim()).filter(l => l !== ''), ['green plain', 'line2', 'after-osc', 'link'])
  assert.equal(stripAnsi('abc\ndef'), 'abc\ndef', '纯文本原样')
})

// ---------------------------------------------------------------- codex（探针 H2）

test('codex：真实输出形状（SGR 着色、CRLF、网址中间切块的累积文本）解析出官方网址与一次性码；不需要贴码', TODO, async () => {
  const { parseLoginOutput } = await load()
  assert.ok(CODEX_CHUNKS[1]?.endsWith('https://auth.op'), '前提：样本在网址中间切块')
  const r = parseLoginOutput('codex', CODEX_TEXT)
  assert.equal(r.url, CODEX_URL)
  assert.equal(r.code, CODEX_CODE)
  assert.equal(r.needsCode, false)
  assert.equal(r.invalidCode, false)
  assert.equal(r.lastLine, CODEX_LAST_LINE, '最后一句非空行（去控制序列后）')
})

test('codex：累积到一半——网址还没完整时不认（半截域名不在白名单）；网址到了、码没到时只有网址', TODO, async () => {
  const { parseLoginOutput } = await load()
  const half = parseLoginOutput('codex', joined(CODEX_CHUNKS, 2))
  assert.equal(half.url, undefined, '半截网址 https://auth.op 不认')
  assert.equal(half.code, undefined)
  const urlOnly = parseLoginOutput('codex', joined(CODEX_CHUNKS, 3))
  assert.equal(urlOnly.url, CODEX_URL)
  assert.equal(urlOnly.code, undefined, '「Enter this one-time code」后还没有码')
})

test('codex：一次性码只取「Enter this one-time code」之后的首个；之前出现的同形串不算', TODO, async () => {
  const { parseLoginOutput } = await load()
  const decoy = `build ZZ99-YY88 ready\r\n${CODEX_TEXT}`
  assert.match(decoy, /ZZ99-YY88/u, '前提：锚点之前有同形串')
  assert.equal(parseLoginOutput('codex', decoy).code, CODEX_CODE)
})

test('codex：网址只取「Open this link」之后的首个；之前出现的官方域名网址不算', TODO, async () => {
  const { parseLoginOutput } = await load()
  const decoy = `see https://auth.openai.com/docs/help\r\n${CODEX_TEXT}`
  assert.equal(parseLoginOutput('codex', decoy).url, CODEX_URL)
})

const codexRejected: readonly string[] = [
  'http://auth.openai.com/codex/device',
  'https://auth.openai.com.evil.test/codex/device',
  'https://auth.openai.com@evil.test/codex/device',
  'https://evil.test/auth.openai.com/codex/device',
  'https://xauth.openai.com/codex/device',
  'https://openai.com/codex/device',
  'https://claude.com/cai/oauth/authorize?x=1',
]

for (const url of codexRejected) {
  test(`codex：白名单外 / 非 https / 伪造域名不认——${url}`, TODO, async () => {
    const { parseLoginOutput } = await load()
    const text = codexLink(url)
    assert.ok(text.includes(url), '前提：网址在「Open this link」之后')
    assert.equal(parseLoginOutput('codex', text).url, undefined)
  })
}

test('codex：白名单域名的子域名照认（eu.auth.openai.com）', TODO, async () => {
  const { parseLoginOutput } = await load()
  assert.equal(parseLoginOutput('codex', codexLink('https://eu.auth.openai.com/codex/device')).url, 'https://eu.auth.openai.com/codex/device')
})

test('codex：输出里出现贴码提示与「Invalid code」字样也不算（只对 claude-code）', TODO, async () => {
  const { parseLoginOutput } = await load()
  const r = parseLoginOutput('codex', CLAUDE_TEXT + CLAUDE_INVALID_CHUNK)
  assert.equal(r.url, undefined, 'claude.com 不在 codex 白名单')
  assert.equal(r.needsCode, false)
  assert.equal(r.invalidCode, false)
})

// ---------------------------------------------------------------- claude-code（探针 H3）

test('claude-code：真实输出形状（「visit:」后的长网址、查询串中间切块）解析出完整网址与贴码提示；没有一次性码', TODO, async () => {
  const { parseLoginOutput } = await load()
  assert.ok(!CLAUDE_CHUNKS[2]?.includes(CLAUDE_URL), '前提：样本在查询串中间切块')
  const r = parseLoginOutput('claude-code', CLAUDE_TEXT)
  assert.equal(r.url, CLAUDE_URL, '完整网址（含查询串）')
  assert.equal(r.code, undefined)
  assert.equal(r.needsCode, true, '出现「Paste code here」')
  assert.equal(r.invalidCode, false)
})

test('claude-code：贴码提示出现之前 needsCode 为 false', TODO, async () => {
  const { parseLoginOutput } = await load()
  const r = parseLoginOutput('claude-code', joined(CLAUDE_CHUNKS, 4))
  assert.equal(r.url, CLAUDE_URL)
  assert.equal(r.needsCode, false)
})

test('claude-code：CLI 回「Invalid code」——invalidCode 为真、仍在等贴码，lastLine 是那句原因', TODO, async () => {
  const { parseLoginOutput } = await load()
  const r = parseLoginOutput('claude-code', CLAUDE_TEXT + CLAUDE_INVALID_CHUNK)
  assert.equal(r.invalidCode, true)
  assert.equal(r.needsCode, true)
  assert.equal(r.url, CLAUDE_URL)
  assert.equal(r.lastLine, CLAUDE_INVALID_LINE)
})

// BUG-20261123001：Claude ≥ 2.1.3xx 先在本地校验贴入的码形态（缺「#」、或只有 4–10 位数字的验证码），不再说「Invalid code」——
// 两句原文取自 2.1.331 可执行文件；不认它们时弹窗永远停在「正在确认登录结果…」。
for (const line of [
  'That doesn\'t look like the full code. Copy all of it, including the # in the middle.',
  'That doesn\u2019t look like the full code. Copy all of it, including the # in the middle.',
  'That looks like a verification code. Enter it in your browser, on the page that asks for it. If a page then shows a longer code, paste it here.',
]) {
  test(`claude-code：本地拒码「${line.slice(0, 36)}…」——invalidCode 为真、仍在等贴码`, async () => {
    const { parseLoginOutput } = await load()
    const r = parseLoginOutput('claude-code', `${CLAUDE_TEXT}\r\n${E}[31m${line}${E}[39m\r\nPaste code here if prompted > `)
    assert.equal(r.invalidCode, true)
    assert.equal(r.needsCode, true)
    assert.equal(r.url, CLAUDE_URL)
  })
}

test('claude-code：OSC 8 超链接包裹的网址（ST 结尾）去控制序列后照认', TODO, async () => {
  const { parseLoginOutput } = await load()
  const url = 'https://claude.ai/oauth/authorize?code=true&state=osc8'
  const text = `If the browser didn't open, visit: ${E}]8;;${url}${E}\\${url}${E}]8;;${E}\\\r\nPaste code here if prompted > `
  assert.equal(parseLoginOutput('claude-code', text).url, url)
})

test('claude-code：同形一次性码串不当作码（claude 没有一次性码）', TODO, async () => {
  const { parseLoginOutput } = await load()
  assert.equal(parseLoginOutput('claude-code', `Enter this one-time code\r\n   ABCD-EFGH\r\n${CLAUDE_TEXT}`).code, undefined)
})

for (const host of ['claude.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com']) {
  test(`claude-code：白名单域名 ${host} 照认`, TODO, async () => {
    const { parseLoginOutput } = await load()
    const url = `https://${host}/oauth/authorize?code=true&state=t926`
    assert.equal(parseLoginOutput('claude-code', claudeLink(url)).url, url)
  })
}

const claudeRejected: readonly string[] = [
  'http://claude.ai/oauth/authorize?code=true',
  'https://claude.com.evil.test/oauth/authorize?code=true',
  'https://evil-claude.com/oauth/authorize?code=true',
  'https://claude.ai@evil.test/oauth/authorize?code=true',
  'https://anthropic.com/oauth/authorize?code=true',
  'https://auth.openai.com/codex/device',
]

for (const url of claudeRejected) {
  test(`claude-code：白名单外 / 非 https / 伪造域名不认——${url}`, TODO, async () => {
    const { parseLoginOutput } = await load()
    const text = claudeLink(url)
    assert.ok(text.includes(`visit: ${url}`), '前提：网址在「visit:」之后')
    assert.equal(parseLoginOutput('claude-code', text).url, undefined)
  })
}

test('F046-CODE-007：CSI 私有参数字节（< = >）也去掉，紧贴网址的 ESC[>4;2m 不被吞进网址', async () => {
  const { stripAnsi, parseLoginOutput } = await load()
  const E = String.fromCharCode(27)
  assert.equal(stripAnsi(`a${E}[>4;2mb${E}[=5hc${E}[<1;2;3Md`), 'abcd')
  const out = parseLoginOutput('claude-code', `If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true${E}[>4;2m\r\nPaste code here if prompted > `)
  assert.equal(out.url, 'https://claude.com/cai/oauth/authorize?code=true')
})

// ---------------------------------------------------------------- agy（F047 T907：弹窗登录，用户 2026-11-23 裁决）
//
// 依据 F047 spec FR-007、design §4「登录」：网址只认 https 且主机名 `accounts.google.com`，取「Open this link」之后首个；
// `needsCode` = 出现「paste the authorization code」；不判「无效码」（agy 错码即退出，走结束流程：重新检查 + 末行原因）。
// 红灯期挂 todo（T022 尚未给 agy 规则）；转绿时去掉 todo，断言不改。

const agyLink = (url: string): string => `Open this link in a browser to log in with Google:\r\n\r\n  ${url}\r\n\r\n`

test('agy：LOGIN_URL_HOSTS.agy 恰为 accounts.google.com', async () => {
  const { LOGIN_URL_HOSTS } = await load()
  assert.deepEqual([...(LOGIN_URL_HOSTS['agy'] ?? [])], ['accounts.google.com'])
})

test('agy：真实输出形状（CRLF、两格缩进、网址中间切块的累积文本）解析出完整 accounts.google.com 网址与贴码提示；没有一次性码、不判无效码', async () => {
  const { parseLoginOutput } = await load()
  assert.ok(!agyJoined(2).includes(AGY_URL), '前提：样本在网址中间切块')
  const r = parseLoginOutput('agy', agyJoined())
  assert.equal(r.url, AGY_URL, '完整网址（跨块拼接、含查询串）')
  assert.equal(r.code, undefined)
  assert.equal(r.needsCode, true, '出现「paste the authorization code」')
  assert.equal(r.invalidCode, false)
})

test('agy：网址到了、贴码提示还没到时 needsCode 为 false', async () => {
  const { parseLoginOutput } = await load()
  const r = parseLoginOutput('agy', agyJoined(3))
  assert.equal(r.url, AGY_URL)
  assert.equal(r.needsCode, false)
})

test('agy：SGR 着色包裹的输出去控制序列后照样解析出网址与贴码提示', async () => {
  const { parseLoginOutput } = await load()
  assert.ok(AGY_ANSI_TEXT.includes(String.fromCharCode(27)), '前提：输入含 ESC')
  const r = parseLoginOutput('agy', AGY_ANSI_TEXT)
  assert.equal(r.url, AGY_URL)
  assert.equal(r.needsCode, true)
})

test('agy：网址只取「Open this link」之后的首个；之前出现的 accounts.google.com 网址不算', async () => {
  const { parseLoginOutput } = await load()
  const decoy = `see https://accounts.google.com/help/decoy\r\n${agyJoined()}`
  assert.equal(parseLoginOutput('agy', decoy).url, AGY_URL)
  assert.equal(parseLoginOutput('agy', 'https://accounts.google.com/o/oauth2/auth?state=no-anchor\r\n').url, undefined, '没有「Open this link」锚点即不认')
})

test('agy：授权码错误后——lastLine 是「couldn\'t log in: …」那句，invalidCode 仍为 false（agy 不重新等待，走结束流程）', async () => {
  const { parseLoginOutput } = await load()
  const r = parseLoginOutput('agy', agyJoined() + agyBadReply(AGY_BAD_CODE))
  assert.equal(r.lastLine, AGY_BAD_LINE)
  assert.equal(r.invalidCode, false)
  assert.equal(r.url, AGY_URL)
})

test('agy：授权码正确后 lastLine 是「Logged in as …」', async () => {
  const { parseLoginOutput } = await load()
  assert.equal(parseLoginOutput('agy', agyJoined() + agyGoodReply('4/0AVG7fiQ-ok')).lastLine, AGY_OK_LINE)
})

const agyRejected: readonly string[] = [
  'http://accounts.google.com/o/oauth2/auth?state=t907',
  'https://evil.example/o/oauth2/auth?state=t907',
  'https://accounts.google.com.evil.example/o/oauth2/auth?state=t907',
  'https://accounts.google.com@evil.example/o/oauth2/auth?state=t907',
  'https://evil.example/accounts.google.com/o/oauth2/auth',
  'https://xaccounts.google.com/o/oauth2/auth?state=t907',
  'https://google.com/o/oauth2/auth?state=t907',
  'https://antigravity.google/oauth-callback?state=t907',
  'https://auth.openai.com/codex/device',
]

for (const url of agyRejected) {
  test(`agy：白名单外 / 非 https / 伪造域名不认——${url}`, async () => {
    const { parseLoginOutput } = await load()
    const text = agyLink(url)
    assert.ok(text.includes(url), '前提：网址在「Open this link」之后')
    assert.equal(parseLoginOutput('agy', text).url, undefined)
  })
}

test('agy：codex / Claude Code 的输出不被当成 agy 的网址与贴码提示（各执行器各自的规则）', async () => {
  const { parseLoginOutput } = await load()
  const r = parseLoginOutput('agy', CODEX_TEXT + CLAUDE_TEXT)
  assert.equal(r.url, undefined, 'auth.openai.com / claude.com 不在 agy 白名单')
  assert.equal(r.needsCode, false, '「Paste code here」不是 agy 的贴码提示')
  assert.equal(parseLoginOutput('codex', agyJoined()).url, undefined, '反向：accounts.google.com 不在 codex 白名单')
})
