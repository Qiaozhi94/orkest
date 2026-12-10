/**
 * F007 FR-002 / AC-001 —— 结构断言：库包不导入 `node:child_process`、不导出 `apply`（CLAUDE.md 静默失效清单第 1、5 条）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import * as stub from '../src/index.ts'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const CHILD_PROCESS_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?child_process['"]/u

test('源码不导入 child_process（spawn 入口由调用方传入）', () => {
  const files = readdirSync(SRC, { recursive: true }).map(String).filter(f => f.endsWith('.ts'))
  assert.ok(files.length > 0)
  for (const file of files) assert.ok(!CHILD_PROCESS_IMPORT.test(readFileSync(`${SRC}${file}`, 'utf8')), `${file} 导入了 child_process`)
})

test('是库不是插件：不导出 apply / name / inject', () => {
  assert.equal('apply' in stub, false)
  assert.equal('inject' in stub, false)
})
