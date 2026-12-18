/** F056-CODE-016。固定使用 v2.0 源稿。旧实装截图不能参与像素对照或充当签署记录。 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { BaselineMeta } from './f056-visual-verifier.ts'

const renderer = fileURLToPath(new URL('../../ui/tests/v2.0/web/f056-design-candidates.mjs', import.meta.url))
const reviewedDir = fileURLToPath(new URL('./f056-visual-baselines', import.meta.url))
const readMeta = (dir: string): BaselineMeta => JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as BaselineMeta

/** 只在调用方的新目录里渲染锁定提交，不写仓库。没有独立审定时仍可定位差异，正式验收继续报缺失。 */
export function renderDesignReference(directory: string): string {
  const design = join(directory, 'design')
  execFileSync(process.execPath, [renderer, design], { stdio: ['ignore', 'pipe', 'inherit'] })
  if (!existsSync(join(reviewedDir, 'meta.json'))) return design
  const reviewed = readMeta(reviewedDir)
  if (!reviewed.designReview?.trim()) return design
  const original = readMeta(design)
  assert.equal(reviewed.manifestSha256, original.manifestSha256, '签署清单与 v2.0 原稿不符')
  for (const [id, scene] of Object.entries(original.scenarios)) {
    const signed = reviewed.scenarios[id]
    assert.equal(signed?.sha256, scene.sha256, id + ' 签署图与 v2.0 原稿不符')
    assert.equal(signed.fontFamily, scene.fontFamily, id + ' 签署字体与 v2.0 原稿不符')
  }
  // verifyVisualSuite 再核对签署文件的实际内容摘要、尺寸和审定记录。
  return reviewedDir
}
