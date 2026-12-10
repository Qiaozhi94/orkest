/**
 * F008 AC-001 / AC-009 / AC-012 / NFR-002 —— 插件结构断言（CLAUDE.md 静默失效清单第 1、5、16、17 条）：
 * - 不导入 `child_process`；载体解析不 exec；
 * - 只 value-import 库包（contracts、host-tools-stub、cli-detection），不从任何插件取值；
 * - 拉起 app-server 只在 `spawnMember` / `spawnReadOnlyProbe` 两处，`spawnMember` 必经 `withZcodeIsolation`，
 *   只读探测进程不设私有库、类型上没有通用 `request`，探测路径源码里不出现 `session/` 方法；
 * - 从不调 `session/setModel`、从不传 `toolAllowlist`；
 * - 插件行齐全；适配器与 executor-shared 的冻结接口结构一致（编译期）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import type { ExecutorAdapter as SharedAdapter, ExecutorSession as SharedSession } from '../../executor-shared/src/types.ts'
import * as plugin from '../src/index.ts'
import type { ZcodeSession } from '../src/session.ts'
import type { ZcodeReadOnlyClient } from '../src/transport.ts'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const files = readdirSync(SRC).filter(f => f.endsWith('.ts')).map(f => ({ name: f, text: readFileSync(`${SRC}${f}`, 'utf8') }))
const source = (name: string): string => files.find(f => f.name === name)?.text ?? ''
const ALLOWED = new Set(['@qiaozhi/orkest-contracts', '@qiaozhi/orkest-host-tools-stub', '@qiaozhi/orkest-cli-detection', '@deepseek-ai/schemastery'])  // F013 T010：行配置 schema（dsh 的纯库，非插件）

/** 去掉注释（`/** … *\/` 与行尾 `//`），断言只看代码。 */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`])\/\/.*$/gmu, '$1')
}

/** 某个顶层函数的函数体（到下一个顶层声明为止）。 */
function body(text: string, fn: string): string {
  const start = text.search(new RegExp(`export (?:async )?function ${fn}\\(`, 'u'))
  assert.ok(start >= 0, `找不到 ${fn}`)
  const next = text.slice(start + 1).search(/\n(?:export |function |const |interface |type |class )/u)
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next)
}

test('不导入 child_process，载体解析不 exec（静默失效第 1 条）', () => {
  for (const f of files) assert.ok(!/(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?child_process['"]/u.test(f.text), `${f.name} 导入了 child_process`)
  assert.ok(!/\bexecFile|\bexecSync|\bspawnSync|which/u.test(code(source('carrier.ts'))), 'carrier.ts 不得 exec 任何命令')
})

test('value-import 只在库包允许清单内（静默失效第 5 条）', () => {
  const statement = /^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/gmu
  for (const f of files) {
    const specs: { typeOnly: boolean; clause: string; spec: string }[] = []
    for (const m of f.text.matchAll(statement)) specs.push({ typeOnly: m[2] !== undefined, clause: m[3] ?? '', spec: m[4] ?? '' })
    for (const m of f.text.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/gu)) specs.push({ typeOnly: false, clause: '*', spec: m[1] ?? '' })
    for (const { typeOnly, clause, spec } of specs) {
      if (typeOnly || spec.startsWith('./') || spec.startsWith('node:')) continue
      const named = /^\{([^}]*)\}$/u.exec(clause.trim())
      if (named !== null && (named[1] ?? '').split(',').map(s => s.trim()).filter(Boolean).every(n => n.startsWith('type '))) continue
      assert.ok(ALLOWED.has(spec), `${f.name} value-import 了 ${spec}`)
    }
  }
})

test('拉起 app-server 只在 spawnMember / spawnReadOnlyProbe 两处；成员必经 withZcodeIsolation（静默失效第 16 条）', () => {
  // F008-CODE-011：任何名为 spawn 的调用都算（不要求后面紧跟 `{`——`runner.spawn(spec)` 这种变量传参同样是拉起）；
  // index.ts 只把 runner.spawn 包成 ZcodeSpawn 记账，单独在下面断言它不碰 app-server 参数。
  const calls = files.filter(f => f.name !== 'index.ts').map(f => ({ name: f.name, count: [...code(f.text).matchAll(/(?:\.|\b)spawn\s*\(/gu)].length })).filter(c => c.count > 0)
  assert.deepEqual(calls, [{ name: 'transport.ts', count: 2 }], 'transport.ts 里恰好两处拉起，别处没有')
  const transport = code(source('transport.ts'))
  const member = body(transport, 'spawnMember')
  const probe = body(transport, 'spawnReadOnlyProbe')
  assert.match(member, /withZcodeIsolation\(/u)
  assert.match(member, /input\.spawn\(/u)
  assert.match(probe, /input\.spawn\(/u)
  assert.ok(!/withZcodeIsolation|SESSION_DB|privateDb/u.test(probe), '只读探测进程不设私有库')
  // index.ts 只把 runner.spawn 包成 ZcodeSpawn 记账，不直接拉起 app-server。
  const indexCode = code(source('index.ts')).replace(/^export (?:type )?\{[^}]*\} from .*$/gmu, '')
  assert.ok(!/APP_SERVER_ARGS|['"]app-server['"]/u.test(indexCode))
})

test('只读探测客户端没有通用 request；探测路径源码里不出现 session/ 方法（AC-009）', () => {
  type HasRequest = 'request' extends keyof ZcodeReadOnlyClient ? true : false
  const noRequest: HasRequest = false
  assert.equal(noRequest, false)
  assert.ok(!/['"`]session\//u.test(code(source('probe.ts'))), 'probe.ts 不得出现 session/* 方法')
  assert.ok(!/['"`]session\//u.test(body(code(source('transport.ts')), 'spawnReadOnlyProbe')))
  assert.match(code(source('probe.ts')), /spawnReadOnlyProbe\(/u)
  assert.ok(!/spawnMember\(/u.test(code(source('probe.ts'))))
})

test('从不调 session/setModel、从不传 toolAllowlist / model（静默失效第 17 条，NFR-002 ①⑥）', () => {
  for (const f of files) {
    const c = code(f.text)
    assert.ok(!/['"`]session\/setModel['"`]/u.test(c), `${f.name} 出现了 session/setModel`)
    assert.ok(!/toolAllowlist/u.test(c), `${f.name} 出现了 toolAllowlist`)
  }
  // session/create 只在 bootstrap.ts 的 createSession 里发：参数字面量恒 mode build、不含 model，每次请求都由它展开。
  const creators = files.filter(f => /['"]session\/create['"]\s*,/u.test(code(f.text))).map(f => f.name)
  assert.deepEqual(creators, ['bootstrap.ts'])
  const fn = body(code(source('bootstrap.ts')), 'createSession')
  const params = /const params = \{([^}]*)\}/u.exec(fn)?.[1] ?? ''
  assert.match(params, /mode: 'build'/u)
  assert.match(params, /toolDenylist: mergeDenylist\(\)/u)
  assert.ok(!/\bmodel\b/u.test(params), 'session/create 的参数不得含 model')
  for (const m of fn.matchAll(/request\('session\/create',\s*([^,]+?),\s*timeoutMs\)/gu)) assert.match(m[1] ?? '', /^(?:params|\{ \.\.\.params, mcpServers \})$/u, `session/create 的参数只能由 params 展开：${m[1] ?? ''}`)
})

test('插件行：name / inject（orkestRunner、orkestExecutors）/ apply', () => {
  assert.equal(plugin.name, '@qiaozhi/orkest-executor-zcode')
  assert.deepEqual([...plugin.inject], ['orkestRunner', 'orkestExecutors'])
  assert.equal(typeof plugin.apply, 'function')
})

test('适配器与会话按结构满足 executor-shared 的冻结接口（形状漂移在编译期变红）', () => {
  const runner = { runtimeId: 'local', spawn: () => { throw new Error('x') }, detect: async () => { throw new Error('x') }, run: async () => { throw new Error('x') }, disposeAll: async () => undefined }
  const { adapter } = plugin.createZcodeAdapter({ runner })
  const asShared: SharedAdapter = adapter
  const sessionShape = (s: ZcodeSession): SharedSession => s
  assert.equal(asShared.descriptor.protocolFamily, 'zcode_app_server')
  assert.equal(typeof sessionShape, 'function')
  assert.equal('openSealed' in adapter, false, '不提供封闭执行入口（spec Q-004）')
})
