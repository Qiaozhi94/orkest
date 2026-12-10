/**
 * F046 T901 [TEST]（`US-001`、`US-002`、`AC-001`；兼作 T009 / T011 的 verify）—— 运行时 adapter 页的登录入口、确认层与降级区；
 * 改版后兼作 T027 的 verify（`AC-009`、`AC-011`、`AC-012`、`UX-003`、`UX-004`：登录弹窗与重新登录确认步的结构断言）。
 * 验收轨，只依据 spec FR-001 / FR-005 / FR-007 / FR-008 / UX-001–004 与 design §6 的公开约定，不读 F046 产品实现。
 *
 * 为什么是结构断言：core-ui 的单元测试跑在 node 上，没有 DOM 渲染设施（仓里没有 react-dom / happy-dom，.tsx 不能直接 import；
 * 现有 tsx 的单测一律读源码断言，如 `approval-rules-panel.test.ts`）。因此本文件对界面源码做结构断言（锚点、文案、
 * 入口与登录态无关、复制走 F042 `copyOrSelect`、输入框），**真实的点击行为**由 `e2e/login-terminal.spec.ts` 在真实浏览器里断言。
 *
 * **F046 改版（用户 2026-11-22）口径变更**（spec FR-001 / FR-007 / UX-003 / UX-004、§7「改版：弹窗登录」）：
 * - 登录态行的入口由「在终端登录」（`data-login-terminal`）改为「登录」（`data-login-start=<executorId>`），点击打开登录弹窗；
 *   原 `data-login-terminal` 按钮从界面撤掉，右栏终端路径改由弹窗里的「改用终端」（`data-login-use-terminal`）进入原确认层。
 *   受影响的旧用例：「FR-001 范围」「AC-001 按钮」「AC-001 / UX-001 确认层」——入口锚点与文案换成新口径，其余断言照旧
 *   （执行器范围仍是 codex / Claude Code，确认层内容不变，另加「确认层经『改用终端』进入」）。
 * - 「入口不按登录态分支」收窄为「`data-login-start` 按钮本身（开标签及其前三行）不按登录态判断」：改版的重新登录确认步（AC-012）
 *   必须读登录态，判断可以在同文件的弹窗里，但按钮在已登录时仍要显示（便于换账号）——语义不变，只是不再要求整个文件不提登录态。
 * - 「AC-001：只复制命令走 copyOrSelect」「OpenCode 仍是终端登录命令」两例语义不变，只把扫描范围从旧入口锚点换成确认层 / 降级区锚点；
 *   降级区一例不受影响。
 * - 改口径的旧用例与新用例挂 `todo`（实现未改，现在会红）；不受影响的三例照常执行、保持绿。
 *
 * 扫描范围：`packages/core-ui/src/client/**` 下含登录锚点的 `.tsx`（不假定组件放在哪个文件）＋ `adapter-page.tsx`；
 * 文案在这些 .tsx 与路径含 `login` 的 .ts（文案常量可能单独成文件）里找。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. `runtime-model.ts` 导出 `TERMINAL_LOGIN_EXECUTORS: ReadonlySet<string>`，F046 时恰为 codex 与 claude-code，F047 加 agy（FR-001 范围；「登录」按钮同样按它判定）；
 * 2. 入口按执行器决定、与登录态无关（见上「收窄」）；
 * 3. 预填与显示的命令都来自 `loginCommandFor(executorId, cliPath)`；
 * 4. 无剪贴板退化为选中时的提示含「Ctrl+C」（design §6：「按 Ctrl+C 复制」）；
 * 5. 弹窗经 `startLoginSession(` 起登录会话、失败原因经 `degradeReasonOf(`；授权码输入框只在 `needsCode` 时出现，带 `autoComplete="off"` 与
 *    `spellCheck={false}`（UX-003「关闭自动填充与拼写检查」）；
 * 6. 重新登录确认步（AC-012，用户 2026-11-22 补充）：只在登录态 `=== 'signed_in'` 时出现（未登录与未知都直接开始，故不得写成 `!== 'signed_out'`）；
 *    「继续登录」按钮带 `onClick`。「点继续登录之前不起会话」的运行期行为无法在无 DOM 的单测里断言，e2e 也造不出已登录态，未覆盖（见汇报）。
 *
 * 红灯期（2026-11-22）以 `todo` 挂红；转绿时去掉 `todo`，断言不改。
 *
 * **F047 T907（用户 2026-11-23 裁决）**：agy 改走登录弹窗，取代 T015 的两例（`env HOME=… agy` 命令、「直进确认层 + 走完首次引导」）；
 * 新增五例与补充假设 7 / 8 见文件末段，红灯期挂 `todo`（T022）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../src/client/', import.meta.url))
const ADAPTER_PAGE = 'views/runtime/adapter-page.tsx'
const TODO_T027 = {}
const TODO_T011 = {}
const KEEP = {}

const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1')
const allFiles = (): string[] => (readdirSync(SRC, { recursive: true }) as string[]).map(String)

/** 含某个锚点的 .tsx（相对 src/client）。 */
function filesWith(anchor: RegExp): string[] {
  return allFiles().filter(f => f.endsWith('.tsx')).filter(f => anchor.test(strip(read(f))))
}

const LOGIN_ANCHORS = /data-login-(?:start|dialog|use-terminal|relogin-|terminal|open-url|code|copy|submit|result|cancel)/u

/** 登录入口相关界面源码（去注释后拼在一起）＋ 路径含 login 的 .ts（文案常量）；没有「登录」入口时失败在「尚未提供」上。 */
function loginUi(task: string): { readonly files: readonly string[]; readonly code: string; readonly texts: string } {
  const entry = filesWith(/data-login-start\b/u)
  assert.ok(entry.length > 0, `「登录」入口尚未提供（${task}：含 data-login-start 锚点的 .tsx）`)
  const files = [...new Set([...entry, ...filesWith(LOGIN_ANCHORS)])]
  const code = files.map(f => strip(read(f))).join('\n')
  const copy = allFiles().filter(f => f.endsWith('.ts') && /login/iu.test(f)).map(f => strip(read(f)))
  return { files, code, texts: [code, ...copy].join('\n') }
}

/** 某锚点所在的 JSX 开标签（从 `<` 到第一个 `>` 之后不在 `{}` 里的位置，近似）。 */
function openTagsWith(code: string, anchor: string): string[] {
  const out: string[] = []
  let from = 0
  for (;;) {
    const i = code.indexOf(anchor, from)
    if (i < 0) return out
    const start = code.lastIndexOf('<', i)
    let depth = 0
    let end = i
    for (; end < code.length; end++) {
      const ch = code[end]
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '>' && depth === 0 && code[end - 1] !== '=') break
    }
    out.push(code.slice(start, end + 1))
    from = i + anchor.length
  }
}

// ---------------------------------------------------------------- 改口径的旧用例（T901 → 改版）

test('FR-001 范围：codex、Claude Code 与 agy（F047 T015 delta）有「登录」入口，其它执行器（OpenCode）没有', TODO_T027, async () => {
  const model = await import('../src/client/views/runtime/runtime-model.ts') as Record<string, unknown>
  const set = model.TERMINAL_LOGIN_EXECUTORS as ReadonlySet<string> | undefined
  assert.ok(set instanceof Set, 'runtime-model.ts 尚未导出 TERMINAL_LOGIN_EXECUTORS（T009）')
  assert.deepEqual([...set].sort(), ['agy', 'claude-code', 'codex'])
  const { code } = loginUi('T027')
  assert.match(code, /TERMINAL_LOGIN_EXECUTORS/u, '入口按 TERMINAL_LOGIN_EXECUTORS 判定执行器')
})

test('AC-001 / AC-009：登录态行有「登录」按钮（data-login-start=<executorId>），按钮本身不按登录态判断；原「在终端登录」按钮（data-login-terminal）撤掉', TODO_T027, () => {
  const { files, texts } = loginUi('T027')
  const entry = filesWith(/data-login-start\b/u)
  assert.match(texts, />\s*登录\s*<|['"`]登录['"`]/u, '按钮文案「登录」（FR-001）')
  const page = strip(read(ADAPTER_PAGE))
  assert.ok(files.includes(ADAPTER_PAGE) || entry.some(f => page.includes(f.split('/').at(-1)?.replace(/\.tsx$/u, '') ?? '\0')), 'adapter 页渲染该入口')
  for (const f of entry) {
    const code = strip(read(f))
    const tags = openTagsWith(code, 'data-login-start')
    assert.ok(tags.length > 0)
    for (const tag of tags) {
      assert.match(tag, /^<button\b/u, `${f}：data-login-start 在按钮上`)
      const at = code.indexOf(tag)
      const before = code.slice(0, at).split('\n').slice(-4).join('\n')
      assert.doesNotMatch(before + tag, /signed_in|signed_out|auth\??\.state/u, `${f}：「登录」按钮不按登录态显示 / 隐藏（已登录时按钮仍在，便于换账号）`)
    }
  }
  assert.deepEqual(filesWith(/data-login-terminal(?![-\w])/u), [], '原 data-login-terminal 按钮不再出现（兜底入口在弹窗里的「改用终端」）')
})

test('AC-001 / UX-001：确认层（data-login-terminal-confirm）经弹窗「改用终端」（data-login-use-terminal）进入；写主机名、命令全文与「不会自动回车」，给「只复制命令」「打开终端」', TODO_T027, () => {
  const { code, texts } = loginUi('T027')
  assert.match(code, /data-login-use-terminal/u, '弹窗里有「改用终端」')
  assert.ok(texts.includes('改用终端'), '「改用终端」文案')
  assert.match(code, /data-login-terminal-confirm/u)
  for (const text of ['在主机终端登录', '不会自动回车', '只复制命令', '打开终端']) assert.ok(texts.includes(text), `确认层文案含「${text}」`)
  assert.match(code, /hostname/u, '确认层写主机名（运行时视图的机器主机名）')
  assert.match(code, /loginCommandFor\(/u, '命令全文取自 loginCommandFor(executorId, cliPath)（含 CLI 绝对路径）')
  assert.match(code, /openLoginTerminal\(/u, '「打开终端」走 host-terminal 的 openLoginTerminal')
})

// ---------------------------------------------------------------- 语义不变的旧用例（扫描范围换成确认层 / 降级区锚点）

/** 确认层与降级区所在的 .tsx（不依赖入口锚点）。 */
function fallbackUi(): { readonly files: readonly string[]; readonly code: string } {
  const files = filesWith(/data-login-terminal-(?:confirm|degraded)/u)
  assert.ok(files.length > 0, '确认层 / 降级区尚未提供（T009 / T011：含 data-login-terminal-confirm 的 .tsx）')
  return { files, code: files.map(f => strip(read(f))).join('\n') }
}

test('AC-001：「只复制命令」走 F042 copyOrSelect（无剪贴板时选中命令并提示按 Ctrl+C 复制），不另写一套复制', KEEP, () => {
  const { files, code } = fallbackUi()
  assert.match(code, /\bcopyOrSelect\s*\(/u, '复制经 copyOrSelect')
  assert.ok(files.some(f => /from\s+['"][^'"]*project\/project-copy(\.ts)?['"]/u.test(read(f))), '从 views/project/project-copy 引入（复用，不复制实现）')
  assert.match(code, /Ctrl\+C/u, '退化为选中时提示按 Ctrl+C 复制')
  assert.doesNotMatch(code, /navigator\s*\.\s*clipboard/u, '不绕过 copyOrSelect 直接写剪贴板')
})

test('AC-001：OpenCode 仍是「终端登录命令」（data-login-command），adapter 页两种入口并存', KEEP, () => {
  fallbackUi()
  const page = strip(read(ADAPTER_PAGE))
  assert.match(page, /data-login-command/u, 'OpenCode 等仍用 data-login-command')
  assert.match(page, /终端登录命令/u)
})

test('AC-005 / UX-002：降级区 role="alert"、data-case，原因经 degradeReasonOf，带命令与「复制命令」；中断提示一行', TODO_T011, () => {
  const files = filesWith(/data-login-terminal-degraded/u)
  assert.ok(files.length > 0, '降级区尚未提供（T011：含 data-login-terminal-degraded 的 .tsx）')
  const code = files.map(f => strip(read(f))).join('\n')
  assert.match(code, /role=["']alert["']/u)
  assert.match(code, /data-case=/u)
  assert.match(code, /degradeReasonOf\(/u, '原因只经 degradeReasonOf（design §7 原因文案唯一来源）')
  assert.ok(code.includes('复制命令'), '「复制命令」按钮')
  assert.match(code, /\bcopyOrSelect\s*\(/u, '复制只经 copyOrSelect')
  const interrupted = filesWith(/data-login-terminal-interrupted/u)
  assert.ok(interrupted.length > 0, '中断提示尚未提供（data-login-terminal-interrupted）')
  assert.ok(interrupted.map(f => read(f)).join('\n').includes('上次打开终端被中断，命令未填入'), '中断提示文案（FR-005）')
})

// ---------------------------------------------------------------- 改版新增（T027：AC-009 / AC-011 / AC-012、UX-003 / UX-004）

test('AC-009 / UX-004：登录弹窗 data-login-dialog=<executorId>、role="dialog"、标题「登录 <显示名>」含主机名；阶段文案与底部「取消」「改用终端」', TODO_T027, () => {
  const { code, texts } = loginUi('T027')
  const dialogs = filesWith(/data-login-dialog\b/u)
  assert.ok(dialogs.length > 0, '登录弹窗尚未提供（T027：含 data-login-dialog 的 .tsx）')
  const dialog = dialogs.map(f => strip(read(f))).join('\n')
  const tags = openTagsWith(dialog, 'data-login-dialog')
  assert.ok(tags.some(t => /role=["']dialog["']/u.test(t)), 'data-login-dialog 的元素 role="dialog"')
  assert.match(dialog, /hostname/u, '副标题写主机名')
  assert.match(texts, /(?<!终端)登录\s*\$\{|(?<!终端)登录\s*\{|['"`]登录 ['"`]/u, '标题「登录 <执行器显示名>」（不是确认层的「在主机终端登录」）')
  for (const text of [
    '正在启动登录',
    '在浏览器打开授权页，输入下面的一次性码（15 分钟内有效）',
    '在浏览器打开授权页，授权后把页面给出的授权码粘贴到下面',
    '正在确认登录结果',
    '已登录',
    '没有登录成功',
    '打开授权页',
    '复制',
    '提交',
    '取消',
    '改用终端',
  ]) assert.ok(texts.includes(text), `UX-004 文案含「${text}」`)
  for (const anchor of ['data-login-open-url', 'data-login-code', 'data-login-copy', 'data-login-code-input', 'data-login-submit', 'data-login-result', 'data-login-cancel', 'data-login-use-terminal']) {
    assert.ok(new RegExp(`${anchor}\\b`, 'u').test(code), `锚点 ${anchor}`)
  }
  assert.match(code, /startLoginSession\(/u, '弹窗经 login-session 的 startLoginSession 起登录')
  assert.match(code, /degradeReasonOf\(/u, '失败原因经 degradeReasonOf（「终端不可用：…」）')
})

test('AC-009 / NFR-001：「打开授权页」是新标签页链接 <a target="_blank" rel="noopener noreferrer">，不是程序化 window.open', TODO_T027, () => {
  const { code } = loginUi('T027')
  const tags = openTagsWith(code, 'data-login-open-url')
  assert.ok(tags.length > 0, '「打开授权页」尚未提供（data-login-open-url）')
  for (const tag of tags) {
    assert.match(tag, /^<a\b/u, '是 <a> 链接')
    assert.match(tag, /target=["']_blank["']/u)
    assert.match(tag, /rel=["']noopener noreferrer["']/u)
    assert.match(tag, /href=\{/u, 'href 取解析出的网址')
  }
  assert.doesNotMatch(code, /window\s*\.\s*open\s*\(/u)
})

test('AC-011 / UX-003：授权码输入框只给 Claude Code（按 needsCode 显示），关闭自动填充与拼写检查；提交经 submitCode，结果 data-login-result', TODO_T027, () => {
  const { code } = loginUi('T027')
  const inputs = openTagsWith(code, 'data-login-code-input')
  assert.equal(inputs.length, 1, '恰一个授权码输入框')
  const input = inputs[0] ?? ''
  assert.match(input, /^<input\b/u)
  assert.match(input, /auto[cC]omplete=(?:["']off["']|\{\s*["']off["']\s*\})/u, 'autocomplete="off"')
  assert.match(input, /spell[cC]heck=(?:\{\s*false\s*\}|["']false["'])/u, '关闭拼写检查（UX-003）')
  assert.match(code, /needsCode/u, '输入框按 needsCode 显示（codex 没有）')
  assert.match(code, /\.submitCode\(/u, '提交经 LoginSession.submitCode（校验在会话里）')
  assert.match(code, /data-login-result=/u)
})

test('AC-012：已登录时点「登录」先停在重新登录确认步（data-login-relogin-confirm）：文案写明先注销、中途取消也无法恢复，「继续登录」（data-login-relogin-go）与「取消」；只在 signed_in 时出现', TODO_T027, () => {
  const files = filesWith(/data-login-relogin-confirm\b/u)
  assert.ok(files.length > 0, '重新登录确认步尚未提供（T027：含 data-login-relogin-confirm 的 .tsx）')
  const { code: ui, texts } = loginUi('T027')
  const code = files.map(f => strip(read(f))).join('\n')
  for (const text of ['重新登录会先注销当前登录', '中途取消也无法恢复', '继续登录', '取消']) assert.ok(texts.includes(text), `确认步文案含「${text}」`)
  const go = openTagsWith(code, 'data-login-relogin-go')
  assert.ok(go.length > 0, '「继续登录」按钮（data-login-relogin-go）')
  for (const tag of go) {
    assert.match(tag, /^<button\b/u)
    assert.match(tag, /onClick=/u, '点「继续登录」才开始')
  }
  assert.match(ui, /===\s*['"]signed_in['"]|['"]signed_in['"]\s*===/u, '按登录态 === signed_in 判断')
  assert.doesNotMatch(ui, /!==?\s*['"]signed_out['"]|['"]signed_out['"]\s*!==?/u, '未知登录态不出确认步（不得写成 !== signed_out）')
})

// ---------------------------------------------------------------- F047 T907：agy 改走登录弹窗（用户 2026-11-23 裁决，取代 T015 的「直进确认层」）
//
// 依据 F047 spec FR-007 / AC-003 / §7 变更行、design §4「登录」、F046 spec 最后一条变更行。验收轨补充假设（实现轨照此实现；有异议在检视里提）：
// 7. `runtime-model.ts` 导出 `loginOfferedFor(e: { executorId, online }): boolean`——登录态行是否给「登录」：codex / Claude Code 恒给
//    （已登录时仍给，便于换账号，F046 AC-001），agy 只在离线（未登录 / 需要完成首次引导）时给，其它执行器（走「终端登录命令」或没有）不给；
//    登录态行经它判定。
// 8. `runtime-model.ts` 导出 `RELOGIN_SIGNS_OUT_EXECUTORS: ReadonlySet<string>`——「重新登录会先注销」确认步只对其中的执行器出现
//    （codex / Claude Code，F046 §7 实测与「按同样处理」）；agy 不在其中（入口只在离线时给，且 agy 的 `acp --login` 不撤销旧登录未见证据），
//    凡渲染 `data-login-relogin-confirm` 的界面都按它判定。


test('F047 FR-007：agy 的登录命令是 <agy> acp --login --disable-telemetry --gemini-dir <私有 HOME>/.gemini，私有目录与执行器插件同一规则', async () => {
  const { loginCommandFor } = await import('../src/client/views/runtime/runtime-model.ts')
  const { agyGeminiDirOf, agyPrivateHomeOf } = await import('@qiaozhi/orkest-contracts')
  const plugin = await import('../../executor-agy/src/private-dir.ts')
  assert.equal(plugin.agyPrivateHomeOf, agyPrivateHomeOf, '执行器插件与登录命令取同一个函数（唯一一处定义）')
  assert.equal(plugin.agyGeminiDirOf, agyGeminiDirOf)
  assert.equal(loginCommandFor('agy', '/home/u/.local/bin/agy', '/p/prof'), '/home/u/.local/bin/agy acp --login --disable-telemetry --gemini-dir /p/prof/orkest/agy-home/.gemini')
  assert.equal(loginCommandFor('agy', '/home/u/.local/bin/agy', '/p/prof'), `/home/u/.local/bin/agy acp --login --disable-telemetry --gemini-dir ${agyGeminiDirOf('/p/prof')}`, '目录按 contracts 的 agyGeminiDirOf')
  assert.equal(loginCommandFor('agy', '/home/u/.local/bin/agy', '/p/prof/'), '/home/u/.local/bin/agy acp --login --disable-telemetry --gemini-dir /p/prof/orkest/agy-home/.gemini', 'profileDir 末尾的 / 不重复')
  assert.equal(loginCommandFor('agy', undefined, '/p/my prof'), "agy acp --login --disable-telemetry --gemini-dir '/p/my prof/orkest/agy-home/.gemini'", '取不到路径用裸命令名；含空格的目录单引号转义')
  assert.equal(loginCommandFor('agy', '/opt/my tools/agy', '/p/prof'), "'/opt/my tools/agy' acp --login --disable-telemetry --gemini-dir /p/prof/orkest/agy-home/.gemini", '路径含空格时单引号转义')
  assert.equal(loginCommandFor('agy', '/x/a\nb/agy', '/p/prof'), 'agy acp --login --disable-telemetry --gemini-dir /p/prof/orkest/agy-home/.gemini', '路径含换行时退回裸命令名（#52 单行）')
  for (const bad of [undefined, '', '   ', '/p/x\nrm -rf ~', '/p/x\rY']) {
    assert.equal(loginCommandFor('agy', '/opt/agy', bad), undefined, `profileDir=${JSON.stringify(bad)}：读不到 / 不可用即不给命令（不猜私有目录、不退回 ~/.gemini）`)
  }
  assert.doesNotMatch(loginCommandFor('agy', '/opt/agy', '/p/prof') ?? '', /\bHOME=|\benv\b/u, '不再用 env HOME=… agy 交互登录')
})

// F047-QA-001（代码检视 Round 1）：原断言锁的 POPUP_LOGIN_EXECUTORS 源码无人引用、与 TERMINAL_LOGIN_EXECUTORS 恒等，已删；「走弹窗」改由下方
// 「data-login-start 不直接打开确认层」锁住（所有「登录」都打开弹窗）。
test('F047 FR-007：agy 进登录弹窗——与 codex / Claude Code 同在 TERMINAL_LOGIN_EXECUTORS；界面里不再有 agy 直进确认层与「走完首次引导」的说明', async () => {
  const model = await import('../src/client/views/runtime/runtime-model.ts') as Record<string, unknown>
  assert.deepEqual([...(model.TERMINAL_LOGIN_EXECUTORS as ReadonlySet<string>)].sort(), ['agy', 'claude-code', 'codex'], '与 codex / Claude Code 一致有「登录」')
  assert.equal(model.POPUP_LOGIN_EXECUTORS, undefined, '不再保留与 TERMINAL_LOGIN_EXECUTORS 恒等的第二个集合')
  const code = allFiles().filter(f => /\.tsx?$/u.test(f)).map(f => strip(read(f))).join('\n')
  assert.doesNotMatch(code, /data-login-agy-finish|agyFinish/u, '没有 agy 专用的「完成后退出 agy」说明')
  assert.ok(!code.includes('走完 agy 的首次引导'), '没有「走完首次引导」文案（只做 acp --login 即可）')
  for (const tag of openTagsWith(strip(read('views/runtime/login-terminal.tsx')), 'data-login-start')) {
    assert.doesNotMatch(tag, /setConfirming\(\s*true\s*\)/u, '「登录」按钮打开弹窗，不直接打开终端确认层')
  }
})

test('F047 FR-007：「登录」入口只在 agy 离线（未登录 / 需要完成首次引导）时给；codex / Claude Code 恒给，其它执行器不给', async () => {
  const model = await import('../src/client/views/runtime/runtime-model.ts') as Record<string, unknown>
  type Probe = { executorId: string; online: boolean; auth?: { mode: 'cli_login'; state: 'signed_in' | 'signed_out' | 'unknown' } }
  const offered = model.loginOfferedFor as ((e: Probe) => boolean) | undefined
  assert.equal(typeof offered, 'function', 'runtime-model.ts 尚未导出 loginOfferedFor（T022）')
  const f = offered as (e: Probe) => boolean
  assert.equal(f({ executorId: 'agy', online: false, auth: { mode: 'cli_login', state: 'signed_out' } }), true, 'agy 未登录（离线且带登录态）：给')
  assert.equal(f({ executorId: 'agy', online: false, auth: { mode: 'cli_login', state: 'signed_in' } }), true, 'agy 需要完成首次引导（离线、已登录）：给')
  // F047-CODE-013（代码检视 Round 1）：缺二进制 / 能力形状不符 / 私有目录核验不过时离线但不带登录态，登录解决不了，不给
  assert.equal(f({ executorId: 'agy', online: false }), false, 'agy 因缺二进制等离线（不带登录态）：不给')
  assert.equal(f({ executorId: 'agy', online: true, auth: { mode: 'cli_login', state: 'signed_in' } }), false, 'agy 在线：不给')
  for (const id of ['codex', 'claude-code']) for (const online of [true, false]) assert.equal(f({ executorId: id, online }), true, `${id} online=${String(online)}：恒给`)
  for (const id of ['opencode', 'zcode']) assert.equal(f({ executorId: id, online: false }), false, `${id}：不走「登录」入口`)
  assert.match(strip(read('views/runtime/login-terminal.tsx')), /loginOfferedFor\(/u, '登录态行经 loginOfferedFor 判定')
})

test('F047 FR-007：读不到 profileDir 时 agy 没有可用入口——「登录」不可点且写明原因（不依赖是否走弹窗）', () => {
  const code = strip(read('views/runtime/login-terminal.tsx'))
  const tags = openTagsWith(code, 'data-login-start')
  assert.ok(tags.length > 0)
  for (const tag of tags) assert.match(tag, /disabled=\{[^}]*command\s*===\s*''/u, '命令为空（读不到 profileDir）时「登录」不可点')
  const line = code.split('\n').find(l => l.includes('data-login-unavailable'))
  assert.ok(line !== undefined, '有原因说明（data-login-unavailable）')
  assert.match(line, /command\s*===\s*''/u, '原因按命令为空显示')
  const texts = [code, ...allFiles().filter(f => f.endsWith('.ts') && /login/iu.test(f)).map(f => strip(read(f)))].join('\n')
  assert.match(texts, /读不到[^'"`]*profile 目录/u, '原因写明读不到 profile 目录')
})

test('F047 FR-007：agy 不出「重新登录会先注销」确认步（RELOGIN_SIGNS_OUT_EXECUTORS 只有 codex / Claude Code，界面按它判定）', async () => {
  const model = await import('../src/client/views/runtime/runtime-model.ts') as Record<string, unknown>
  const set = model.RELOGIN_SIGNS_OUT_EXECUTORS as ReadonlySet<string> | undefined
  assert.ok(set instanceof Set, 'runtime-model.ts 尚未导出 RELOGIN_SIGNS_OUT_EXECUTORS（T022）')
  assert.deepEqual([...set].sort(), ['claude-code', 'codex'])
  const files = filesWith(/data-login-relogin-confirm\b/u)
  assert.ok(files.length > 0)
  for (const f of files) assert.match(strip(read(f)), /RELOGIN_SIGNS_OUT_EXECUTORS/u, `${f}：「先注销」确认步按 RELOGIN_SIGNS_OUT_EXECUTORS 判定`)
})
