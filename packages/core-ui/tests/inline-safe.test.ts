/**
 * F035 T008（FR-005 / AC-005）：`build/client-bundle.ts` 的 `INLINE_SAFE` 与 dsh 构建纯度门禁逐字一致。
 * 上游增删可内联的契约层而我们没跟上，客户端产物要么把本该共享的模块打进去（运行期多份实例），
 * 要么被我们自己的门禁误拒——都只在构建或运行时才暴露。
 *
 * 只在 `DSH_MIRROR` 指向与 `orkest.dsh.version` 同版本的 dsh 源码检出时比对（ADR-0004 第 2 层）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { INLINE_SAFE } from '../../../build/client-bundle.ts'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const pinned = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { orkest: { dsh: { version: string } } }).orkest.dsh.version

test('INLINE_SAFE 与 dsh 源码镜像的 tsdown.client.ts 逐字一致', t => {
  const mirror = process.env.DSH_MIRROR
  const file = mirror === undefined ? undefined : join(mirror, 'packages/client/tsdown.client.ts')
  if (file === undefined || !existsSync(file)) return t.skip('DSH_MIRROR 未设为 dsh 源码检出')
  const version = (JSON.parse(readFileSync(join(mirror!, 'apps/cli/package.json'), 'utf8')) as { version: string }).version
  if (version !== pinned) return t.skip(`DSH_MIRROR 是 ${version}，不是本仓钉住的 ${pinned}`)
  const line = readFileSync(file, 'utf8').split('\n').find(l => l.startsWith('export const INLINE_SAFE = '))
  assert.ok(line !== undefined, '镜像里找不到 INLINE_SAFE')
  assert.equal(String(INLINE_SAFE), line.slice('export const INLINE_SAFE = '.length))
})
