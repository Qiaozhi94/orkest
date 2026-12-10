/**
 * T005 / FR-010 / AC-012 — 执行组合的标识与显示名。
 *
 * 标识（`combo_ref`）**必须确定性派生**：`RoomRoutingPreference` 用它做相等判断，
 * 随机 id 会让路由偏好在重启后静默失配（spec §8 Q-001、CLAUDE.md 静默失效清单 8）。
 * 显示名（`combo_label`）在派工那一刻固化，渲染时永不重算——这正是「配置删除后
 * 历史名仍在」的实现方式。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

import {
  comboLabelOf,
  comboRefOf,
  freezeCombo,
  validateComboSelection,
} from '../src/index.ts'
import type { ComboInput } from '../src/index.ts'

const base: ComboInput = {
  executorId: 'claude-code',
  configId: 'cli-login',
  model: 'claude-sonnet-4-5-20250929',
  effort: 'high',
}

test('AC-012：combo_ref 确定性派生，同输入恒等、异输入不等', () => {
  assert.equal(comboRefOf(base), comboRefOf({ ...base }))
  assert.equal(comboRefOf(base), 'claude-code/cli-login/claude-sonnet-4-5-20250929/high')
  // 段内的分隔符逐段转义（F002-CODE-010）
  assert.equal(comboRefOf({ executorId: 'x', configId: 'a/b', model: 'm' }), 'x/a%2Fb/m/')
  assert.notEqual(comboRefOf(base), comboRefOf({ ...base, model: 'claude-opus-4-1' }))
  assert.notEqual(comboRefOf(base), comboRefOf({ ...base, effort: 'low' }))
  assert.notEqual(comboRefOf(base), comboRefOf({ ...base, configId: 'api-key' }))
  // 缺省段是空段（不是 '-' 字面量），保证段数稳定且与「值就叫 -」可区分（F002-CODE-010）
  assert.equal(comboRefOf({ executorId: 'codex', model: 'gpt-5-codex' }), 'codex//gpt-5-codex/')
})

test('AC-012：显示名为「adapter · 模型 · 深度」，缺省段省略而不是显示「默认」', () => {
  assert.equal(
    comboLabelOf(base, { adapter: 'Claude Code' }),
    'Claude Code · claude-sonnet-4-5-20250929 · high',
  )
  const noEffort = comboLabelOf({ ...base, effort: undefined }, { adapter: 'Claude Code' })
  assert.equal(noEffort, 'Claude Code · claude-sonnet-4-5-20250929')
  assert.ok(!noEffort.includes('默认'), '缺省深度不得显示「默认」')
  const singleConfig = comboLabelOf(base, { adapter: 'Claude Code' })
  assert.ok(!singleConfig.includes('cli-login'), '只有一套接入方式时不出现配置段')
  assert.equal(
    comboLabelOf(base, { adapter: 'Claude Code', config: 'API key' }),
    'Claude Code · API key · claude-sonnet-4-5-20250929 · high',
    '多套接入方式时才出现配置段',
  )
})

test('AC-012：模型名原样使用 CLI 报告的 id，不美化', () => {
  const label = comboLabelOf(
    { executorId: 'codex', model: 'gpt-5.1-codex-max' },
    { adapter: 'Codex' },
  )
  assert.ok(label.endsWith('gpt-5.1-codex-max'))
  assert.equal(label.split(' · ').length, 2)
})

test('AC-012：combo_label 在派工那一刻固化，配置删除后历史名不变', () => {
  const live = new Map<string, string>([['cli-login', 'Claude Code']])
  const frozen = freezeCombo(base, { adapter: live.get(base.configId ?? '') ?? 'Claude Code' })
  assert.equal(frozen.comboRef, comboRefOf(base))
  live.delete('cli-login')
  assert.equal(frozen.comboLabel, 'Claude Code · claude-sonnet-4-5-20250929 · high')
  assert.deepEqual(JSON.parse(JSON.stringify(frozen)), frozen)
})

test('AC-012：选中已删除的配置时以结构化原因拒绝，不静默回退', () => {
  assert.equal(validateComboSelection(base, ['cli-login', 'api-key']), undefined)
  const error = validateComboSelection(base, ['api-key'])
  assert.ok(error, '配置已删除必须拒绝')
  assert.match(error.message, /配置已删除/u)
  assert.equal(error.code, 'config_deleted')
  assert.ok(!error.message.includes('api-key'), '不得静默回退到其它配置')
  assert.equal(validateComboSelection({ executorId: 'codex', model: 'x' }, []), undefined, '无配置段时无需校验')
})

/**
 * F002-CODE-010（检视 Round 1）：`combo_ref` 用裸 `/` 拼接且不转义各段，
 * 段内含 `/` 时不同组合会派生出**同一个** ref —— RoomRoutingPreference 按 ref 做
 * 相等判断，撞了就是「路由偏好静默失配」（CLAUDE.md 静默失效清单 8）的另一种形态。
 */
test('AC-012 / F002-CODE-010：段内含分隔符时，不同组合不得派生出同一个 combo_ref', () => {
  // 经典歧义对：把 '/' 在 configId 与 model 之间挪一位，裸拼接会得到同一个字符串
  const left = comboRefOf({ executorId: 'x', configId: 'a', model: 'b/c', effort: 'high' })
  const right = comboRefOf({ executorId: 'x', configId: 'a/b', model: 'c', effort: 'high' })
  assert.notEqual(left, right, '段内 / 必须转义，否则不同组合会共用一个路由标识')

  // 占位符歧义：模型 id 恰好是占位符字面量时，不得与「该段缺省」撞上
  assert.notEqual(
    comboRefOf({ executorId: 'x', model: 'm', effort: '-' }),
    comboRefOf({ executorId: 'x', model: 'm' }),
    '「深度就叫 -」与「没有深度」必须可区分',
  )
  assert.notEqual(
    comboRefOf({ executorId: 'x', configId: '-', model: 'm' }),
    comboRefOf({ executorId: 'x', model: 'm' }),
    '「配置就叫 -」与「没有配置」必须可区分',
  )

  // 仍然是确定性纯函数：同输入恒等，Unicode 与空格不丢信息
  const unicode: ComboInput = { executorId: 'x', configId: '配置 一', model: '模型/二', effort: '深 度' }
  assert.equal(comboRefOf(unicode), comboRefOf({ ...unicode }))
  assert.notEqual(comboRefOf(unicode), comboRefOf({ ...unicode, effort: '深度' }))
})

/**
 * F002-CODE-017（检视 Round 2，来源 spec-drift）：010 改了 `combo_ref` 的字符串形态，
 * 但 design §4 还写着旧的裸斜杠 + `-` 占位。契约文档与实现不同源时，下游（F003 的路由
 * 偏好）会照文档实现，撞上的是**静默失配**——正是 combo_ref 存在的理由被推翻。
 *
 * 这条用例把设计稿里的示例表当作门禁：文档改了实现没跟上、或实现改了文档没跟上，都红。
 */
test('AC-012 / F002-CODE-017：design 的 combo_ref 示例必须与 comboRefOf 的实际输出一致', (t) => {
  const designUrl = new URL('../../../docs/features/0.1/F002-executor-adapters-and-takeover/design.md', import.meta.url)
  if (!existsSync(designUrl)) {
    t.skip('公开仓裁剪了 docs/features/，跳过文档示例表比对')
    return
  }
  const design = readFileSync(designUrl, 'utf8')
  const block = /<!-- combo-ref-examples:start[\s\S]*?-->([\s\S]*?)<!-- combo-ref-examples:end -->/u.exec(design)
  assert.ok(block, 'design 里必须有被门禁锁定的 combo_ref 示例表（标记块不得删）')

  const cell = (value: string): string | undefined => {
    const text = value.trim().replace(/^`|`$/gu, '')
    return text === '（无）' ? undefined : text
  }
  const rows = (block[1] ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('|') && !line.includes('---') && !line.includes('combo_ref'))
    .map(line => line.split('|').slice(1, -1))

  assert.ok(rows.length >= 4, `示例表至少要覆盖「全字段 / 缺省段 / 段内分隔符 / 值就叫 -」四种，实收 ${String(rows.length)} 行`)
  for (const row of rows) {
    const [executorId, configId, model, effort, expected] = row
    const input: ComboInput = {
      executorId: cell(executorId ?? '') ?? '',
      ...(cell(configId ?? '') === undefined ? {} : { configId: cell(configId ?? '') as string }),
      model: cell(model ?? '') ?? '',
      ...(cell(effort ?? '') === undefined ? {} : { effort: cell(effort ?? '') as string }),
    }
    assert.equal(comboRefOf(input), cell(expected ?? ''), `design 示例与实现不一致：${JSON.stringify(input)}`)
  }
})

test('F008 D1：模型段是 CLI_DEFAULT_MODEL 时展示名写「当前默认模型：<名>」，读不到兜底「当前默认模型（未读到）」；ref 不受名字影响', async () => {
  const { CLI_DEFAULT_MODEL, freezeCombo } = await import('../src/index.ts')
  const input = { executorId: 'zcode', model: CLI_DEFAULT_MODEL, effort: 'max' }
  const a = freezeCombo(input, { adapter: 'zcode', cliDefaultModel: 'GLM-5.2' })
  const b = freezeCombo(input, { adapter: 'zcode', cliDefaultModel: 'GLM-4.7' })
  assert.equal(a.comboLabel, 'zcode · 当前默认模型：GLM-5.2 · max')
  assert.equal(freezeCombo(input, { adapter: 'zcode' }).comboLabel, 'zcode · 当前默认模型（未读到） · max')
  assert.equal(a.comboRef, b.comboRef, '名字只进展示名、不进 ref（#8）')
  assert.equal(CLI_DEFAULT_MODEL, 'default', '落盘后永远不能改')
})

test('F041 UX-001 / UX-003：dsh 原生组合显示名「dsh · <provider> · <模型> [· <深度>]」——provider 与模型分段，模型 id 自带的 / 留在模型里；标识不变', () => {
  const input = { executorId: 'dsh-native', model: 'deepseek-official/deepseek-v4-pro', effort: 'high' }
  assert.equal(comboLabelOf(input, { adapter: 'dsh' }), 'dsh · deepseek-official · deepseek-v4-pro · high')
  assert.equal(comboLabelOf({ executorId: 'dsh-native', model: 'openrouter/qwen/qwen3' }, { adapter: 'dsh' }), 'dsh · openrouter · qwen/qwen3')
  assert.equal(freezeCombo(input, { adapter: 'dsh' }).comboRef, 'dsh-native//deepseek-official%2Fdeepseek-v4-pro/high', '只改展示名，不改标识（#8）')
  assert.equal(comboLabelOf({ executorId: 'opencode', model: 'anthropic/claude' }, { adapter: 'OpenCode' }), 'OpenCode · anthropic/claude', '别的执行器不受影响')
})
