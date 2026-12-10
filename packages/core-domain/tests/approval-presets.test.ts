/**
 * F018 T010 — 预置只读包常量与两条默认红线（spec FR-004 / FR-007；design §3、§5.9）。
 *
 * 只读包的例外清单（R-007 §2.2 第 7 条）在 `bash-matcher.test.ts` 的「§2.2-7」组覆盖；这里固定常量与强推判定。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_RED_LINES,
  RED_LINE_DELETE_OUTSIDE_WORKSPACE,
  RED_LINE_FORCE_PUSH,
  READ_ONLY_COMMANDS,
  READ_ONLY_GIT_SUBCOMMANDS,
  SAFE_ENV_VARS,
  SPECIAL_VARIABLES,
  isForcePush,
  parseShell,
} from '../src/index.ts'

function forcePush(command: string): boolean {
  const parsed = parseShell(command)
  assert.ok(parsed.ok, command)
  return parsed.commands.some(isForcePush)
}

test('预置只读包照搬 Claude Code 内置只读集（design §5.9）', () => {
  assert.deepEqual([...READ_ONLY_COMMANDS], ['ls', 'cat', 'echo', 'pwd', 'head', 'tail', 'grep', 'find', 'wc', 'which', 'diff', 'stat', 'du', 'cd'])
  assert.deepEqual([...READ_ONLY_GIT_SUBCOMMANDS], ['status', 'log', 'diff', 'show', 'branch'])
})

test('安全环境变量与特殊变量不相交', () => {
  for (const name of SPECIAL_VARIABLES) assert.equal(SAFE_ENV_VARS.includes(name), false, name)
  assert.ok(SPECIAL_VARIABLES.includes('PATH'))
  assert.ok(SPECIAL_VARIABLES.includes('IFS'))
})

test('默认两条红线：强推远端、删除工作区外文件，均为内置', () => {
  assert.deepEqual(DEFAULT_RED_LINES.map(r => r.id), [RED_LINE_FORCE_PUSH, RED_LINE_DELETE_OUTSIDE_WORKSPACE])
  assert.equal(RED_LINE_FORCE_PUSH, 'force_push')
  assert.equal(RED_LINE_DELETE_OUTSIDE_WORKSPACE, 'delete_outside_workspace')
  for (const r of DEFAULT_RED_LINES) {
    assert.equal(r.builtin, true)
    assert.ok(r.label.length > 0 && r.pattern.length > 0)
  }
  assert.ok(Object.isFrozen(DEFAULT_RED_LINES))
})

test('强推远端：--force / -f / --force-with-lease / + refspec 均命中', () => {
  for (const cmd of [
    'git push --force origin main',
    'git push -f',
    'git push origin main --force',
    'git push --force-with-lease origin main',
    'git push --force-with-lease=main:abc origin main',
    'git push origin +main',
    'git push origin +HEAD:refs/heads/main',
    'git push -uf origin main',
  ]) {
    assert.equal(forcePush(cmd), true, cmd)
  }
})

test('强推远端：经拆段、包装器、赋值、git 全局选项、嵌套后仍命中', () => {
  for (const cmd of [
    'npm test && git push --force',
    'timeout 30 git push -f',
    'GIT_TRACE=1 git push -f',
    'git -C /work/repo push --force',
    'git -c push.default=current push -f',
    'echo $(git push -f)',
    'sudo git push -f',
  ]) {
    assert.equal(forcePush(cmd), true, cmd)
  }
})

test('强推远端：普通 push、其它子命令不命中', () => {
  for (const cmd of ['git push origin main', 'git push -u origin feat', 'git fetch --force', 'git push origin main:main', 'git status -f', 'echo git push --force']) {
    assert.equal(forcePush(cmd), false, cmd)
  }
})
