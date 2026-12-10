/**
 * F040 T022 / UX-003 / AC-011 —— 执行器装了但不可用（版本 / 隔离 / 未登录）、又没有任何组合时，组合菜单里给它一组、
 * 只有一行置灰的原因（去掉分类前缀）；没装（missing_binary）、在线、状态未知的不给；已有组合的照旧按组合呈现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ComboOption } from '@qiaozhi/orkest-core-service/types'

import { pickerTreeOf, unavailableReasonOf } from '../src/client/views/combo-picker/combo-picker-model.ts'
import type { PickerExecutor } from '../src/client/views/combo-picker/combo-picker-model.ts'

const combo: ComboOption = { comboRef: 'c:codex/g6', comboLabel: 'Codex · g6', executorId: 'codex', model: 'g6' }

test('F040 T022：OpenCode 版本 / 隔离不可用 → 组标题 + 一行原因；没装的不列', () => {
  const executors: PickerExecutor[] = [
    { executorId: 'codex', displayName: 'Codex', online: true },
    { executorId: 'opencode', displayName: 'OpenCode', online: false, reason: 'protocol：OpenCode 2.x 隔离预检不通过，拒绝拉起成员：OpenCode 2.x 下用户配置文件 ~/.config/opencode/opencode.jsonc 声明了插件（plugin），无法保证排除' },
    { executorId: 'zcode', displayName: 'zcode', online: false, reason: 'missing_binary：zcode 的 CLI 不可用' },
    { executorId: 'claude-code', displayName: 'Claude Code', online: false, stateUnknown: true, reason: '状态未知：探测超时' },
  ]
  const tree = pickerTreeOf([{ id: combo.comboRef, combo }], executors)
  assert.deepEqual(tree.groups.map(g => [g.executorId, g.unavailable]), [
    ['codex', undefined],
    ['opencode', 'OpenCode 2.x 隔离预检不通过，拒绝拉起成员：OpenCode 2.x 下用户配置文件 ~/.config/opencode/opencode.jsonc 声明了插件（plugin），无法保证排除'],
  ])
  assert.equal(tree.groups[1]?.heading, 'OpenCode')
  assert.deepEqual(tree.groups[1]?.models, [])
})

test('F040 T022：新建页的执行器事实（state = offline）同样认；版本不支持的原因原样可读', () => {
  const fromStartOptions = { executorId: 'opencode', displayName: 'OpenCode', state: 'offline', reason: 'incompatible_version：不支持的 OpenCode 版本 1.18.30：低于 1.x 的已验证下限 1.18.34（隔离前提未在该版本验证），拒绝启动' } as unknown as PickerExecutor
  assert.equal(unavailableReasonOf(fromStartOptions), '不支持的 OpenCode 版本 1.18.30：低于 1.x 的已验证下限 1.18.34（隔离前提未在该版本验证），拒绝启动')
  assert.equal(unavailableReasonOf({ executorId: 'x', displayName: 'X', online: true }), undefined)
})

test('F040 T029 / AC-016：执行器带 userMcpNote → 该组标题下一行说明（不阻塞：组合照常可选）；不带的组没有', () => {
  const oc: ComboOption = { comboRef: 'c:opencode/m', comboLabel: 'OpenCode · m', executorId: 'opencode', model: 'm' }
  const executors: PickerExecutor[] = [
    { executorId: 'codex', displayName: 'Codex', online: true },
    { executorId: 'opencode', displayName: 'OpenCode', online: true, userMcpNote: 'OpenCode 2.x 成员关闭了 Code Mode，用户 MCP 不可用' },
  ]
  const tree = pickerTreeOf([{ id: combo.comboRef, combo }, { id: oc.comboRef, combo: oc }], executors)
  const group = tree.groups.find(g => g.executorId === 'opencode')
  assert.equal(group?.note, 'OpenCode 2.x 成员关闭了 Code Mode，用户 MCP 不可用')
  assert.equal(group?.models[0]?.disabled, false, '不阻塞派工')
  assert.equal(tree.groups.find(g => g.executorId === 'codex')?.note, undefined)
})
