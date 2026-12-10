/**
 * F014 T017（spec FR-012；design §1「承接事实结构化」）——OpenCode 的生效审批面以结构化事实给运行时工作面（原因文本照旧）：
 * 注入的规则逐条列出、本机放行且 Orkest 未注入的权限项（1.x，agent list 实测）、「成员不加载用户插件」的说明（两个大版本各一句）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { summarizeApprovals, v2Approvals } from '../src/index.ts'
import type { ListedAgent } from '../src/permission-config.ts'

const rule = (permission: string, action: string, pattern = '*') => ({ permission, action, pattern })
const agent = (name: string, rules: ReturnType<typeof rule>[], mode = 'primary'): ListedAgent => ({ name, mode, rules })

test('1.x：注入规则逐条、本机放行项单列、注明 --pure 不加载用户插件', () => {
  const table = [agent('build', [rule('*', 'allow'), rule('bash', 'ask'), rule('edit', 'ask'), rule('task', 'deny'), rule('external_directory', 'allow')])]
  const s = summarizeApprovals(table)
  assert.ok(s.surface !== undefined)
  assert.ok(s.surface.injected.includes('bash = ask'))
  assert.ok(s.surface.injected.includes('task = deny'))
  assert.deepEqual(s.surface.locallyAllowed, ['其余未单列的权限（*）', 'external_directory'])
  assert.match(s.surface.note ?? '', /--pure/)
})

test('2.x：注入规则逐条、不计算本机放行项、注明有插件即不可用', () => {
  const s = v2Approvals({ injected: ['build', 'plan'] } as never)
  assert.ok(s.surface !== undefined)
  assert.deepEqual(s.surface.injected, ['bash = ask', 'edit = ask', 'webfetch = ask', 'orkest_* = ask', 'task = deny'])
  assert.equal(s.surface.locallyAllowed, undefined)
  assert.match(s.surface.note ?? '', /插件/)
})
