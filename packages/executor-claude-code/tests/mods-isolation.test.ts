/**
 * BUG-20261005003 —— 成员进程关闭用户层 Claude Code mods（与 settings hooks）。
 *
 * Claude Code 2.1.287 起 mods 默认开启，`claude -p` 下钩子照常运行：mod 的 `tool.check` 放行时反向 `can_use_tool`
 * 不到达 Orkest、工具直接执行，`prompt.submit` 能改写上下文，`$.prompt.submit` 能让成员在派工之外自开一轮
 * （`spikes/claude-mods-probe/` M3–M6）。用户层唯一的开关是 `disableAllHooks`，经 `--settings` 传入即生效（M2）。
 * init 帧的 `plugins` 在开关生效时仍列出 mod，运行期无从核验，所以只能靠这里的结构断言守住——缺了不报错。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MODS_ISOLATION_FLAGS, STRICT_ASK_TOOLS, buildClaudeArgs, buildSealedClaudeArgs, containsSequence, memberSettingsFlags } from '../src/args.ts'
import { assertContainsSequence, makeAdapter, makeRunner, startSession } from './support/harness.ts'

test('BUG-20261005003：成员启动参数带 --settings {"disableAllHooks":true}', () => {
  assert.deepEqual([...MODS_ISOLATION_FLAGS], ['--settings', JSON.stringify({ disableAllHooks: true })])
  assert.equal(containsSequence(buildClaudeArgs(), MODS_ISOLATION_FLAGS), true)
  assert.equal(containsSequence(buildClaudeArgs({ model: 'opus', effort: 'high', resumeSessionId: 's-1', mcpConfig: '{}' }), MODS_ISOLATION_FLAGS), true)
})

test('BUG-20261005003：open() 拉起的进程 argv 真的带着该开关', async () => {
  const h = await startSession({ prompt: '只回答 PONG' })
  assertContainsSequence(h.argv, MODS_ISOLATION_FLAGS)
})

test('BUG-20261005003：逃生口 extraArgs 不得再带 --settings（后一个可能顶掉 disableAllHooks）', () => {
  assert.throws(() => buildClaudeArgs({ extraArgs: ['--settings', '{"disableAllHooks":false}'] }), /--settings/)
  assert.throws(() => buildClaudeArgs({ extraArgs: ['--settings={}'] }), /--settings/)
  assert.doesNotThrow(() => buildClaudeArgs({ extraArgs: ['--restricted'] }))
})

test('BUG-20261005003：封闭形态与成员共用同一组开关', () => {
  assert.equal(containsSequence(buildSealedClaudeArgs({ mcpConfig: '{}' }), MODS_ISOLATION_FLAGS), true)
})

// ---- F018 T017：`disableAllHooks` 与严格档 `permissions.ask` 合进同一个 `--settings`（design §7；T006 / C7 实测） ----

/** argv 里全部 `--settings` 的值（含 `--settings=<v>` 写法）。 */
function settingsValues(argv: readonly string[]): string[] {
  const values: string[] = []
  argv.forEach((token, index) => {
    if (token === '--settings') values.push(argv[index + 1] ?? '')
    else if (token.startsWith('--settings=')) values.push(token.slice('--settings='.length))
  })
  return values
}

/** 结构断言：`--settings` 恰好一次、JSON 合法、含 `disableAllHooks: true`；严格档另含 ask 列表，其余档不含 `permissions`。 */
function assertMergedSettings(argv: readonly string[], strict: boolean): void {
  const values = settingsValues(argv)
  assert.equal(values.length, 1, `--settings 只能出现一次（多个时 CLI 取舍未文档化）：${argv.join(' ')}`)
  const parsed = JSON.parse(values[0] ?? '') as { disableAllHooks?: unknown; permissions?: { ask?: unknown } }
  assert.equal(parsed.disableAllHooks, true, '合并后 disableAllHooks 必须仍在（#20）')
  if (strict) assert.deepEqual(parsed.permissions?.ask, [...STRICT_ASK_TOOLS])
  else assert.equal(parsed.permissions, undefined, '非严格档不注入 permissions')
}

test('F018 T017：严格档的 ask 列表是 Bash / Edit / Write / NotebookEdit / WebFetch', () => {
  assert.deepEqual([...STRICT_ASK_TOOLS], ['Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch'])
})

test('F018 T017：buildClaudeArgs 按档产出单个合并的 --settings；缺省按 standard', () => {
  assertMergedSettings(buildClaudeArgs(), false)
  assertMergedSettings(buildClaudeArgs({ approvalTier: 'standard' }), false)
  assertMergedSettings(buildClaudeArgs({ approvalTier: 'auto' }), false)
  assertMergedSettings(buildClaudeArgs({ approvalTier: 'strict' }), true)
  assertMergedSettings(buildClaudeArgs({ approvalTier: 'strict', model: 'opus', effort: 'high', resumeSessionId: 's-1', extraArgs: ['--restricted'], mcpConfig: '{}' }), true)
  // 非严格档仍是 #20 的同一组 flag，CLAUDE.md 与 ADR-0012 的引用不失效。
  assert.equal(containsSequence(buildClaudeArgs({ approvalTier: 'auto' }), MODS_ISOLATION_FLAGS), true)
  assert.deepEqual(memberSettingsFlags('standard'), [...MODS_ISOLATION_FLAGS])
})

test('F018 T017：封闭形态只带 disableAllHooks（不随档位注入 ask）', () => {
  assertMergedSettings(buildSealedClaudeArgs({ mcpConfig: '{}' }), false)
})

test('F018 T017：结构断言本身能变红——两个 --settings、JSON 非法、缺 disableAllHooks、严格档缺 ask', () => {
  const twice = [...buildClaudeArgs({ approvalTier: 'strict' }), '--settings', '{"disableAllHooks":true}']
  assert.throws(() => { assertMergedSettings(twice, true) }, /只能出现一次/u)
  assert.throws(() => { assertMergedSettings(['--settings', '{disableAllHooks:true}'], false) }, SyntaxError)
  assert.throws(() => { assertMergedSettings(['--settings', '{"permissions":{"ask":["Bash"]}}'], false) }, /disableAllHooks/u)
  assert.throws(() => { assertMergedSettings(buildClaudeArgs(), true) })
})

test('F018 T017：严格档下逃生口 extraArgs 带 --settings 照样抛错', () => {
  assert.throws(() => buildClaudeArgs({ approvalTier: 'strict', extraArgs: ['--settings', '{"disableAllHooks":true}'] }), /--settings/u)
})

test('F018 T017：open() 按入参 approvalTier 决定注入——strict 带 ask，standard / 缺省不带', async () => {
  assertMergedSettings((await startSession({ prompt: 'x', approvalTier: 'strict' })).argv, true)
  assertMergedSettings((await startSession({ prompt: 'x', approvalTier: 'standard' })).argv, false)
  assertMergedSettings((await startSession({ prompt: 'x', approvalTier: 'auto' })).argv, false)
  assertMergedSettings((await startSession({ prompt: 'x' })).argv, false)
})

test('F018 T017：严格档续接（--resume）拉起的进程同样注入', async () => {
  const h = await startSession({ prompt: '', resumeSessionId: 's-resume', approvalTier: 'strict' })
  assertContainsSequence(h.argv, ['--resume', 's-resume'])
  assertMergedSettings(h.argv, true)
})

test('F018 T017：执行器描述声明本机 allow 例外——标准 / 自动档有原因，严格档只说明 ask 未覆盖的工具', () => {
  const adapter = makeAdapter(makeRunner())
  assert.deepEqual(adapter.descriptor.unprompted_tool_classes, ['命中本机 permissions.allow 的调用'])
  assert.match(adapter.descriptor.tier_exceptions?.standard ?? '', /permissions\.allow.*红线不保护/u)
  assert.match(adapter.descriptor.tier_exceptions?.auto ?? '', /permissions\.allow.*红线不保护/u)
  assert.match(adapter.descriptor.tier_exceptions?.strict ?? '', /只覆盖 Bash.*WebSearch/u)
})

test('F018 T017：续派带 approvalTier 不被拒（不重启进程、argv 不变），带模型照旧 unsupported', async () => {
  const h = await startSession({ prompt: '', approvalTier: 'standard' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'ready')
  await h.session.continue('下一轮', { approvalTier: 'strict' })
  assert.deepEqual(h.userTexts(), ['下一轮'])
  assert.equal(h.runner.spawnSpecs.length, 1, '运行中改档不重启进程（design §5.5）')
  await assert.rejects(h.session.continue('再一轮', { model: 'opus', approvalTier: 'strict' }), /按轮切换模型/u)
})
