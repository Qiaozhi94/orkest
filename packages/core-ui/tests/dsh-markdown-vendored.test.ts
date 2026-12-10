/**
 * F042-CODE-001：Markdown 安全预处理照搬的两份 dsh 语法扩展（`src/client/views/project/dsh-markdown/`）必须与钉住的 dsh（F052 起 0.2.2-rc.5）逐字一致。
 * 差一个字就是解析器差异——dsh 渲染出图片而预处理没看见（远程图片照发请求）。
 *
 * - 总是检查：首行之下的正文与照搬时 dsh 源文件的 sha256 相同（防本地误改；两份扩展 0.2.1-alpha.1 → 0.2.2-rc.5 逐字未变，sha256 沿用）；
 * - `DSH_MIRROR` 指向与 `orkest.dsh.version` 同版本的 dsh 源码检出时，再与镜像逐字比对，并核对镜像 `parse.ts` 的扩展清单没变
 *   （升 dsh 时这里会红：重新照搬并更新 sha256 与首行版本）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const pinned = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { orkest: { dsh: { version: string } } }).orkest.dsh.version
const vendoredDir = join(repoRoot, 'packages/core-ui/src/client/views/project/dsh-markdown')
const upstreamDir = 'packages/client/ui-primitives/src/markdown'

const VENDORED = [
  { file: 'math-compatibility.ts', upstream: 'mathCompatibility.ts', sha256: '5f8cec86fd613fd2f67510e22b0a9d661f4173b3d49fb13fef71b25f4abb652b' },
  { file: 'cjk-friendly-strong.ts', upstream: 'cjkFriendlyStrong.ts', sha256: 'bc4adf3183f7d0feea17e3a176e7c4b1db5bdddc29e7fc87261f627ff8a39b53' },
] as const

/** 首行是来源说明，其下是照搬的原文。 */
function split(file: string): { header: string; body: string } {
  const text = readFileSync(join(vendoredDir, file), 'utf8')
  const nl = text.indexOf('\n')
  return { header: text.slice(0, nl), body: text.slice(nl + 1) }
}

test('照搬的 dsh 语法扩展：首行写明来源与版本，其下与钉住版本的 dsh 源文件逐字相同（sha256）', () => {
  assert.equal(pinned, '0.2.2-rc.5', '升 dsh 版本时须重新照搬这两份扩展并更新本测试')
  for (const v of VENDORED) {
    const { header, body } = split(v.file)
    assert.match(header, new RegExp(`^// 照搬自 dsh ${pinned.replace(/\./gu, '\\.')}.*${upstreamDir}/${v.upstream}`, 'u'), v.file)
    assert.equal(createHash('sha256').update(body).digest('hex'), v.sha256, `${v.file} 被改过`)
  }
})

test('照搬的 dsh 语法扩展与 DSH_MIRROR 逐字一致；镜像 parseGfmWithMath / parseGfm 的扩展清单没变', t => {
  const mirror = process.env.DSH_MIRROR
  if (mirror === undefined || !existsSync(join(mirror, upstreamDir))) return t.skip('DSH_MIRROR 未设为 dsh 源码检出')
  const version = (JSON.parse(readFileSync(join(mirror, 'apps/cli/package.json'), 'utf8')) as { version: string }).version
  if (version !== pinned) return t.skip(`DSH_MIRROR 是 ${version}，不是本仓钉住的 ${pinned}`)
  for (const v of VENDORED) assert.equal(split(v.file).body, readFileSync(join(mirror, upstreamDir, v.upstream), 'utf8'), v.file)
  const parse = readFileSync(join(mirror, upstreamDir, 'parse.ts'), 'utf8')
  // 0.2.2 起：gfm 关掉单个 `~` 删除线（`gfmOptions = { singleTilde: false }`，预处理照用）；mdast 侧多了 `windowsPathDestinations()`，
  // 它只改写链接 / 图片 / 定义节点的 `url`、不增删节点，预处理只看节点类型与位置，故不照搬。
  assert.match(parse, /const gfmOptions = \{ singleTilde: false \}\n/u)
  assert.match(parse, /extensions: \[gfm\(gfmOptions\), cjkFriendlyStrong\(\), mathCompatibility\(\), math\(\)\],\n\s*mdastExtensions: \[gfmFromMarkdown\(\), mathFromMarkdown\(\), windowsPathDestinations\(\)\],/u)
  assert.match(parse, /extensions: \[gfm\(gfmOptions\), cjkFriendlyStrong\(\)\],\n\s*mdastExtensions: \[gfmFromMarkdown\(\), windowsPathDestinations\(\)\],/u)
})
