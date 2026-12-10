/**
 * BUG-20260929011 — agent 作用域取宿主那份 dsh-scope：从 dsh 进程入口经 `dsh-agent` 解析；解析不到退回自带副本并给原因。
 * 真实宿主上的效果（两位成员重启后都能接管）由 e2e `restart-takeover-multi.spec.ts` 覆盖。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as bundled from '@deepseek-ai/dsh-scope'

import { resolveHostScope } from '../src/host-scope.ts'

/** 搭一个最小宿主：入口脚本 + node_modules 里的 dsh-agent 与（它所依赖的）dsh-scope。 */
function fakeHost(): string {
  const root = mkdtempSync(join(tmpdir(), 'orkest-host-scope-'))
  const pkg = (name: string, files: Record<string, string>): void => {
    const dir = join(root, 'node_modules', '@deepseek-ai', name)
    mkdirSync(dir, { recursive: true })
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
  }
  pkg('dsh-agent', { 'package.json': JSON.stringify({ name: '@deepseek-ai/dsh-agent', type: 'module', exports: { './package.json': './package.json' } }) })
  pkg('dsh-scope', {
    'package.json': JSON.stringify({ name: '@deepseek-ai/dsh-scope', type: 'module', exports: { '.': { default: './index.js' } } }),
    'index.js': 'export const marker = "host"\nexport function createScope() { return { ctx: {}, dispose: async () => {} } }\nexport function scopeOf() { return undefined }\n',
  })
  const entry = join(root, 'bin.js')
  writeFileSync(entry, '')
  return entry
}

test('BUG-20260929011：从 dsh 进程入口经 dsh-agent 解析到宿主那份 dsh-scope，而不是自带副本', () => {
  const resolved = resolveHostScope(fakeHost())
  assert.equal(resolved.source, 'host', resolved.detail)
  assert.equal((resolved.module as unknown as { marker?: string }).marker, 'host', '用的是宿主包树里那份')
  assert.notEqual(resolved.module.createScope, bundled.createScope)
  assert.match(resolved.detail, /node_modules\/@deepseek-ai\/dsh-scope\/index\.js$/u)
})

test('BUG-20260929011：解析不到宿主（入口未知、入口旁没有 dsh-agent）→ 退回自带副本并给出原因，不静默', () => {
  const none = resolveHostScope(undefined)
  assert.deepEqual([none.source, none.module.createScope === bundled.createScope], ['bundled', true])
  assert.match(none.detail, /入口未知/u)
  const lonely = join(mkdtempSync(join(tmpdir(), 'orkest-host-scope-')), 'bin.js')
  writeFileSync(lonely, '')
  const missing = resolveHostScope(lonely)
  assert.equal(missing.source, 'bundled')
  assert.match(missing.detail, /dsh-agent/u, '原因要指出缺的是哪一环')
})
