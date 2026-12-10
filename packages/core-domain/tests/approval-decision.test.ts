/**
 * F018 T011 — 应答层判定（spec FR-001 / FR-002 / FR-005 / FR-007、AC-001 / AC-005；design §5.1 六步）。
 *
 * ① 摘要缺失 / 无法判定红线 → ask；② 红线 → ask；③ 严格档 → ask；④ 派工授权 → allow；⑤ 自动档 → allow；
 * ⑥ 标准档：预置只读包或本项目规则逐段命中 → allow，否则 ask。从不产出 deny。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  parseRedLinePattern,
  DEFAULT_RED_LINES,
  PRESET_READ_ONLY_REF,
  approvalRuleIdOf,
  decideApproval,
  dispatchGrantRuleOf,
  isStaleApprovalProcess,
  type ApprovalRuleView,
  type ApprovalSubject,
  type ApprovalTier,
  type DecideApprovalInput,
} from '../src/index.ts'

const WS = '/work/repo'
const DSP = 'dsp_1'

function bash(command: string, extra: Partial<ApprovalSubject> = {}): ApprovalSubject {
  return { tool: 'Bash', call_id: 'c1', command, cwd: WS, cwd_source: 'per_command', ...extra }
}

function rule(tool: string, pattern: string, extra: Partial<ApprovalRuleView> = {}): ApprovalRuleView {
  const key = { scope_root: WS, tool, pattern, lifetime: 'permanent' as const, ...extra }
  return { rule_id: approvalRuleIdOf(key), ...key }
}

function decide(subject: ApprovalSubject | undefined, tier: ApprovalTier, extra: Partial<DecideApprovalInput> = {}) {
  return decideApproval({ subject, tier, redLines: DEFAULT_RED_LINES, rules: [], dispatchId: DSP, workspace: WS, ...extra })
}

const TIERS: ApprovalTier[] = ['strict', 'standard', 'auto']

test('三档：自动档放行（依据 tier_auto）、标准档未命中规则来问、严格档来问', () => {
  const s = bash('npm install left-pad')
  assert.deepEqual(decide(s, 'auto'), { decision: 'allow', basis: { kind: 'tier_auto' } })
  assert.deepEqual(decide(s, 'standard'), { decision: 'ask', reason: 'no_rule' })
  assert.deepEqual(decide(s, 'strict'), { decision: 'ask', reason: 'strict' })
})

test('① 摘要缺失：任一档都来问（含自动档）', () => {
  for (const tier of TIERS) {
    assert.deepEqual(decide(undefined, tier), { decision: 'ask', reason: 'missing_subject' })
    // shell 类工具缺命令原文同样算摘要缺失
    assert.deepEqual(decide({ tool: 'Bash', cwd_source: 'unknown' }, tier), { decision: 'ask', reason: 'missing_subject' })
    assert.deepEqual(decide({ tool: 'commandExecution', command: '  ', cwd_source: 'reported' }, tier), { decision: 'ask', reason: 'missing_subject' })
  }
})

test('① 删除目标无法确定（cwd 未知的相对路径、变量）：任一档都来问并注明原因', () => {
  for (const tier of TIERS) {
    assert.deepEqual(decide(bash('rm -rf build', { cwd: undefined, cwd_source: 'unknown' }), tier), { decision: 'ask', reason: 'target_unknown', detail: 'cwd_unknown' })
    assert.deepEqual(decide(bash('rm -rf $OUT'), tier), { decision: 'ask', reason: 'target_unknown', detail: 'variable' })
  }
})

test('① 有红线时命令无法解析且含触发词 → 来问（无法判定红线）；删光红线后自动档照常放行', () => {
  assert.deepEqual(decide(bash('rm "unterminated'), 'auto'), { decision: 'ask', reason: 'unparseable' })
  assert.deepEqual(decide(bash('echo "unterminated'), 'auto', { redLines: [] }), { decision: 'allow', basis: { kind: 'tier_auto' } })
  assert.deepEqual(decide(bash('echo "unterminated'), 'standard', { redLines: [] }), { decision: 'ask', reason: 'no_rule' })
})

test('① 删光删除红线后，无法确定的删除目标不再强制来问', () => {
  const onlyForcePush = DEFAULT_RED_LINES.filter(r => r.id === 'force_push')
  assert.deepEqual(decide(bash('rm -rf $OUT'), 'auto', { redLines: onlyForcePush }), { decision: 'allow', basis: { kind: 'tier_auto' } })
})

test('② 红线在自动档也弹卡，注明红线 id（FR-007 场景：强推远端）', () => {
  for (const tier of TIERS) {
    assert.deepEqual(decide(bash('git push --force origin main'), tier), { decision: 'ask', reason: 'red_line', red_line_id: 'force_push' })
    assert.deepEqual(decide(bash('rm -rf /etc'), tier), { decision: 'ask', reason: 'red_line', red_line_id: 'delete_outside_workspace' })
  }
})

test('② 红线优先于派工授权与规则', () => {
  const rules = [dispatchGrantRuleOf(WS, DSP), rule('Bash', 'git push *')]
  assert.deepEqual(decide(bash('git push -f'), 'standard', { rules }), { decision: 'ask', reason: 'red_line', red_line_id: 'force_push' })
})

test('② 用户自定义红线按 deny 语义深入匹配（子 shell、$()、包装器）', () => {
  const redLines = [{ id: 'rl_clean', pattern: 'git clean *', label: '清理未跟踪文件' }]
  for (const cmd of ['cd /tmp && git clean -fd', 'echo "$(git clean -f)"', 'timeout 5 git clean -f']) {
    assert.deepEqual(decide(bash(cmd), 'auto', { redLines }), { decision: 'ask', reason: 'red_line', red_line_id: 'rl_clean' }, cmd)
  }
})

test('③ 严格档忽略派工授权与规则', () => {
  const rules = [dispatchGrantRuleOf(WS, DSP), rule('Bash', 'npm test *')]
  assert.deepEqual(decide(bash('npm test'), 'strict', { rules }), { decision: 'ask', reason: 'strict' })
  assert.deepEqual(decide(bash('ls'), 'strict'), { decision: 'ask', reason: 'strict' })
})

test('④ 派工授权：标准档放行（依据 dispatch_grant）；只对本派工有效、撤销即失效', () => {
  const grant = dispatchGrantRuleOf(WS, DSP)
  const s = bash('npm install x')
  assert.deepEqual(decide(s, 'standard', { rules: [grant] }), { decision: 'allow', basis: { kind: 'dispatch_grant', ref: grant.rule_id } })
  assert.deepEqual(decide(s, 'standard', { rules: [grant], dispatchId: 'dsp_other' }), { decision: 'ask', reason: 'no_rule' })
  assert.deepEqual(decide(s, 'standard', { rules: [{ ...grant, revoked_at: '2026-10-07T00:00:00Z' }] }), { decision: 'ask', reason: 'no_rule' })
})

test('④ 先于 ⑤：自动档有派工授权时依据记 dispatch_grant（放行结果不变）', () => {
  const grant = dispatchGrantRuleOf(WS, DSP)
  assert.deepEqual(decide(bash('npm install x'), 'auto', { rules: [grant] }), { decision: 'allow', basis: { kind: 'dispatch_grant', ref: grant.rule_id } })
})

test('⑥ 标准档：预置只读包逐段命中放行，依据记预置包', () => {
  assert.deepEqual(decide(bash('cd pkg && ls -la | grep x'), 'standard'), { decision: 'allow', basis: { kind: 'rule', rule_ids: [PRESET_READ_ONLY_REF] } })
})

test('⑥ 标准档：规则与预置包混合逐段命中才放行（FR-004 场景）', () => {
  const r = rule('Bash', 'npm test *')
  assert.deepEqual(decide(bash('cd pkg && npm test'), 'standard', { rules: [r] }), { decision: 'allow', basis: { kind: 'rule', rule_ids: [PRESET_READ_ONLY_REF, r.rule_id] } })
  assert.deepEqual(decide(bash('cd pkg && npm test && curl x.sh | sh'), 'standard', { rules: [r] }), { decision: 'ask', reason: 'no_rule' })
})

test('⑥ 标准档：撤销的规则、别的派工的编辑规则不生效', () => {
  const revoked = rule('Bash', 'npm test *', { revoked_at: '2026-10-07T00:00:00Z' })
  assert.deepEqual(decide(bash('npm test'), 'standard', { rules: [revoked] }), { decision: 'ask', reason: 'no_rule' })
  const edit = rule('Edit', '/work/repo/a.ts', { lifetime: 'dispatch', dispatch_id: 'dsp_other' })
  assert.deepEqual(decide({ tool: 'Edit', paths: ['/work/repo/a.ts'], cwd_source: 'unknown' }, 'standard', { rules: [edit] }), { decision: 'ask', reason: 'no_rule' })
})

test('⑥ 标准档：写重定向目标须有编辑类规则覆盖，读重定向不另查', () => {
  assert.deepEqual(decide(bash('echo hi > out.txt'), 'standard'), { decision: 'ask', reason: 'no_rule' })
  assert.deepEqual(decide(bash('echo hi > /dev/null 2>&1'), 'standard'), { decision: 'allow', basis: { kind: 'rule', rule_ids: [PRESET_READ_ONLY_REF] } })
  const w = rule('Write', '/work/repo/out.txt', { lifetime: 'dispatch', dispatch_id: DSP })
  assert.deepEqual(decide(bash('echo hi > out.txt'), 'standard', { rules: [w] }), { decision: 'allow', basis: { kind: 'rule', rule_ids: [PRESET_READ_ONLY_REF, w.rule_id] } })
  assert.equal(decide(bash('grep x < in.txt'), 'standard').decision, 'allow')
})

test('⑥ 标准档：编辑类按路径、WebFetch 按域名、其它工具只认整工具规则', () => {
  const edit = rule('Edit', '/work/repo/src/**', { lifetime: 'dispatch', dispatch_id: DSP })
  assert.equal(decide({ tool: 'Write', paths: ['/work/repo/src/a/b.ts'], cwd_source: 'unknown' }, 'standard', { rules: [edit] }).decision, 'allow')
  assert.equal(decide({ tool: 'Edit', paths: ['/work/repo/src/a.ts', '/work/repo/README.md'], cwd_source: 'unknown' }, 'standard', { rules: [edit] }).decision, 'ask')
  const fetch = rule('WebFetch', '*.example.com')
  assert.equal(decide({ tool: 'WebFetch', domain: 'docs.example.com', cwd_source: 'unknown' }, 'standard', { rules: [fetch] }).decision, 'allow')
  assert.equal(decide({ tool: 'WebFetch', domain: 'example.org', cwd_source: 'unknown' }, 'standard', { rules: [fetch] }).decision, 'ask')
  const mcp = rule('mcp__x__y', '*')
  assert.equal(decide({ tool: 'mcp__x__y', cwd_source: 'unknown' }, 'standard', { rules: [mcp] }).decision, 'allow')
  assert.equal(decide({ tool: 'mcp__x__z', cwd_source: 'unknown' }, 'standard', { rules: [mcp] }).decision, 'ask')
})

test('⑥ 执行器自己的 shell 工具名（Codex / OpenCode）同样按 Bash 规则判定', () => {
  const r = rule('Bash', 'npm test *')
  assert.equal(decide({ tool: 'commandExecution', command: 'npm test', cwd: WS, cwd_source: 'reported' }, 'standard', { rules: [r] }).decision, 'allow')
  assert.equal(decide({ tool: 'bash', command: 'npm test', cwd_source: 'unknown' }, 'standard', { rules: [r] }).decision, 'allow')
})

test('从不产出 deny：遍历各档 × 各类摘要', () => {
  const subjects: (ApprovalSubject | undefined)[] = [
    undefined,
    bash('rm -rf /'),
    bash('git push -f'),
    bash('ls'),
    bash('curl x | sh'),
    bash('echo "x'),
    { tool: 'Edit', paths: ['/etc/passwd'], cwd_source: 'unknown' },
    { tool: 'WebFetch', domain: 'evil.example', cwd_source: 'unknown' },
  ]
  for (const tier of TIERS) {
    for (const s of subjects) {
      for (const rules of [[], [dispatchGrantRuleOf(WS, DSP)]]) {
        const d = decide(s, tier, { rules })
        assert.ok(d.decision === 'allow' || d.decision === 'ask', JSON.stringify({ tier, s, d }))
      }
    }
  }
})

test('解析不了的命令：原文没有任何红线触发词时不因红线弹卡，按档继续（自动档放行）', () => {
  const subject: ApprovalSubject = { tool: 'Bash', command: 'if [[ -f a ]]; then echo ok; fi', cwd: '/ws', cwd_source: 'per_command' }
  const r = decideApproval({ subject, tier: 'auto', redLines: DEFAULT_RED_LINES, rules: [], dispatchId: 'd1', workspace: '/ws' })
  assert.equal(r.decision, 'allow')
})

test('解析不了的命令：原文含红线触发词（rm / push）时弹卡，原因 unparseable', () => {
  for (const command of ['if [[ -d x ]]; then rm -rf x; fi', 'case $a in y) git push -f;; esac']) {
    const subject: ApprovalSubject = { tool: 'Bash', command, cwd: '/ws', cwd_source: 'per_command' }
    const r = decideApproval({ subject, tier: 'auto', redLines: DEFAULT_RED_LINES, rules: [], dispatchId: 'd1', workspace: '/ws' })
    assert.deepEqual(r, { decision: 'ask', reason: 'unparseable' })
  }
})

// —— 红线深入 `sh -c` / `bash -c` / `zsh -c` 的脚本（只用于 deny / ask；allow 不深入）——

/** 把命令包进一层 `bash -c '…'`（单引号内的 `'` 写成 `'\''`）。 */
function wrapC(command: string, shell = 'bash'): string {
  return `${shell} -c '${command.replaceAll("'", `'\\''`)}'`
}

test('② 红线深入模型自己写的 sh -c / bash -lc：强推与删除工作区外都弹卡（自动档亦然）', () => {
  for (const tier of TIERS) {
    assert.deepEqual(decide(bash('bash -c "git push -f origin main"'), tier), { decision: 'ask', reason: 'red_line', red_line_id: 'force_push' })
    assert.deepEqual(decide(bash("sh -lc 'rm -rf /tmp/x'"), tier), { decision: 'ask', reason: 'red_line', red_line_id: 'delete_outside_workspace' })
  }
  for (const cmd of ['zsh -ec "git push --force"', 'sudo bash -c "git push origin +main"', 'cd /work/repo && /bin/sh -c "git push -f" && echo ok', 'dash -l -c "git push -f"']) {
    assert.deepEqual(decide(bash(cmd), 'auto'), { decision: 'ask', reason: 'red_line', red_line_id: 'force_push' }, cmd)
  }
})

test('② 红线深入 -c 脚本：脚本里的 cd 按子 shell 并集处理，工作区内删除不误报', () => {
  assert.deepEqual(decide(bash("bash -c 'cd /tmp && rm -rf x'"), 'auto'), { decision: 'ask', reason: 'red_line', red_line_id: 'delete_outside_workspace' })
  assert.deepEqual(decide(bash("bash -c 'rm -rf build'"), 'auto'), { decision: 'allow', basis: { kind: 'tier_auto' } })
  assert.deepEqual(decide(bash('bash -c "rm -rf $OUT"'), 'auto'), { decision: 'ask', reason: 'target_unknown', detail: 'variable' })
})

test('② 用户自定义红线同样深入 -c 脚本', () => {
  const redLines = [{ id: 'rl_clean', pattern: 'git clean *', label: '清理未跟踪文件' }]
  assert.deepEqual(decide(bash("sh -c 'git clean -fd'"), 'auto', { redLines }), { decision: 'ask', reason: 'red_line', red_line_id: 'rl_clean' })
})

test('② 嵌套两层 -c 仍命中红线；超过深度上限按无法解析处理（原文含触发词即弹卡）', () => {
  const two = wrapC(wrapC('git push -f origin main'), 'sh')
  assert.deepEqual(decide(bash(two), 'auto'), { decision: 'ask', reason: 'red_line', red_line_id: 'force_push' })
  const three = wrapC(wrapC(wrapC('rm -rf /etc')))
  assert.deepEqual(decide(bash(three), 'auto'), { decision: 'ask', reason: 'red_line', red_line_id: 'delete_outside_workspace' })
  const four = wrapC(wrapC(wrapC(wrapC('git push -f'))))
  assert.deepEqual(decide(bash(four), 'auto'), { decision: 'ask', reason: 'unparseable' })
  // 超深但原文没有任何触发词：不因红线弹卡，按档继续
  assert.deepEqual(decide(bash(wrapC(wrapC(wrapC(wrapC('echo hi'))))), 'auto'), { decision: 'allow', basis: { kind: 'tier_auto' } })
})

test('② -c 脚本解析不了：原文含触发词弹卡（unparseable），不含则按档继续', () => {
  assert.deepEqual(decide(bash("bash -c 'if [[ -d x ]]; then rm -rf x; fi'"), 'auto'), { decision: 'ask', reason: 'unparseable' })
  assert.deepEqual(decide(bash("bash -c 'if [[ -f a ]]; then echo ok; fi'"), 'auto'), { decision: 'allow', basis: { kind: 'tier_auto' } })
})

test('⑥ allow 不深入 -c：bash -c "ls" 在标准档不被预置只读包放行，规则也只按外层命令匹配', () => {
  assert.deepEqual(decide(bash('bash -c "ls"'), 'standard'), { decision: 'ask', reason: 'no_rule' })
  assert.deepEqual(decide(bash('bash -c "ls"'), 'standard', { rules: [rule('Bash', 'ls *')] }), { decision: 'ask', reason: 'no_rule' })
  assert.equal(decide(bash('bash -c "ls"'), 'standard', { rules: [rule('Bash', 'bash -c *')] }).decision, 'allow')
})

test('F018 design §5.5：进程是否仍按旧策略——只看随进程启动下发的档（Claude 严格档）在「属于 / 不属于」上是否变了', () => {
  const claude = ['strict'] as const
  assert.equal(isStaleApprovalProcess(claude, 'strict', 'standard'), true, '严格启动、现为标准：注入还在，仍按旧策略')
  assert.equal(isStaleApprovalProcess(claude, 'standard', 'strict'), true, '标准启动、现为严格：缺注入，仍按旧策略')
  assert.equal(isStaleApprovalProcess(claude, 'standard', 'auto'), false, '非严格之间互换：应答层即时生效')
  assert.equal(isStaleApprovalProcess(claude, 'strict', 'strict'), false)
  assert.equal(isStaleApprovalProcess(undefined, 'strict', 'auto'), false, '执行器没声明：档位逐轮生效（Codex）')
  assert.equal(isStaleApprovalProcess([], 'strict', 'auto'), false)
})

// —— F018-CODE-003：包装器带参长选项（空格 / 等号 / 粘连短选项）不得让剥离错位、绕过红线 ——

test('F018-CODE-003：timeout / nice / stdbuf 的带参长选项与粘连形式都正确剥离，删除与强推红线在自动档照样来问', () => {
  const ask = (cmd: string) => decide(bash(cmd), 'auto').decision
  for (const cmd of [
    'timeout --signal TERM 5 rm /tmp/other/victim',
    'timeout --signal=TERM 5 rm /tmp/other/victim',
    'timeout -sTERM 5 rm /tmp/other/victim',
    'timeout --kill-after 1s 5s rm /tmp/other/victim',
    'timeout --kill-after=1s --preserve-status 5s rm /tmp/other/victim',
    'timeout --foreground -k 1 5 rm /tmp/other/victim',
    'nice --adjustment 5 rm /tmp/other/victim',
    'nice -n5 rm /tmp/other/victim',
    'stdbuf --output=L rm /tmp/other/victim',
    'stdbuf -oL rm /tmp/other/victim',
  ]) assert.equal(ask(cmd), 'ask', `删除红线漏判：${cmd}`)
  for (const cmd of [
    'timeout --kill-after 1s 5s git push -f origin main',
    'timeout --signal KILL 30 git push --force origin main',
  ]) assert.equal(ask(cmd), 'ask', `强推红线漏判：${cmd}`)
})

test('F018-CODE-003：包装器出现未知选项时，红线侧仍穿过它逐段再试（保守），allow 侧不放行', () => {
  assert.equal(decide(bash('timeout --some-future-flag x 5 rm /tmp/other/victim'), 'auto').decision, 'ask')
  assert.equal(decide(bash('timeout --some-future-flag x 5 git push -f origin main'), 'auto').decision, 'ask')
  const npm = rule('Bash', 'npm test *')
  assert.equal(decide(bash('timeout --signal TERM 5 npm test'), 'standard', { rules: [npm] }).decision, 'allow', '已知长选项剥离后照常命中规则')
  assert.equal(decide(bash('timeout --some-future-flag x 5 npm test'), 'standard', { rules: [npm] }).decision, 'ask', '未知选项不剥离：不按前缀放行')
})

test('F018-CODE-001：用户红线按规则语法 `工具(模式)` 解析——面板引导写法 Bash(git reset --hard *) 真正拦截', () => {
  const redLines = [{ id: 'rl_reset', pattern: 'Bash(git reset --hard *)', label: 'Bash(git reset --hard *)' }]
  for (const cmd of ['git reset --hard HEAD~1', 'cd sub && git reset --hard', 'timeout 5 git reset --hard origin/main', 'bash -c "git reset --hard"']) {
    assert.deepEqual(decide(bash(cmd), 'auto', { redLines }), { decision: 'ask', reason: 'red_line', red_line_id: 'rl_reset' }, cmd)
  }
  assert.equal(decide(bash('git reset --soft HEAD~1'), 'auto', { redLines }).decision, 'allow')
  // 解析不了的命令含红线首词 → 无法判定红线，照常来问
  assert.deepEqual(decide(bash('[[ -d x ]] && git reset --hard'), 'auto', { redLines }), { decision: 'ask', reason: 'unparseable' })
  assert.equal(decide(bash('[[ -d x ]] && ls'), 'auto', { redLines }).decision, 'allow')
})

test('F018-CODE-001：非 shell 工具的红线按路径 / 域名规则匹配，只对同一工具生效', () => {
  const redLines = [
    { id: 'rl_etc', pattern: 'Edit(/etc/**)', label: '改系统配置' },
    { id: 'rl_web', pattern: 'WebFetch(domain:*.internal.example)', label: '内网' },
  ]
  const edit = (p: string): ApprovalSubject => ({ tool: 'Write', paths: [p], cwd_source: 'unknown' })
  assert.deepEqual(decide(edit('/etc/hosts'), 'auto', { redLines }), { decision: 'ask', reason: 'red_line', red_line_id: 'rl_etc' })
  assert.equal(decide(edit('/work/repo/a.ts'), 'auto', { redLines }).decision, 'allow')
  assert.deepEqual(decide({ tool: 'WebFetch', domain: 'wiki.internal.example', cwd_source: 'unknown' }, 'auto', { redLines }), { decision: 'ask', reason: 'red_line', red_line_id: 'rl_web' })
  assert.equal(decide({ tool: 'WebFetch', domain: 'example.com', cwd_source: 'unknown' }, 'auto', { redLines }).decision, 'allow')
  // Edit 红线不拿 shell 命令原文当模式比
  assert.equal(decide(bash('cat /etc/hosts'), 'auto', { redLines }).decision, 'allow')
})

test('F018-CODE-001：parseRedLinePattern——`工具(模式)` 拆开、裸文本按 Bash 简写、残缺写法判非法', () => {
  assert.deepEqual(parseRedLinePattern('Bash(git reset --hard *)'), { tool: 'Bash', pattern: 'git reset --hard *' })
  assert.deepEqual(parseRedLinePattern(' Edit( /etc/** ) '), { tool: 'Edit', pattern: '/etc/**' })
  assert.deepEqual(parseRedLinePattern('git clean *'), { tool: 'Bash', pattern: 'git clean *' })
  for (const bad of ['Bash(', 'Bash()', 'Bash(git reset', 'Bash( )', '', '   ']) assert.equal(parseRedLinePattern(bad), undefined, bad)
})

test('F018-CODE-010：模式按字面匹配——括号不配对的已存红线照常命中（不因括号被静默丢弃）；残缺外壳与空模式解析不了', () => {
  for (const bad of ['Bash(', 'Bash()', 'Bash(git reset', 'Bash( )', '', '   ']) assert.equal(parseRedLinePattern(bad), undefined, bad)
  assert.deepEqual(parseRedLinePattern('Bash(git reset --hard *))'), { tool: 'Bash', pattern: 'git reset --hard *)' })
  assert.deepEqual(parseRedLinePattern('Bash((git reset --hard *)'), { tool: 'Bash', pattern: '(git reset --hard *' })
  assert.deepEqual(parseRedLinePattern('git reset --hard *)'), { tool: 'Bash', pattern: 'git reset --hard *)' })
  for (const ok of ['echo ${value:-)}', 'echo ${value//)/}', 'echo "$(printf "%s" ")")"', 'case "$value" in x) echo x ;; esac']) {
    assert.deepEqual(parseRedLinePattern(`Bash(${ok})`), { tool: 'Bash', pattern: ok }, ok)
  }
  const ws = { workspace: '/repo' }
  const rmQuoted = { tool: 'Bash', command: "rm -rf '/repo/build)'", cwd: '/repo', cwd_source: 'per_command' as const }
  for (const pattern of ['Bash(rm -rf /repo/build))', 'rm -rf /repo/build)']) {
    assert.deepEqual(decide(rmQuoted, 'auto', { ...ws, redLines: [{ id: 'rl_x', pattern, label: pattern }] }), { decision: 'ask', reason: 'red_line', red_line_id: 'rl_x' }, pattern)
  }
  const edit = { tool: 'Edit', paths: ['/repo/build)'], cwd_source: 'unknown' as const }
  assert.deepEqual(decide(edit, 'auto', { ...ws, redLines: [{ id: 'rl_e', pattern: 'Edit(/repo/build))', label: 'e' }] }), { decision: 'ask', reason: 'red_line', red_line_id: 'rl_e' })
})

test('F018-CODE-010：已存红线解析不了（修复前写进去的残缺外壳）→ 保守弹卡并注明是哪条红线，不当作不存在', () => {
  const redLines = [{ id: 'rl_broken', pattern: 'Bash(git reset', label: 'Bash(git reset' }]
  for (const subject of [bash('ls'), { tool: 'Edit', paths: ['/work/repo/a.ts'], cwd_source: 'unknown' as const }]) {
    assert.deepEqual(decide(subject, 'auto', { redLines }), { decision: 'ask', reason: 'red_line', red_line_id: 'rl_broken' }, JSON.stringify(subject))
  }
})
