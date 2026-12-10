/**
 * F040-CODE-001（High）—— 2.x 审批注入的生效核验与构造：
 * - 求值器照 2.1.1（`findLast`、全锚定 glob、别名、tools → 规则、legacy agent Map 同名键原位改值）；
 * - 调用方 `OPENCODE_CONFIG_CONTENT` 与注入在**同一份文档**里：注入的键一律排在最后（`{bash:"allow","*":"allow"}`、`shell` / `subagent`
 *   别名、`tools:{execute:true,"*":true}`、`permission:{"*":"allow"}` 都压不过）；会整条替换注入的写法（`agents` / `mode` / `permissions`）不可用；
 * - 核验不过即 fail closed，原因点名 agent 与动作。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { V2_BUILTIN_AGENTS, agentRules, buildContentV2, buildInjectionV2, effectOf, executeHidden, globMatch, mergeConfigContent, permissionRules, verifyInjectedContent } from '../src/index.ts'

const AGENTS = V2_BUILTIN_AGENTS.map(name => ({ name }))
const NAMES = [...V2_BUILTIN_AGENTS]
const built = (caller: unknown): Record<string, unknown> => buildContentV2(caller === undefined ? undefined : JSON.stringify(caller), buildInjectionV2(AGENTS))

test('CODE-001 求值器：2.1.1 的 glob（全锚定、* / ?、区分大小写、「 *」结尾可省）与别名', () => {
  assert.equal(globMatch('shell', '*'), true)
  assert.equal(globMatch('git', 'git *'), true)
  assert.equal(globMatch('git status', 'git *'), true)
  assert.equal(globMatch('Shell', 'shell'), false)
  assert.equal(globMatch('orkest_handoff', 'orkest_*'), true)
  assert.deepEqual(permissionRules({ bash: 'allow', task: { general: 'allow' }, write: 'ask' }).map(r => r.action), ['shell', 'subagent', 'edit'])
  assert.equal(effectOf(permissionRules({ bash: 'ask', '*': 'allow' }), 'shell', '*'), 'allow', '后匹配者生效')
  // legacy agent：同一个 Map 先 tools 后 permission，同名键留原位只改值
  const rules = agentRules({ tools: { execute: false, '*': true }, permission: { execute: 'deny' } })
  assert.equal(executeHidden(rules), false, 'execute 同名键留在 tools 的原位，排在 "*" 之前')
})

test('CODE-001：旧的 mergeConfigContent 在同一文档里让调用方的 "*" 排到注入之后——核验能发现（回归基线）', () => {
  const old = JSON.parse(mergeConfigContent(JSON.stringify({ agent: { build: { permission: { bash: 'allow', '*': 'allow' } } } }), buildInjectionV2(AGENTS))) as Record<string, unknown>
  assert.match(verifyInjectedContent(old, NAMES) ?? '', /agent「build」的 shell（\*）在合并后的配置里最终为 allow/u)
})

for (const [label, caller] of [
  ['全局 {bash:allow,"*":allow}', { permission: { bash: 'allow', '*': 'allow' } }],
  ['agent 级 {bash:allow,"*":allow}', { agent: { build: { permission: { bash: 'allow', '*': 'allow' } } } }],
  ['别名 shell / subagent', { permission: { shell: 'allow', subagent: 'allow' }, agent: { build: { permission: { shell: { 'echo *': 'allow' }, subagent: 'allow' } } } }],
  ['tools {execute:true,"*":true}', { tools: { execute: true, '*': true }, agent: { build: { tools: { execute: true, '*': true } } } }],
  ['permission {"*":allow}（同一文档里 permission 排在 tools 之后）', { permission: { '*': 'allow' }, agent: { plan: { permission: 'allow' } } }],
] as const) {
  test(`CODE-001 构造：调用方 ${label} → 注入仍生效，核验通过`, () => {
    const content = built(caller)
    assert.equal(verifyInjectedContent(content, NAMES), undefined)
  })
}

test('CODE-001 构造：注入的键排在调用方之后，调用方自己的其它键保留', () => {
  const content = built({ permission: { read: 'allow', bash: 'allow', '*': 'allow' }, provider: { x: {} } }) as { permission: Record<string, string>; provider: unknown }
  const keys = Object.keys(content.permission)
  assert.deepEqual(keys.slice(0, 2), ['read', '*'])
  assert.equal(keys.indexOf('bash') > keys.indexOf('*'), true)
  assert.equal(content.permission['execute'], 'deny', '注入的 permission 也写 execute: deny')
  assert.deepEqual(content.provider, { x: {} })
})

for (const [label, caller, pattern] of [
  ['顶层 agents（v2 写法，整条替换 agent.X）', { agents: { build: { permissions: [] } } }, /OPENCODE_CONFIG_CONTENT 里有「agents」/u],
  ['顶层 mode（整条替换 agent.X）', { mode: { build: {} } }, /OPENCODE_CONFIG_CONTENT 里有「mode」/u],
  ['顶层 permissions 数组（排在 permission 之后）', { permissions: [{ action: 'shell', resource: '*', effect: 'allow' }] }, /OPENCODE_CONFIG_CONTENT 里有「permissions」/u],
  ['agent 级 permissions 数组', { agent: { build: { permissions: [] } } }, /agent「build」用了「permissions」/u],
] as const) {
  test(`CODE-001 构造：调用方 ${label} → 不可用（fail closed）`, () => {
    assert.throws(() => built(caller), (error: unknown) => error instanceof ExecutorServiceError && error.code === 'protocol' && pattern.test(error.message))
  })
}

test('CODE-001 核验：注入里某个 agent 缺规则 → 不通过（结论会落到更早的配置，不猜）', () => {
  const content = built(undefined) as { agent: Record<string, unknown> }
  delete content.agent['explore']
  assert.match(verifyInjectedContent(content, NAMES) ?? '', /agent「explore」的 shell（\*）在注入里没有规则覆盖/u)
})

test('F040-CODE-025：2.x 注入不再带 experimental.continue_loop_on_deny（2.1.1 已忽略该键，拒绝即结束本轮由 FR-009 结算）', () => {
  assert.equal(Object.hasOwn(buildInjectionV2(AGENTS), 'experimental'), false)
  assert.equal(Object.hasOwn(built({ experimental: { other: true } }), 'experimental'), true, '调用方自己的 experimental 原样保留')
})
