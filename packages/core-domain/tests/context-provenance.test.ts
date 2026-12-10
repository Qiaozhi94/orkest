/**
 * T039 — 压缩事实分档（spec DR-010；system-design §3.5；AC-017）。
 *
 * 不变量是「必须能区分『已记录压缩』与『无法观测』」：执行器的统一事件流能映射压缩事件 → complete；
 * 不能 → incomplete。v0.1 四个 CLI 执行器在 F002 事件词表里都没有压缩事件，一律 incomplete。
 * 判定只有这一个纯函数；F002 增加映射后只改它。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { contextProvenanceOf } from '../src/index.ts'

test('v0.1 四个 CLI 执行器都记 incomplete（无法观测压缩）', () => {
  for (const executorId of ['codex', 'claude-code', 'opencode', 'zcode']) assert.equal(contextProvenanceOf(executorId), 'incomplete', executorId)
})

test('未知执行器同样 incomplete：不能观测就不假装记录过', () => {
  assert.equal(contextProvenanceOf('something-new'), 'incomplete')
})

test('判定只有一处实现：packages/*/src 里写出 incomplete 字面量的只有 core-domain 的判定文件（及类型 / schema 声明）', () => {
  const root = new URL('../../', import.meta.url).pathname
  const hits: string[] = []
  for (const pkg of readdirSync(root)) {
    // F016：Evidence 插件的 'incomplete' 是命令核对结论（另一套词表），不在这条约束的范围内。
    if (pkg === 'evidence') continue
    const src = join(root, pkg, 'src')
    try { if (!statSync(src).isDirectory()) continue } catch { continue }
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (p.endsWith('.ts') && /'incomplete'/.test(readFileSync(p, 'utf8'))) hits.push(p.slice(root.length))
      }
    }
    walk(src)
  }
  assert.deepEqual(hits.sort(), ['core-domain/src/context-provenance.ts', 'core-domain/src/model.ts', 'core-storage/src/schema.ts'])
})
