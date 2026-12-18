/**
 * 只导入独立定稿包。参数是定稿包目录、新的候选目录。禁止从待测程序生成或覆盖仓库基准。
 * meta.json 的 designReview 指向审定记录，manifestSha256 绑定完整场景、设计来源及运行环境。
 */
import { copyFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePng, sha256Hex, SIGNED_F056_REQUIRED_SCENARIOS } from './f056-visual-verifier.ts'
import type { BaselineMeta, VisualManifest } from './f056-visual-verifier.ts'

const [source, dest] = process.argv.slice(2)
if (!source || !dest) throw new Error('需要提供独立定稿包目录和全新的候选目录')
const repository = fileURLToPath(new URL('./f056-visual-baselines', import.meta.url))
if (realpathSync(source) === realpathSync(repository) || resolve(dest) === repository) throw new Error('不能以当前基准自证或覆盖基准')
const manifest = JSON.parse(readFileSync(new URL('./f056-visual-manifest.json', import.meta.url), 'utf8')) as VisualManifest
const meta = JSON.parse(readFileSync(resolve(source, 'meta.json'), 'utf8')) as BaselineMeta
if (!meta.designReview?.trim() || meta.version !== manifest.version || meta.manifestSha256 !== sha256Hex(Buffer.from(JSON.stringify(manifest)))) {
  throw new Error('缺少独立审定记录，或定稿包与交付清单不符')
}
const ids = SIGNED_F056_REQUIRED_SCENARIOS
if (ids.length !== manifest.scenarios.length || ids.some(id => !manifest.scenarios.some(s => s.id === id))) throw new Error('场景清单不完整')
for (const { id, netWidth } of manifest.scenarios) {
  const image = readFileSync(resolve(source, id + '.png'))
  const info = meta.scenarios[id]
  const png = decodePng(image)
  if (!info?.fontFamily || png.width !== netWidth || info.width !== png.width || info.height !== png.height || info.sha256 !== sha256Hex(image)) {
    throw new Error('定稿校验失败 ' + id)
  }
}
mkdirSync(dest)
for (const name of ['meta.json', ...ids.map(id => id + '.png')]) copyFileSync(resolve(source, name), resolve(dest, name))
