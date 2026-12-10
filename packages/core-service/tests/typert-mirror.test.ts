/**
 * F003 T033 发现 — Typert 生成器用的 protocol 类型镜像不能依赖 gitignore 的本地残留：
 * 干净检出里 `packages/typert-protocol-types/lib/types/*.d.ts` 不存在，生成器与 check:claims 都会失败。
 * 构建前从已安装的真包同步镜像，且版本必须与镜像 package.json 一致（不一致当场报错，不静默用错版本）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { syncProtocolMirror } from '../../../build/typert-protocol-mirror.mjs'

const REPO = new URL('../../../', import.meta.url).pathname

function fixture(mirrorVersion: string) {
  const root = mkdtempSync(join(tmpdir(), 'typert-mirror-'))
  cpSync(join(REPO, 'node_modules/@deepseek-ai/dsh-typert-protocol'), join(root, 'node_modules/@deepseek-ai/dsh-typert-protocol'), { recursive: true, dereference: true })
  const mirror = join(root, 'packages/typert-protocol-types')
  cpSync(join(REPO, 'packages/typert-protocol-types/src'), join(mirror, 'src'), { recursive: true })
  const pkg = JSON.parse(readFileSync(join(REPO, 'packages/typert-protocol-types/package.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(join(mirror, 'package.json'), JSON.stringify({ ...pkg, version: mirrorVersion }))
  return { root, mirror }
}

test('干净检出（镜像 lib 不存在）：同步后 lib/types 的声明与已安装真包逐字节一致', () => {
  const version = JSON.parse(readFileSync(join(REPO, 'node_modules/@deepseek-ai/dsh-typert-protocol/package.json'), 'utf8')).version as string
  const { root, mirror } = fixture(version)
  try {
    assert.equal(existsSync(join(mirror, 'lib/types/index.d.ts')), false)
    syncProtocolMirror(root)
    for (const f of ['index.d.ts', 'types.d.ts', 'owned-value.d.ts', 'remote-error.d.ts']) {
      assert.equal(readFileSync(join(mirror, 'lib/types', f), 'utf8'), readFileSync(join(root, 'node_modules/@deepseek-ai/dsh-typert-protocol/lib/types', f), 'utf8'), f)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('真包版本与镜像声明的版本不一致：当场报错，不拿错版本的类型生成', () => {
  const { root } = fixture('0.0.0-mismatch')
  try {
    assert.throws(() => syncProtocolMirror(root), /版本/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
