/**
 * F007 FR-001 / FR-002 / AC-001 / SC-002 —— 协议层结构断言（CLAUDE.md 静默失效清单第 1、5 条）：
 * 不导入 `child_process`、源码不含任何 agent 名、不 import 任何插件（只依赖无 `apply` 的库与 SDK）、不导出 `apply`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import * as acp from '../src/index.ts'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const files = readdirSync(SRC).filter(f => f.endsWith('.ts')).map(f => ({ name: f, text: readFileSync(`${SRC}${f}`, 'utf8') }))
const ALLOWED_IMPORTS = new Set(['@agentclientprotocol/sdk', '@qiaozhi/orkest-contracts', '@qiaozhi/orkest-host-tools-stub'])

test('不导入 child_process（进程由调用方传入）', () => {
  assert.ok(files.length > 0)
  for (const f of files) assert.ok(!/(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?child_process['"]/u.test(f.text), `${f.name} 导入了 child_process`)
})

test('协议层源码不含任何 agent 名（第二个 ACP agent 只加档案与插件，SC-002）', () => {
  for (const f of files) {
    const code = f.text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '')
    for (const name of ['opencode', 'zcode', 'claude', 'codex', 'gemini']) assert.ok(!new RegExp(name, 'iu').test(code), `${f.name} 出现了 agent 名 ${name}`)
  }
})

test('只 import 允许清单里的包（不 import 任何插件）', () => {
  for (const f of files) {
    for (const match of f.text.matchAll(/from\s+['"]([^'"]+)['"]/gu)) {
      const spec = match[1] ?? ''
      if (spec.startsWith('./') || spec.startsWith('node:')) continue
      assert.ok(ALLOWED_IMPORTS.has(spec), `${f.name} import 了 ${spec}`)
    }
  }
})

test('是库不是插件：不导出 apply / inject', () => {
  assert.equal('apply' in acp, false)
  assert.equal('inject' in acp, false)
})
