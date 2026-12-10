/**
 * Typert protocol 类型镜像的同步（F003 T033 发现）。
 *
 * `packages/typert-protocol-types` 是 `@deepseek-ai/dsh-typert-protocol` 的构建期类型镜像（生成器只认工作区
 * 里登记的 protocol 包为 `@Remote` 的来源，T041）。它的 `lib/types/*.d.ts` 在 gitignore 的 `lib/` 下——
 * 干净检出里不存在，生成器与 check:claims 都会失败。这里在构建前从**已安装的真包**逐字节复制声明，
 * 并要求真包版本与镜像 package.json 声明的版本一致：不一致当场报错，不静默拿错版本的类型生成。
 *
 * 用法：`node build/typert-protocol-mirror.mjs`（镜像包的 `scripts.build`），或由 `build/typert.ts` 在生成前调用。
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * @param {string} repoRoot - 仓库根（含 node_modules 与 packages/typert-protocol-types）。
 * @returns {string[]} 复制的声明文件名。
 */
export function syncProtocolMirror(repoRoot) {
  const real = join(repoRoot, 'node_modules', '@deepseek-ai', 'dsh-typert-protocol')
  const mirror = join(repoRoot, 'packages', 'typert-protocol-types')
  const realVersion = JSON.parse(readFileSync(join(real, 'package.json'), 'utf8')).version
  const mirrorVersion = JSON.parse(readFileSync(join(mirror, 'package.json'), 'utf8')).version
  if (realVersion !== mirrorVersion) {
    throw new Error(`typert protocol 镜像版本 ${mirrorVersion} 与已安装的 @deepseek-ai/dsh-typert-protocol ${realVersion} 不一致：先同步镜像 package.json 的版本`)
  }
  const from = join(real, 'lib', 'types')
  const to = join(mirror, 'lib', 'types')
  mkdirSync(to, { recursive: true })
  const copied = readdirSync(from).filter(name => name.endsWith('.d.ts'))
  for (const name of copied) copyFileSync(join(from, name), join(to, name))
  return copied
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncProtocolMirror(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
}
