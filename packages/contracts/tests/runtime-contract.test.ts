/**
 * F014 T005（spec IR-002 / IR-003 / DR-004 / DR-005；design §4）——运行时工作面的契约追加。
 *
 * 锁四件事：
 * - 词表只追加不改名：`CONTEXT_ROLES` 在原有九项之后追加 `session_summary`（#2：存储枚举只能扩大）；
 * - 已知执行器插件目录四行，`moduleName` 与各执行器包的 `package.json` 一致（浏览器侧据它把插件清单映射成 tab 三态）；
 * - 执行器事件与运行时信息的追加字段全部 optional：不带它们的旧形态照常成立，带上时类型接受（编译期 `satisfies`）；
 * - 新字段的取值形态（`cause` 只有 `recycled`、`limitScope` 两值、`completeness` 两值）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  CONTEXT_ROLES, EXECUTOR_PLUGIN_CATALOG, executorPluginOf,
  type AdapterRuntimeInfo, type ExecutorEvent, type MemberProcessInfo,
} from '../src/index.ts'

const ROLES_BEFORE_F014 = ['goal', 'plan', 'history', 'result', 'verdict', 'instruction', 'collab_meta', 'command_plan', 'finding_brief']

test('CONTEXT_ROLES 只追加：原有九项顺序不变，F014 追加 session_summary，F012 追加 reference_repos', () => {
  assert.deepEqual(CONTEXT_ROLES.slice(0, ROLES_BEFORE_F014.length), ROLES_BEFORE_F014)
  assert.deepEqual(CONTEXT_ROLES.slice(ROLES_BEFORE_F014.length), ['session_summary', 'reference_repos'])
})

test('已知执行器插件目录：六行（F041 加 dsh 原生，标 Core 内置；F047 加 agy），moduleName 与执行器包名一致，executorId 唯一', () => {
  assert.deepEqual(EXECUTOR_PLUGIN_CATALOG.map(e => e.executorId), ['codex', 'claude-code', 'opencode', 'zcode', 'agy', 'dsh-native'])
  assert.deepEqual(EXECUTOR_PLUGIN_CATALOG.filter(e => e.coreBuiltin === true).map(e => e.executorId), ['dsh-native'], '随 Core 装载：运行时 tab 没有「未安装」一态')
  for (const entry of EXECUTOR_PLUGIN_CATALOG) {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', `executor-${entry.executorId}`, 'package.json'), 'utf8')) as { name: string }
    assert.equal(entry.moduleName, pkg.name, `${entry.executorId} 的 moduleName 与 package.json 不一致`)
    assert.ok(entry.displayName.trim() !== '', `${entry.executorId} 缺显示名`)
  }
  assert.equal(executorPluginOf('@qiaozhi/orkest-executor-zcode')?.executorId, 'zcode')
  assert.equal(executorPluginOf('@qiaozhi/orkest-evidence'), undefined, '目录外的包不当作执行器插件')
})

test('执行器事件的 F014 追加字段全部 optional：旧形态照常成立，新形态被类型接受', () => {
  const t = { at: 1, elapsedMs: 0 }
  const legacy = [
    { kind: 'status', state: 'exited', ...t },
    { kind: 'error', code: 'rate_limited', message: 'limit', ...t },
    { kind: 'turn_completed', ...t },
  ] as const satisfies readonly ExecutorEvent[]
  const extended = [
    { kind: 'status', state: 'exited', cause: 'recycled', ...t },
    { kind: 'error', code: 'rate_limited', message: 'limit', resetsAt: 1_761_908_400_000, limitScope: 'account', ...t },
    { kind: 'error', code: 'rate_limited', message: 'limit', resetsAt: 1_761_908_400_000, limitScope: 'combo', ...t },
    { kind: 'turn_completed', usage: { inputTokens: 10 }, context: { used: 120_000, window: 200_000 }, ...t },
  ] as const satisfies readonly ExecutorEvent[]
  assert.equal(legacy.length + extended.length, 7)
})

test('AdapterRuntimeInfo 的 F014 追加字段全部 optional', () => {
  const legacy = { executorId: 'codex', runtimeId: 'local', state: 'online', observedAt: 1 } as const satisfies AdapterRuntimeInfo
  const process: MemberProcessInfo = { sessionId: 'ses_1', state: 'idle', idleSince: 1, recyclable: true }
  const extended = {
    ...legacy,
    rateLimitsObservedAt: 1,
    memberProcesses: [process, { sessionId: 'ses_2', state: 'recycled', rssBytes: 204_900 * 1024, recyclable: true }],
    observedTools: { completeness: 'full', builtin: ['Bash', 'Read'], mcp: ['mcp__orkest__handoff'], observedAt: 1, sessionId: 'ses_1' },
    approvalSurface: { injected: ['bash: ask'], locallyAllowed: ['external_directory'], note: '成员不加载用户插件' },
    localUsage: { label: 'zcode 本机用量', window: '7d', totalTokens: 1000, turns: 3, sessions: 1 },
  } as const satisfies AdapterRuntimeInfo
  assert.equal(extended.memberProcesses.length, 2)
  assert.equal(process.rssBytes, undefined, '缺省 = 读不出')
})
