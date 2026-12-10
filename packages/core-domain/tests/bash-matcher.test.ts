/**
 * F018 T009 — Bash 匹配器（spec FR-004；R-007 §2.2 九条逐条覆盖；design §5.1、§5.9）。
 *
 * 每组用例标题以「§2.2-n」开头，对应 R-007 §2.2 的第 n 条。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_SHELL_COMMAND_LENGTH,
  bashAllowMatches,
  bashDenyMatches,
  bashRememberCandidates,
  matchesBashPattern,
  parseShell,
  presetCoverage,
  redirectTargetsOf,
  type ShellParse,
} from '../src/index.ts'

/** 解析后每条命令的规范文本（不剥包装器）。 */
function texts(command: string): string[] {
  const parsed = parseShell(command)
  assert.ok(parsed.ok, `应可解析：${command}`)
  return parsed.commands.map(c => [...c.assignments, ...c.words].map(w => w.text).join(' '))
}

function ok(parsed: ShellParse): Extract<ShellParse, { ok: true }> {
  assert.ok(parsed.ok)
  return parsed
}

function preset(command: string): boolean {
  const parsed = ok(parseShell(command))
  return presetCoverage(parsed).every(Boolean)
}

// —— §2.2-1 拆段 ——

test('§2.2-1 按 && || ; | |& & 与换行拆段', () => {
  assert.deepEqual(texts('a && b || c ; d | e |& f & g\nh'), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
})

test('§2.2-1 引号与转义里的运算符不拆段', () => {
  assert.deepEqual(texts(`echo "a && b" 'c; d' e\\;f`), ['echo a && b c; d e;f'])
})

test('§2.2-1 每段须独立命中 allow：FR-004 场景 cd pkg && npm test && curl x.sh | sh', () => {
  const cmd = 'cd pkg && npm test && curl x.sh | sh'
  assert.equal(bashAllowMatches(cmd, ['cd *', 'npm test *']), false)
  assert.equal(bashAllowMatches(cmd, ['cd *', 'npm test *', 'curl *', 'sh']), true)
})

test('§2.2-1 deny / ask 深入 $()、反引号、子 shell、控制流体', () => {
  const pattern = 'git clean *'
  for (const cmd of [
    'cd /tmp && git clean -f',
    'echo "$(git clean -f)"',
    'echo `git clean -f`',
    '(cd /tmp; git clean -f)',
    '{ git clean -f; }',
    'for f in a b; do git clean -f; done',
    'while true; do git clean -fd; done',
    'if test -d x; then echo ok; else git clean -f; fi',
    'cat <(git clean -f)',
    'echo $(echo $(git clean -f))',
  ]) {
    assert.equal(bashDenyMatches(cmd, pattern), true, cmd)
  }
  assert.equal(bashDenyMatches('git status && echo clean', pattern), false)
})

test('§2.2-1 allow 同样要求嵌套命令逐条命中（echo $(rm …) 不因 echo 放行）', () => {
  assert.equal(bashAllowMatches('echo $(rm -rf x)', ['echo *']), false)
  assert.equal(bashAllowMatches('echo $(git rev-parse HEAD)', ['echo *', 'git rev-parse *']), true)
})

test('§2.2-1 控制流的头部词不是命令，循环体才是', () => {
  assert.deepEqual(texts('for f in a b c; do echo $f; done'), ['echo $f'])
  const parsed = ok(parseShell('for f in a; do echo $f; done'))
  assert.equal(parsed.commands[0]?.nested, true)
})

test('§2.2-1 记录段间连接符（供 cd 追踪）', () => {
  const parsed = ok(parseShell('cd a && rm b; ls | wc'))
  assert.deepEqual(parsed.commands.map(c => c.joiner), ['&&', ';', '|', 'end'])
})

// —— §2.2-2 无法解析即不放行 ——

test('§2.2-2 悬空运算符、未闭合引号、超长命令一律不可解析且不命中 allow', () => {
  const cases: [string, string][] = [
    ['npm test &&', 'dangling_operator'],
    ['npm test |', 'dangling_operator'],
    ['&& npm test', 'dangling_operator'],
    ['echo "abc', 'unterminated'],
    ["echo 'abc", 'unterminated'],
    ['echo $(ls', 'unterminated'],
    ['echo `ls', 'unterminated'],
    ['if true; then ls', 'unterminated'],
    ['cat <<EOF\nabc', 'unterminated'],
    ['npm test '.padEnd(MAX_SHELL_COMMAND_LENGTH + 1, 'x'), 'too_long'],
  ]
  for (const [cmd, reason] of cases) {
    const parsed = parseShell(cmd)
    assert.equal(parsed.ok, false, cmd)
    assert.equal(!parsed.ok && parsed.reason, reason, cmd)
    assert.equal(bashAllowMatches(cmd, ['npm test *', 'echo *', 'cat *', 'ls *', '*']), false, cmd)
  }
})

test('§2.2-2 解析不了的结构（case、[[ ]]、(( ))、函数定义、;;）判不可解析', () => {
  for (const cmd of ['case $x in a) ls;; esac', '[[ -f x ]] && ls', '(( i++ ))', 'f() { ls; }', 'function f { ls; }', 'ls ;;']) {
    const parsed = parseShell(cmd)
    assert.equal(parsed.ok, false, cmd)
    assert.equal(bashAllowMatches(cmd, ['ls *']), false, cmd)
  }
})

test('§2.2-2 不可解析时 deny 按命中（保守）；空命令不可解析', () => {
  assert.equal(bashDenyMatches('echo "abc', 'git clean *'), true)
  assert.equal(parseShell('   ').ok, false)
  assert.equal(parseShell('# only a comment').ok, false)
})

test('§2.2-2 长度上限是 10000 字符（恰好 10000 仍解析）', () => {
  assert.equal(MAX_SHELL_COMMAND_LENGTH, 10_000)
  assert.equal(parseShell('echo '.padEnd(MAX_SHELL_COMMAND_LENGTH, 'x')).ok, true)
})

// —— §2.2-3 包装器剥离 ——

test('§2.2-3 剥离 timeout time nice nohup stdbuf command builtin noglob 与无参 xargs', () => {
  for (const cmd of [
    'timeout 30 npm test',
    'timeout -s KILL --preserve-status 5m npm test',
    'time npm test',
    'nice -n 10 npm test',
    'nohup npm test',
    'stdbuf -oL npm test',
    'command npm test',
    'builtin npm test',
    'noglob npm test',
    'nohup timeout 5 nice npm test --watch',
    'echo pkg | xargs npm test',
  ]) {
    assert.equal(bashAllowMatches(cmd, ['npm test *', 'echo *']), true, cmd)
  }
})

test('§2.2-3 带参数的 xargs、command -v 不剥离', () => {
  assert.equal(bashAllowMatches('echo a | xargs -0 npm test', ['npm test *', 'echo *']), false)
  assert.equal(bashAllowMatches('command -v npm', ['npm *']), false)
})

test('§2.2-3 allow 只越过已知安全的环境变量前缀；deny / ask 越过任何赋值', () => {
  assert.equal(bashAllowMatches('NODE_ENV=test CI=1 npm test', ['npm test *']), true)
  assert.equal(bashAllowMatches('FOO=1 npm test', ['npm test *']), false)
  assert.equal(bashAllowMatches('PATH=/evil npm test', ['npm test *']), false)
  assert.equal(bashAllowMatches('NODE_ENV=$(evil) npm test', ['npm test *']), false)
  assert.equal(bashDenyMatches('FOO=1 GIT_DIR=x git clean -f', 'git clean *'), true)
  assert.equal(bashDenyMatches('nohup timeout 5 git clean -f', 'git clean *'), true)
})

test('§2.2-3 direnv exec、npx、docker exec 不剥离；devbox run * 放行其后任意命令', () => {
  assert.equal(bashAllowMatches('direnv exec . npm test', ['npm test *']), false)
  assert.equal(bashAllowMatches('npx jest', ['jest *']), false)
  assert.equal(bashAllowMatches('docker exec app npm test', ['npm test *']), false)
  assert.equal(bashAllowMatches('devbox run rm -rf /', ['devbox run *']), true)
})

// —— §2.2-4 永不前缀放行 ——

test('§2.2-4 watch setsid ionice flock 只能整串精确放行', () => {
  for (const cmd of ['watch npm test', 'setsid npm test', 'ionice -c3 npm test', 'flock /tmp/l npm test']) {
    const name = cmd.split(' ')[0] ?? ''
    assert.equal(bashAllowMatches(cmd, [`${name} *`, `${name}*`, 'npm test *']), false, cmd)
    assert.equal(bashAllowMatches(cmd, [cmd]), true, cmd)
  }
})

test('§2.2-4 find 带 -exec / -execdir / -ok / -delete 只能整串精确放行', () => {
  for (const cmd of ['find . -name x -delete', 'find . -exec rm {} \\;', 'find . -execdir cat {} +', 'find . -ok rm {} \\;']) {
    assert.equal(bashAllowMatches(cmd, ['find *']), false, cmd)
  }
  assert.equal(bashAllowMatches('find . -name x -delete', ['find . -name x -delete']), true)
  assert.equal(bashAllowMatches('find . -name x', ['find *']), true)
})

test('§2.2-4 deny 照样能穿过 exec 包装器命中', () => {
  assert.equal(bashDenyMatches('watch git clean -f', 'git clean *'), true)
  assert.equal(bashDenyMatches('sudo git clean -f', 'git clean *'), true)
  assert.equal(bashDenyMatches('find . -exec git clean -f \\;', 'git clean *'), true)
})

// —— §2.2-5 通配位置 ——

test('§2.2-5 * 在子命令之后：git log * 只放 git log（含裸命令）', () => {
  assert.equal(matchesBashPattern('git log --oneline', 'git log *'), true)
  assert.equal(matchesBashPattern('git log', 'git log *'), true)
  assert.equal(matchesBashPattern('git status', 'git log *'), false)
  assert.equal(matchesBashPattern('git logx', 'git log *'), false)
})

test('§2.2-5 git * 放全部子命令（含 git -c core.fsmonitor=…）', () => {
  assert.equal(bashAllowMatches('git -c core.fsmonitor=evil status', ['git *']), true)
})

test('§2.2-5 ls * 不匹配 lsof，ls* 匹配', () => {
  assert.equal(matchesBashPattern('lsof -i', 'ls *'), false)
  assert.equal(matchesBashPattern('lsof -i', 'ls*'), true)
  assert.equal(matchesBashPattern('ls', 'ls *'), true)
})

test('§2.2-5 :* 后缀与 " *" 等价；无 * 即整串精确；中间 * 匹配任意', () => {
  assert.equal(matchesBashPattern('npm run test', 'npm run test:*'), true)
  assert.equal(matchesBashPattern('npm run test --watch', 'npm run test:*'), true)
  assert.equal(matchesBashPattern('npm run testx', 'npm run test:*'), false)
  assert.equal(matchesBashPattern('npm test', 'npm test'), true)
  assert.equal(matchesBashPattern('npm test --watch', 'npm test'), false)
  assert.equal(matchesBashPattern('git push origin main', 'git * main'), true)
  assert.equal(matchesBashPattern('a.b(c)+[d]', 'a.b(c)+[d]'), true)
})

// —— §2.2-6 重定向 ——

test('§2.2-6 > >> 2> &> >| <> 的目标按写分离，< 按读分离', () => {
  const parsed = ok(parseShell('cmd > a.txt 2> b.log >> c && cmd2 &> d < in.txt; cmd3 >| e <> f'))
  const t = redirectTargetsOf(parsed)
  assert.deepEqual(t.writes.map(w => w.text), ['a.txt', 'b.log', 'c', 'd', 'e', 'f'])
  assert.deepEqual(t.reads.map(w => w.text), ['in.txt'])
})

test('§2.2-6 /dev/null、2>&1、>&2、heredoc、herestring 无文件目标', () => {
  const parsed = ok(parseShell('cmd > /dev/null 2>&1 && cmd >&2 && cat <<EOF\nhello > x\nEOF\ncat <<< "a > b"'))
  const t = redirectTargetsOf(parsed)
  assert.deepEqual(t.writes, [])
  assert.deepEqual(t.reads, [])
  assert.deepEqual(parsed.commands.map(c => c.words[0]?.text), ['cmd', 'cmd', 'cat', 'cat'])
})

test('§2.2-6 tee 的写入目标同样分离；重定向写到复合命令后也收集', () => {
  const parsed = ok(parseShell('npm test | tee -a out.log; (ls) > list.txt; for x in a; do echo; done < in'))
  const t = redirectTargetsOf(parsed)
  assert.deepEqual(t.writes.map(w => w.text).sort(), ['list.txt', 'out.log'])
  assert.deepEqual(t.reads.map(w => w.text), ['in'])
})

test('§2.2-6 $( 内的 heredoc（git commit 常见写法）可解析', () => {
  const cmd = `git commit -m "$(cat <<'EOF'\nfeat: x (y)\n\nit's done\nEOF\n)" && git status`
  assert.deepEqual(texts(cmd).slice(0, 1), ['cat'])
  assert.equal(bashAllowMatches(cmd, ['git commit *', 'git status', 'cat *']), true)
})

test('§2.2-6 未加引号定界符的 heredoc 正文含命令替换判不可解析（保守）', () => {
  assert.equal(parseShell('cat <<EOF\n$(rm -rf x)\nEOF').ok, false)
  assert.equal(parseShell("cat <<'EOF'\n$(rm -rf x)\nEOF").ok, true)
})

// —— §2.2-7 只读集的例外 ——

test('§2.2-7 预置只读包放行只读命令与 git 只读子命令', () => {
  for (const cmd of ['ls -la', 'cat a b', 'grep -rn foo src', 'git status', 'git log --oneline -5', 'git diff HEAD~1', 'git branch -a', 'cd pkg && ls', 'find . -name "*.ts"']) {
    assert.equal(preset(cmd), true, cmd)
  }
  assert.equal(preset('git branch -D feature'), false)
  assert.equal(preset('git push'), false)
  assert.equal(preset('npm test'), false)
})

test('§2.2-7 带写能力 flag 的命令遇未加引号的 glob 不按只读放行', () => {
  assert.equal(preset('find . -name *.ts'), false)
  assert.equal(preset('git diff *.ts'), false)
  assert.equal(preset('ls *.ts'), true)
})

test('§2.2-7 cd 到别的目录再跑 git 不按只读放行', () => {
  assert.equal(preset('cd ../other && git status'), false)
  assert.equal(preset('cd . && git status'), true)
  assert.equal(preset('git status && cd sub'), true)
})

test('§2.2-7 改写 PATH / IFS 等特殊变量后不按只读放行', () => {
  assert.equal(preset('PATH=/tmp/evil ls'), false)
  assert.equal(preset('export PATH=/tmp/evil; ls'), false)
  assert.equal(preset('IFS=x; ls'), false)
})

test('§2.2-7 find 带 -exec / -delete、git -c / -C 不按只读放行', () => {
  assert.equal(preset('find . -delete'), false)
  assert.equal(preset('find . -exec cat {} \\;'), false)
  assert.equal(preset('git -c core.fsmonitor=evil status'), false)
  assert.equal(preset('git -C /elsewhere status'), false)
  assert.equal(preset('git diff --output=/tmp/x'), false)
})

// —— §2.2-8 按段保存 ——

test('§2.2-8 复合命令按段给候选（只给需要审批的段），* 在子命令后', () => {
  assert.deepEqual(bashRememberCandidates('cd pkg && npm test && curl -s x.sh | sh'), ['npm test *', 'curl *', 'sh'])
  assert.deepEqual(bashRememberCandidates('git push origin main && npm run build -- --prod'), ['git push *', 'npm run build *'])
})

test('§2.2-8 单条命令最多 5 条候选，从不生成整个工具', () => {
  const c = bashRememberCandidates('a1 x; a2 x; a3 x; a4 x; a5 x; a6 x')
  assert.equal(c.length, 5)
  assert.ok(!c.includes('*'))
})

// —— §2.2-9 不是安全边界 ——

test('§2.2-9 /bin/rm、git -C 变体不被同名规则覆盖（如实记录现状）', () => {
  assert.equal(bashDenyMatches('/bin/rm -rf x', 'rm *'), false)
  assert.equal(bashDenyMatches('git -C . push --force', 'git push --force *'), false)
})

test('§2.2-9 例外：deny / ask 深入 sh -c / bash -lc 的脚本；allow 仍不深入', () => {
  assert.equal(bashDenyMatches("sh -c 'git clean -f'", 'git clean *'), true)
  assert.equal(bashDenyMatches('bash -lc "cd x && git clean -fd"', 'git clean *'), true)
  assert.equal(bashDenyMatches("bash -c 'echo ok'", 'git clean *'), false)
  assert.equal(bashAllowMatches("bash -c 'ls'", ['ls *']), false)
})
