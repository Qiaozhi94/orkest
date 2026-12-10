/**
 * F016 T032 真实环境暴露：Codex 日志里的命令原文（`commandActions[].command`）是它解析后**重新加引号**的串——
 * 清单写 `grep -c "3 failed logins" notes/lock.md`，日志是 `grep -c '3 failed logins' notes/lock.md`，原文比对判「没跑」。
 * 核对在原文相等之外，再认「按 POSIX 引号规则切出的参数完全相同」；会改变语义的写法（双引号里的 `$` / 反引号 / `\` / `!`、
 * 引号外的反斜杠）不参与等价判定，引号外的元字符与加了引号的同一字符不等价（`a*b` ≠ `'a*b'`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { sameShellCommand, shellWords } from '../src/shell-words.ts'

test('引号写法不同、参数相同 → 等价', () => {
  assert.equal(sameShellCommand('grep -c "3 failed logins" notes/lock.md', "grep -c '3 failed logins' notes/lock.md"), true)
  assert.equal(sameShellCommand('echo "hello"', 'echo hello'), true)
  assert.equal(sameShellCommand("npm  test -- --grep 'a b'", 'npm test -- --grep "a b"'), true)
})

test('语义可能不同 → 不等价', () => {
  assert.equal(sameShellCommand('echo "$HOME"', "echo '$HOME'"), false, '双引号里的 $ 会展开')
  assert.equal(sameShellCommand('ls a*b', "ls 'a*b'"), false, '引号外的 glob')
  assert.equal(sameShellCommand('echo a\\ b', "echo 'a b'"), false, '引号外反斜杠不参与等价')
  assert.equal(sameShellCommand('npm test', 'npm run test'), false)
  assert.equal(sameShellCommand('echo "a', "echo 'a'"), false, '引号不配对')
})

test('shellWords：切词与不可判定', () => {
  assert.deepEqual(shellWords(`grep -c "3 failed logins" notes/lock.md`), ['grep', '-c', '3 failed logins', 'notes/lock.md'])
  assert.deepEqual(shellWords(`a'b'"c"d`), ['abcd'])
  assert.equal(shellWords('echo "`date`"'), undefined)
  assert.equal(shellWords("echo 'open"), undefined)
})

test('F016-CODE-015：引号外的换行是命令分隔符，不当空白——切词不可判定、与单行写法不等价', () => {
  assert.equal(sameShellCommand('make check\nFOO=1', 'make check FOO=1'), false)
  assert.equal(sameShellCommand('make check\r\nFOO=1', 'make check FOO=1'), false)
  assert.equal(shellWords('a\nb'), undefined)
  assert.deepEqual(shellWords("echo 'a\nb'"), ['echo', 'a\nb'], '引号里的换行是字面值')
})
