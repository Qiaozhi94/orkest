/**
 * F007 FR-002 / AC-001 —— 插件结构断言（CLAUDE.md 静默失效清单第 1、5 条）：不导入 `child_process`；
 * 只 value-import 允许清单（contracts、executor-acp、host-tools-stub、cli-detection）；不从插件 runner-local 取任何值（F033 D-015）；
 * 插件行齐全；适配器与 executor-shared 的冻结接口结构一致（编译期）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import type { ExecutorAdapter as SharedAdapter, ExecutorSession as SharedSession } from '../../executor-shared/src/types.ts'
import * as plugin from '../src/index.ts'
import type { AcpSession } from '@qiaozhi/orkest-executor-acp'
import { FakeRunner } from './support/fake-runner.ts'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
// F040-CODE-014：递归（v1/ / v2/ / effort/ 子目录同样受约束）。
const files = readdirSync(SRC, { recursive: true }).map(String).filter(f => f.endsWith('.ts')).map(f => ({ name: f, text: readFileSync(`${SRC}${f}`, 'utf8') }))
// F033 D-015：检测纯函数迁到库包 cli-detection，原来「从 runner-local 取三个纯函数」的例外（RUNNER_ALLOWED）撤销。
// F040-CODE-014：深度目录的自有 domain（effort/store.ts）用 dsh 的存储域定义与 zod schema——宿主库与校验库，不是别的插件。
const ALLOWED = new Set(['@qiaozhi/orkest-contracts', '@qiaozhi/orkest-executor-acp', '@qiaozhi/orkest-host-tools-stub', '@qiaozhi/orkest-cli-detection', '@deepseek-ai/dsh-storage-domain', 'zod', '@deepseek-ai/schemastery'])  // F013 T010：行配置 schema（dsh 的纯库，非插件）

test('F040 T006：全源码（含子目录）不调用 `opencode service *`（共享后台服务归用户，Orkest 不启停、不查询）', () => {
  const all = readdirSync(SRC, { recursive: true }).map(String).filter(f => f.endsWith('.ts'))
  assert.ok(all.some(f => f.includes('/')), '递归读到子目录')
  for (const f of all) assert.ok(!/['"]service['"]/u.test(readFileSync(`${SRC}${f}`, 'utf8')), `${f} 出现了 service 子命令`)
})

test('不导入 child_process（进程一律经 orkestRunner）', () => {
  for (const f of files) assert.ok(!/(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?child_process['"]/u.test(f.text), `${f.name} 导入了 child_process`)
})

test('value-import 只在允许清单内；不从插件 runner-local 取任何值（F033 D-015）', () => {
  // 抓一切说明符（import / export … from、import * as、默认导入、动态 import），只排除 `import type`（F007-CODE-012）。
  const statement = /^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/gmu
  for (const f of files) {
    const specs: { typeOnly: boolean; clause: string; spec: string }[] = []
    for (const m of f.text.matchAll(statement)) specs.push({ typeOnly: m[2] !== undefined, clause: m[3] ?? '', spec: m[4] ?? '' })
    for (const m of f.text.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/gu)) specs.push({ typeOnly: false, clause: '*', spec: m[1] ?? '' })
    for (const { typeOnly, clause, spec } of specs) {
      if (typeOnly || spec.startsWith('.') || spec.startsWith('node:')) continue
      // 具名导入里全部 specifier 都带 `type` 也算类型导入（如 `import { type LocalRunner } from …`）。
      const named = /^\{([^}]*)\}$/u.exec(clause.trim())
      if (named !== null && (named[1] ?? '').split(',').map(s => s.trim()).filter(Boolean).every(n => n.startsWith('type '))) continue
      assert.ok(ALLOWED.has(spec), `${f.name} value-import 了 ${spec}`)
    }
  }
})

test('插件行：name / inject（orkestRunner、orkestExecutors、storageDomain——F040 深度目录的自有 domain）/ apply', () => {
  assert.equal(plugin.name, '@qiaozhi/orkest-executor-opencode')
  assert.deepEqual([...plugin.inject], ['orkestRunner', 'orkestExecutors', 'storageDomain'])
  assert.equal(typeof plugin.apply, 'function')
})

test('F040 T008：插件行开启探测后自动读深度、深度目录落执行器自有 domain（源码结构断言：档案缺省关，只有插件行打开）', () => {
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  assert.match(source, /effortAutoRead: true/u)
  assert.match(source, /effortStore: openEffortStore\(host\.storageDomain/u)
})

test('适配器与会话按结构满足 executor-shared 的冻结接口（形状漂移在编译期变红）', () => {
  const { adapter } = plugin.createOpencodeAdapter({ runner: new FakeRunner() })
  const asShared: SharedAdapter = adapter
  const sessionShape = (s: AcpSession): SharedSession => s
  assert.equal(asShared.descriptor.protocolFamily, 'acp')
  assert.equal(typeof sessionShape, 'function')
  assert.equal('openSealed' in adapter, false, '不提供封闭执行入口（spec Q-004）')
  assert.equal(adapter.requiresRecordedWorkspace, true)
})
