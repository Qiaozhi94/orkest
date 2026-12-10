/**
 * BUG-20261130002 —— 经明文 http 的 tailnet / 局域网地址打开（非安全上下文）时浏览器不提供 `crypto.randomUUID`，
 * 新建页渲染即调用它，`main` 座位崩溃、整片空白。浏览器侧的 id 一律经 `random-id.ts` 的 `randomId()`：
 * 有 `randomUUID` 用它，没有就用 `getRandomValues`（非安全上下文同样提供）拼 v4。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { randomId } from '../src/client/random-id.ts'

const PACKAGES = fileURLToPath(new URL('../../', import.meta.url))
const HELPER = join('core-ui', 'src', 'client', 'random-id.ts')
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

function withCrypto<T>(value: unknown, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { value, configurable: true, writable: true })
  try { return run() } finally { if (original !== undefined) Object.defineProperty(globalThis, 'crypto', original) }
}

test('非安全上下文（没有 randomUUID）：randomId 用 getRandomValues 生成 v4 UUID，不抛错、不重复', () => {
  const real = globalThis.crypto
  const ids = withCrypto({ getRandomValues: <T extends ArrayBufferView<ArrayBuffer>>(a: T): T => real.getRandomValues(a) }, () => Array.from({ length: 2000 }, () => randomId()))
  for (const id of ids) assert.match(id, V4)
  assert.equal(new Set(ids).size, ids.length)
})

test('安全上下文：randomId 直接用 crypto.randomUUID', () => {
  const ids = withCrypto({ randomUUID: () => '11111111-2222-4333-8444-555555555555', getRandomValues: () => { throw new Error('不应调用') } }, () => randomId())
  assert.equal(ids, '11111111-2222-4333-8444-555555555555')
})

function clientSources(): string[] {
  const out: string[] = []
  for (const pkg of readdirSync(PACKAGES)) {
    const dir = join(PACKAGES, pkg, 'src', 'client')
    let files: string[]
    try { files = (readdirSync(dir, { recursive: true }) as string[]).map(String) } catch { continue }
    for (const f of files) if (/\.(?:ts|tsx)$/u.test(f)) out.push(join(dir, f))
  }
  return out
}

test('结构：各插件浏览器侧源码（packages/*/src/client）不得直接调用 crypto.randomUUID()，经 randomId 或可选调用兜底', () => {
  const offenders: string[] = []
  for (const file of clientSources()) {
    const rel = relative(PACKAGES, file)
    if (rel === HELPER) continue
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      // 允许 `crypto?.randomUUID?.()` 这类可选调用（evidence 的 requestIdOf 已自带兜底）；禁止不带 `?.(` 的直接调用。
      if (/randomUUID\s*\(/u.test(line) && !/randomUUID\?\.\(/u.test(line)) offenders.push(`${rel}:${String(i + 1)}`)
    })
  }
  assert.deepEqual(offenders, [], `直接调用 crypto.randomUUID（非安全上下文下不存在）：\n${offenders.join('\n')}`)
})
