/**
 * F008 FR-002 / AC-002 —— `approvals_active` 由本机放行面只读推导（不常量赋值）：
 * 放行项逐项列出；通配或「高风险自动放行 + 中风险工具全放行」为 false；配置了 PermissionRequest / PreToolUse 钩子时原因含警示，
 * 未配置时不含；项目级 `zcode.json` / `.zcode/config.json` 一并读；读不懂按无放行项处理；只读、不写文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { HOOK_WARNING, LOW_RISK_NOTE, PRE_TOOL_USE_INVISIBLE } from '../src/capabilities.ts'
import { MEDIUM_RISK_TOOLS, readApprovals, readSurface, summarizeSurfaces, userConfigPath } from '../src/settings.ts'

function home(config: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'orkest-zcode-settings-'))
  mkdirSync(join(dir, '.zcode', 'cli'), { recursive: true })
  if (config !== undefined) writeFileSync(join(dir, '.zcode', 'cli', 'config.json'), typeof config === 'string' ? config : JSON.stringify(config))
  return dir
}

const surface = (over: Partial<Parameters<typeof summarizeSurfaces>[0][number]> = {}) => ({ source: 'x', allowedTools: [], autoApproveHighRisk: false, hookEvents: [], ...over })

test('本机放行 Bash（spec 场景）：approvals_active = true，原因写明低风险不经审批且放行 Bash', () => {
  const h = home({ permission: { mode: 'build', allowedTools: ['Bash'], autoApproveHighRisk: false } })
  const s = readApprovals({ home: h })
  assert.equal(s.active, true)
  assert.ok(s.reason.includes(LOW_RISK_NOTE))
  assert.ok(s.reason.includes('本机 zcode 配置放行：Bash'))
  assert.ok(s.reason.includes(PRE_TOOL_USE_INVISIBLE))
  assert.equal(s.reason.includes(HOOK_WARNING), false)
})

test('没有放行项：true，原因只含恒定两条', () => {
  const s = readApprovals({ home: home({ permission: { allowedTools: [] } }) })
  assert.equal(s.active, true)
  assert.equal(s.reason, `${LOW_RISK_NOTE}；${PRE_TOOL_USE_INVISIBLE}`)
})

test('放行面覆盖全部会触发审批的工具 → false：通配；或高风险自动放行且中风险工具全放行', () => {
  assert.equal(summarizeSurfaces([surface({ allowedTools: ['*'] })]).active, false)
  assert.equal(summarizeSurfaces([surface({ allowedTools: [...MEDIUM_RISK_TOOLS], autoApproveHighRisk: true })]).active, false)
  // 只开高风险自动放行、中风险工具没全放：仍为 true，原因列出该项。
  const partial = summarizeSurfaces([surface({ allowedTools: ['Bash'], autoApproveHighRisk: true })])
  assert.equal(partial.active, true)
  assert.ok(partial.reason.includes('本机开启了高风险自动放行'))
  assert.match(summarizeSurfaces([surface({ allowedTools: ['*'] })]).reason, /审批实际不生效/u)
})

test('钩子：配置了 PermissionRequest 或 PreToolUse 时原因含警示；Stop 等其它钩子、或 hooks.enabled=false 时不含', () => {
  const withHook = readApprovals({ home: home({ hooks: { enabled: true, events: { Stop: [], PermissionRequest: [] } } }) })
  assert.equal(withHook.hooks, true)
  assert.ok(withHook.reason.includes(HOOK_WARNING))
  const pre = summarizeSurfaces([surface({ hookEvents: ['PreToolUse'] })])
  assert.ok(pre.reason.includes(HOOK_WARNING))
  const stopOnly = readApprovals({ home: home({ hooks: { enabled: true, events: { Stop: [] } } }) })
  assert.equal(stopOnly.hooks, false)
  assert.equal(stopOnly.reason.includes(HOOK_WARNING), false)
  const disabled = readApprovals({ home: home({ hooks: { enabled: false, events: { PermissionRequest: [] } } }) })
  assert.equal(disabled.hooks, false)
})

test('项目级配置（工作目录下 zcode.json 与 .zcode/config.json）与用户级合并', () => {
  const h = home({ permission: { allowedTools: ['Write'] } })
  const ws = mkdtempSync(join(tmpdir(), 'orkest-zcode-ws-'))
  writeFileSync(join(ws, 'zcode.json'), JSON.stringify({ permission: { allowedTools: ['Bash'] } }))
  mkdirSync(join(ws, '.zcode'))
  writeFileSync(join(ws, '.zcode', 'config.json'), JSON.stringify({ hooks: { events: ['PreToolUse'] } }))
  const s = readApprovals({ home: h, workspace: ws })
  assert.ok(s.reason.includes('本机 zcode 配置放行：Write、Bash'))
  assert.equal(s.hooks, true)
})

test('配置文件不存在 / 读不懂：不抛，按无放行项处理', () => {
  assert.equal(readSurface('/nonexistent/config.json'), undefined)
  const bad = readSurface(userConfigPath(home('{not json')))
  assert.deepEqual(bad?.allowedTools, [])
  assert.match(bad?.source ?? '', /无法解析/u)
  assert.equal(readApprovals({ home: home(undefined) }).active, true)
})

test('只读：探测前后配置文件哈希不变', () => {
  const h = home({ permission: { allowedTools: ['Bash'] }, hooks: { events: { PermissionRequest: [] } } })
  const path = userConfigPath(h)
  const before = createHash('sha256').update(readFileSync(path)).digest('hex')
  readApprovals({ home: h })
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), before)
})
