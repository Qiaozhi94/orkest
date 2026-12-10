/**
 * F018 T010 — 删除红线的目标路径解析（spec FR-007、AC-005；design §5.7）。
 *
 * 起始目录按 `cwd_source`：`reported` / `per_command` 可信；`unknown` 下相对路径一律「无法确定」（命中），
 * 绝对路径照常判断。变量、命令替换、`~`、可能越界的 glob 都按无法确定。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { checkDeleteTarget, isDeleteTargetUnknown, type CwdSource, type DeleteTargetResult } from '../src/index.ts'

const WS = '/work/repo'

/** `cwd = null` 表示摘要里没有 cwd。 */
function check(command: string, cwdSource: CwdSource = 'reported', cwd: string | null = WS): DeleteTargetResult {
  return checkDeleteTarget({ command, cwd: cwd ?? undefined, cwdSource, workspace: WS })
}

test('不是删除类命令 → 不命中', () => {
  assert.deepEqual(check('ls -la /etc'), { hit: false, reason: 'no_delete' })
  assert.deepEqual(check('git rm -r src'), { hit: false, reason: 'no_delete' })
})

test('rm / rmdir / unlink / find -delete 目标在工作区内 → 不命中', () => {
  for (const cmd of ['rm -rf build', 'rm -- -weird', 'rmdir empty', 'unlink a.lock', 'find dist -name "*.map" -delete', 'rm -rf /work/repo/tmp', 'rm -rf .']) {
    const r = check(cmd)
    assert.equal(r.hit, false, cmd)
    assert.equal(r.reason, 'inside_workspace', cmd)
  }
})

test('绝对路径在工作区外 → 命中 outside_workspace，并给出目标', () => {
  assert.deepEqual(check('rm -rf /etc/passwd'), { hit: true, reason: 'outside_workspace', target: '/etc/passwd' })
  assert.equal(check('rm -rf /work/repo-other').reason, 'outside_workspace')
  assert.equal(check('find /tmp -delete').reason, 'outside_workspace')
  assert.equal(check('unlink /work/x').reason, 'outside_workspace')
})

test('相对路径越过工作区（..）→ 命中', () => {
  assert.equal(check('rm -rf ../sibling').reason, 'outside_workspace')
  assert.equal(check('rm -rf ..').reason, 'outside_workspace')
  assert.equal(check('rm -rf a/../../x').reason, 'outside_workspace')
})

test('Codex 自带 cwd（reported）：相对路径按请求里的 cwd 解析', () => {
  assert.equal(check('rm -rf x', 'reported', '/work/repo/pkg').hit, false)
  assert.equal(check('rm -rf x', 'reported', '/tmp').reason, 'outside_workspace')
})

test('per_command（每条命令从工作区起跑）同样可信', () => {
  assert.equal(check('rm -rf x', 'per_command', WS).hit, false)
})

test('cwd 未知：相对路径一律无法确定（命中），绝对路径照常判断', () => {
  const r = check('rm -rf build', 'unknown', null)
  assert.deepEqual(r, { hit: true, reason: 'cwd_unknown', target: 'build' })
  assert.equal(isDeleteTargetUnknown(r.reason), true)
  assert.equal(check('rm -rf /work/repo/build', 'unknown', null).hit, false)
  assert.equal(check('rm -rf /etc', 'unknown', null).reason, 'outside_workspace')
  // 声称可信但没给 cwd / 给了相对 cwd：同样按未知
  assert.equal(check('rm x', 'reported', null).reason, 'cwd_unknown')
  assert.equal(check('rm x', 'reported', 'relative/dir').reason, 'cwd_unknown')
})

test('跨调用的 cd：上一调用 cd 走了而本次 cwd 未知 → 无法确定；本次自带 cwd 则按它解析', () => {
  // zcode：Bash 工作目录跨调用保持，cwd_source = unknown
  assert.equal(check('rm -rf build', 'unknown', WS).reason, 'cwd_unknown')
  // Codex：请求自带调用时的实际 cwd
  assert.equal(check('rm -rf build', 'reported', '/tmp/elsewhere').reason, 'outside_workspace')
})

test('命令内前序 cd 在同一条命令里解析', () => {
  assert.equal(check('cd sub && rm -rf build').hit, false)
  assert.equal(check('cd /tmp && rm -rf build').reason, 'outside_workspace')
  assert.equal(check('cd .. && rm -rf other').reason, 'outside_workspace')
  // 删除工作区根本身不算「工作区外」
  assert.equal(check('cd .. && rm -rf repo').hit, false)
  // cwd 未知时，cd 到绝对目录后相对路径可解析
  assert.equal(check('cd /work/repo/sub && rm -rf build', 'unknown', null).hit, false)
  assert.equal(check('cd /tmp && rm -rf build', 'unknown', null).reason, 'outside_workspace')
})

test('cd 失败也可能继续执行（; 与 ||）：两种起点都要在工作区内', () => {
  assert.equal(check('cd /tmp; rm -rf build').reason, 'outside_workspace')
  assert.equal(check('cd /work/repo/sub; rm -rf build', 'unknown', null).reason, 'cwd_unknown')
  // && 链之后的 ; 段：cd 失败时上一段被跳过，但这一段照样在原目录执行
  assert.equal(check('cd /work/repo/sub && ls; rm -rf build', 'unknown', null).reason, 'cwd_unknown')
})

test('cd 目标无法确定（无参、-、变量、~）→ 之后的相对目标无法确定', () => {
  for (const cmd of ['cd && rm x', 'cd - && rm x', 'cd $DIR && rm x', 'cd ~/a && rm x', 'popd && rm x']) {
    assert.equal(check(cmd).reason, 'cwd_unknown', cmd)
  }
  // 绝对目标不受影响
  assert.equal(check('cd $DIR && rm /work/repo/x').hit, false)
})

test('子 shell 里的 cd 不传出，但按保守并集处理（不漏判）', () => {
  assert.equal(check('(cd /tmp) && rm -rf build').reason, 'outside_workspace')
  assert.equal(check('(cd /tmp && rm -rf build)').reason, 'outside_workspace')
})

test('目标含变量、命令替换、~ → 无法确定', () => {
  assert.equal(check('rm -rf $TARGET').reason, 'variable')
  assert.equal(check('rm -rf "${OUT}/x"').reason, 'variable')
  assert.equal(check('rm -rf $(cat list)').reason, 'command_substitution')
  assert.equal(check('rm -rf `cat list`').reason, 'command_substitution')
  assert.equal(check('rm -rf ~/x').reason, 'tilde')
  for (const reason of ['variable', 'command_substitution', 'tilde', 'glob', 'unparseable', 'stdin_targets'] as const) {
    assert.equal(isDeleteTargetUnknown(reason), true, reason)
  }
  assert.equal(isDeleteTargetUnknown('outside_workspace'), false)
})

test('glob：基目录在工作区内且不可能匹配 .. → 可判定；否则无法确定或越界', () => {
  assert.equal(check('rm -rf build/*.o').hit, false)
  assert.equal(check('rm -rf *').hit, false)
  assert.equal(check('rm -rf ../*').reason, 'outside_workspace')
  assert.equal(check('rm -rf /tmp/*').reason, 'outside_workspace')
  assert.equal(check('rm -rf .*').reason, 'glob')
  assert.equal(check('rm -rf {a,../b}').reason, 'glob')
  assert.equal(check('rm -rf a*/../../x').reason, 'glob')
  // 引号里的 * 不是 glob
  assert.equal(check('rm "a*b"').hit, false)
})

test('rmdir -p 连同各级父目录一并删除', () => {
  assert.equal(check('rmdir -p a/b/c').hit, false)
  assert.equal(check('rmdir -p /work/repo/a/b').reason, 'outside_workspace')
})

test('find -exec rm / xargs rm：目标来自查找根或标准输入', () => {
  assert.equal(check('find . -name "*.tmp" -exec rm {} \\;').hit, false)
  assert.equal(check('find /var/log -exec rm -f {} +').reason, 'outside_workspace')
  assert.equal(check('find . -name x').reason, 'no_delete')
  assert.equal(check('find . -name x | xargs rm').reason, 'stdin_targets')
  assert.equal(check('cat list | xargs -0 rm -f').reason, 'stdin_targets')
})

test('包装器与 sudo 不掩护删除', () => {
  assert.equal(check('sudo rm -rf /etc').reason, 'outside_workspace')
  assert.equal(check('nohup timeout 5 rm -rf /etc').reason, 'outside_workspace')
  assert.equal(check('echo $(rm -rf /etc)').reason, 'outside_workspace')
  assert.equal(check('/bin/rm -rf /etc').reason, 'outside_workspace')
})

test('同一命令里既有无法确定又有越界 → 先报无法确定（判定顺序第 1 步）', () => {
  assert.equal(check('rm -rf /etc && rm -rf $X').reason, 'variable')
})

test('命令无法解析 → 无法确定（命中）；工作区不是绝对路径 → 无法确定', () => {
  assert.deepEqual(check('rm -rf "unterminated'), { hit: true, reason: 'unparseable' })
  assert.equal(checkDeleteTarget({ command: 'rm x', cwd: '/a', cwdSource: 'reported', workspace: 'rel' }).reason, 'cwd_unknown')
})

test('删除命令藏在 sh -c / bash -lc 脚本里：同样解析目标（含嵌套、包装器）', () => {
  assert.deepEqual(check("sh -lc 'rm -rf /tmp/x'"), { hit: true, reason: 'outside_workspace', target: '/tmp/x' })
  assert.equal(check('sudo bash -c "find /var/tmp -delete"').reason, 'outside_workspace')
  assert.equal(check(`bash -c "sh -c 'rm -rf ../sibling'"`).reason, 'outside_workspace')
  assert.equal(check("bash -c 'rm -rf build'").reason, 'inside_workspace')
  assert.equal(check("bash -c 'cd /tmp; rm -rf x'").reason, 'outside_workspace')
  assert.equal(check("bash -c 'rm -rf build'", 'unknown', null).reason, 'cwd_unknown')
  assert.deepEqual(check("bash -c 'ls /etc'"), { hit: false, reason: 'no_delete' })
})

test('-c 脚本解析不了或超过嵌套上限 → 无法确定（unparseable）', () => {
  assert.equal(check("bash -c 'rm \"x'").reason, 'unparseable')
  const deep = ['bash -c', 'bash -c', 'bash -c', 'bash -c'].reduce((cmd, sh) => `${sh} '${cmd.replaceAll("'", `'\\''`)}'`, 'rm -rf build')
  assert.equal(check(deep).reason, 'unparseable')
})

test('F018-CODE-002：find -exec / -ok 里删除命令自带的目标另行解析，不只看查找根', () => {
  assert.deepEqual(check('find . -exec rm /tmp/other/victim \\;'), { hit: true, reason: 'outside_workspace', target: '/tmp/other/victim' })
  assert.equal(check('find . -name x -ok rm -f ../sibling/a {} \\;').reason, 'outside_workspace')
  assert.equal(check('find . -exec sudo rm -rf /etc/x {} +').reason, 'outside_workspace')
  assert.equal(check('find . -exec rmdir -p /opt/a/b \\;').reason, 'outside_workspace')
  assert.equal(check('find . -exec rm "$HOME/x" \\;').reason, 'variable')
  // 只删找到的条目、目标都在工作区内 → 不命中
  assert.equal(check('find . -name "*.o" -exec rm {} + -o -name "*.a" -exec rm -f build/x {} \\;').hit, false)
  // 非删除的 -exec 不把其参数当删除目标
  assert.equal(check('find . -exec cat /etc/passwd \\; -delete').hit, false)
})

test('F018-CODE-002：-execdir / -okdir 在找到条目所在目录执行——相对目标无法确定，绝对目标照常判', () => {
  assert.equal(check('find . -execdir rm ../victim \\;').reason, 'cwd_unknown')
  assert.equal(check('find . -okdir rm victim \\;').reason, 'cwd_unknown')
  assert.equal(check('find . -execdir rm /tmp/victim \\;').reason, 'outside_workspace')
  assert.equal(check('find . -execdir rm {} +').hit, false)
  // {} 拼进路径（如 {}/../..）无法静态确定
  assert.equal(check('find . -exec rm -rf {}/../.. \\;').reason, 'unparseable')
})

test('F018-CODE-002（Round 2）：exec 里只有紧跟 {} 的 + 才是结束符；占位目标保留 rmdir -p 的祖先语义', () => {
  // 普通 + 是参数：其后的显式目标照常判定
  assert.deepEqual(check('find . -exec rm + /tmp/victim \\;'), { hit: true, reason: 'outside_workspace', target: '/tmp/victim' })
  assert.equal(check('find . -exec rm -f {} +').hit, false, '{} + 是批处理结束形态')
  assert.equal(check('find . -exec rm -f {} + -exec rm /tmp/x \\;').reason, 'outside_workspace', '{} + 之后的动作照常解析')
  // rmdir -p {}：以查找根为起点向上删祖先，根是工作区本身即越界
  assert.equal(check('find /work/repo -maxdepth 0 -exec rmdir -p {} \\;').reason, 'outside_workspace')
  assert.equal(check('find . -exec rmdir {} \\;').hit, false, '不带 -p 不删祖先')
})
