/**
 * F018 冒烟修复 — 红线深入 `sh -c` / `bash -c` / `zsh -c` 的脚本（design §5.1、§5.7、§5.9；R-007 §2.2 第 1 条）。
 *
 * `expandShellScripts` 只给红线（deny / ask 语义）用：把 `-c` 后的那个词当脚本递归解析、展平进命令列表，
 * 深度有上限；allow 侧（预置只读包、标准档规则）仍只看外层命令。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { MAX_SCRIPT_DEPTH, expandShellScripts, parseShell, shellScriptOf, type ShellParse } from '../src/index.ts'

function ok(parsed: ShellParse): Extract<ShellParse, { ok: true }> {
  assert.ok(parsed.ok)
  return parsed
}

function deep(command: string): ShellParse {
  return expandShellScripts(ok(parseShell(command)))
}

function texts(parsed: ShellParse): string[] {
  return ok(parsed).commands.map(c => c.words.map(w => w.text).join(' '))
}

function script(command: string): string | undefined {
  const cmd = ok(parseShell(command)).commands[0]
  assert.ok(cmd !== undefined)
  return shellScriptOf(cmd)?.text
}

test('识别 <sh|bash|zsh|dash> [选项] -c <词>，含组合短选项与绝对路径、包装器', () => {
  assert.equal(script('bash -c "git push -f"'), 'git push -f')
  assert.equal(script("sh -lc 'rm -rf x'"), 'rm -rf x')
  assert.equal(script("zsh -ec 'ls'"), 'ls')
  assert.equal(script("dash -l -c 'ls'"), 'ls')
  assert.equal(script("/bin/bash -o pipefail -c 'ls' name arg"), 'ls')
  assert.equal(script("bash --login -c 'ls'"), 'ls')
  assert.equal(script("sudo -u root bash -c 'ls'"), 'ls')
  assert.equal(script("timeout 5 sh -c 'ls'"), 'ls')
})

test('不是 -c 调用的不展开', () => {
  assert.equal(script('bash script.sh'), undefined)
  assert.equal(script('bash -c'), undefined)
  assert.equal(script("python -c 'print(1)'"), undefined)
  assert.equal(script("echo bash -c 'rm -rf /'"), undefined)
  assert.equal(script("bash -- -c 'ls'"), undefined)
})

test('脚本命令展平在外层命令之后、标为嵌套，最后一条继承外层的连接符', () => {
  const parsed = ok(deep("cd a && bash -c 'cd /tmp && rm x' && ls"))
  assert.deepEqual(texts(parsed), ['cd a', "bash -c cd /tmp && rm x", 'cd /tmp', 'rm x', 'ls'])
  assert.deepEqual(parsed.commands.map(c => c.nested), [false, false, true, true, false])
  assert.deepEqual(parsed.commands.map(c => c.joiner), ['&&', '&&', '&&', '&&', 'end'])
})

test(`嵌套逐层展开，最多 ${MAX_SCRIPT_DEPTH} 层；超过即不可解析`, () => {
  const wrap = (cmd: string) => `bash -c '${cmd.replaceAll("'", `'\\''`)}'`
  let cmd = 'git push -f'
  for (let n = 1; n <= MAX_SCRIPT_DEPTH; n++) {
    cmd = wrap(cmd)
    assert.ok(texts(deep(cmd)).includes('git push -f'), `第 ${n} 层`)
  }
  assert.deepEqual(deep(wrap(cmd)), { ok: false, reason: 'unsupported' })
})

test('脚本本身解析不了 → 整条不可解析；没有 -c 时原样返回', () => {
  assert.deepEqual(deep("bash -c 'echo \"x'"), { ok: false, reason: 'unterminated' })
  // `$'…'` 的值运行时才定，不冒充成一个词
  assert.deepEqual(deep("bash -c $'git push -f'"), { ok: false, reason: 'unsupported' })
  // 脚本只有重定向：外层命令的连接符保持不变
  assert.deepEqual(ok(deep("bash -c '> out' ; ls")).commands.map(c => c.joiner), [';', 'end'])
  const plain = ok(parseShell('ls && echo hi'))
  assert.equal(expandShellScripts(plain), plain)
})
