/**
 * F042 [TEST] T903（`US-003`，`AC-007` / `AC-008`）—— 安全的 Markdown 预览与文件树「显示隐藏」（验收轨，先于 T014 / T015 立红灯）。
 *
 * 只依据 spec FR-007 / FR-008、design §6 与公开 Remote `orkestProjects/*`，不读产品实现。
 * 真机 e2e，`ORKEST_E2E=1` 才跑；起 dsh 一律隔离（`DSH_HOME=$(mktemp -d)`、独立 `ORKEST_E2E_PROFILE`，见 e2e/README.md）。
 *
 * 「无外部请求」以浏览器网络请求断言（tasks T014 的检视提示：不能只看 DOM 里没有 `<img>`）：打开预览前开始记录页面发出的全部请求，
 * 发往非本实例来源的一律拦下并记一笔；另记 URL 里带夹具图片文件名（`f042-…`）的请求，不论来源。
 *
 * ## 锚点契约（给实现轨；本文件用到的全部 `data-*`）
 *
 * 沿用：`[data-project-pick]`、`[data-project-name]`、`[data-tree]` / `[data-tree-path="<相对路径>"]`、`[data-file-preview]` /
 * `[data-file-preview-body]`（预览与正文）。
 *
 * F042 新增：
 * - `[data-tree-show-hidden]`：文件树工具栏的「显示隐藏」开关（FR-008）；点击切换。缺省关：不列 `node_modules` 与 `.` 开头的目录；
 *   `.git` 开与关都不列。
 *
 * 图片占位不另设锚点：design §6 是在交给 dsh `MarkdownText` 之前把图片语法换成文本「图片：<替代文字>」，占位只是正文里的文字，
 * 本文件按这段文字断言。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import { createProjectDirect, openProjects, pickProject } from './support/project-f042.ts'
import { dshParseWithMath, riskyNodes } from '../packages/core-ui/tests/dsh-markdown-support.ts'

const env = useEnv()
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orkest-f042-preview-')))
after(() => { rmSync(root, { recursive: true, force: true }) })

const docs = path.join(root, 'docs-proj')
const hidden = path.join(root, 'hidden-proj')
/** 带空格的本地图片目录：CommonMark 不认 `![x](/a b/c.png)` 是图片，dsh 的 `recoverLocalImages` 会把它恢复成图片（AC-007）。 */
const localPics = path.join(root, 'my pics')

/**
 * 本地图片夹具。F042-CODE-003：图片写法必须**单独成段**——dsh `recoverLocalImages` 只恢复「整段只有这一个文本节点」的段落，
 * 前面带文字（原先的「本地图片：![…](…)」）它不触发，删掉预处理照样绿（空转）。下面的对照用例证明 dsh 语法确实把它解析成图片。
 */
const LOCAL_MD = [
  '# F042 本地图片',
  '',
  '本地图片：',
  '',
  `![local alt](${path.join(localPics, 'f042-local.png')})`,
  '',
  'F042-LOCAL-END',
  '',
].join('\n')

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

before(() => {
  if (SKIP !== undefined) return
  write(path.join(docs, 'remote.md'), [
    '# F042 远程图片',
    '',
    '行内图片：![inline alt](https://example.com/f042-inline.png)',
    '',
    '引用式图片：![ref alt][logo]',
    '',
    '[logo]: https://example.org/f042-ref.png',
    '',
    '<img src="http://example.net/f042-html.png" alt="html alt">',
    '',
    '行内 HTML：<span data-f042-raw="1">raw</span> 结束',
    '',
    'F042-REMOTE-END',
    '',
  ].join('\n'))
  write(path.join(localPics, 'f042-local.png'), 'not really a png\n')
  write(path.join(docs, 'local.md'), LOCAL_MD)
  write(path.join(hidden, 'README.md'), '# hidden\n')
  write(path.join(hidden, 'src', 'a.ts'), 'export const a = 1\n')
  write(path.join(hidden, '.claude', 'settings.json'), '{}\n')
  write(path.join(hidden, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
  write(path.join(hidden, '.git', 'HEAD'), 'ref: refs/heads/main\n')
})

interface Recorder { readonly external: string[]; readonly marked: string[] }

/** 从现在起记录页面请求：非本实例来源的拦下并记录；URL 带夹具图片名的另记（含同源）。 */
async function recordRequests(page: Page): Promise<Recorder> {
  const origin = new URL(page.url()).origin
  const rec: Recorder = { external: [], marked: [] }
  const skip = (u: string): boolean => u.startsWith('data:') || u.startsWith('blob:')
  page.on('request', r => {
    const u = r.url()
    if (skip(u)) return
    if (new URL(u).origin !== origin) rec.external.push(u)
    if (/f042-(?:inline|ref|html|local)/u.test(decodeURIComponent(u))) rec.marked.push(u)
  })
  await page.route(url => !skip(url.href) && url.origin !== origin, route => route.abort())
  return rec
}

let docsId: string | undefined

async function openDocs(page: Page): Promise<void> {
  if (docsId === undefined) docsId = (await createProjectDirect(page, 'f042-preview', docs)).project_id
  await openProjects(page)
  await pickProject(page, docsId, 'f042-preview')
  await page.click('[data-project-tab="files"]')
}

test('远程图片：行内、引用式、<img> 都不显示、不发外部请求，图片语法换成「图片：替代文字」占位（US-003 场景 1、FR-007）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openDocs(page)
  const rec = await recordRequests(page)
  await page.locator('[data-tree] [data-tree-path="remote.md"]').click()
  await page.locator('[data-file-preview]:has-text("F042-REMOTE-END")').waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1_500)
  assert.deepEqual(rec.external, [], '预览期间页面不得向本实例以外发请求')
  assert.deepEqual(rec.marked, [], '夹具里的图片一张都不得请求')
  assert.equal(await page.locator('[data-file-preview] img').count(), 0, '预览里不出现图片')
  const text = await page.locator('[data-file-preview]').innerText()
  assert.match(text, /图片：inline alt/u, '行内图片换成占位')
  assert.match(text, /图片：ref alt/u, '引用式图片换成占位')
  assert.equal(await page.locator('[data-file-preview] [data-f042-raw]').count(), 0, '原始 HTML 节点被去掉，不渲染')
  await page.close()
})

test('本地图片写法（带空格的绝对路径，recoverLocalImages 能识别）：不显示、不发任何请求（AC-007）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openDocs(page)
  const rec = await recordRequests(page)
  await page.locator('[data-tree] [data-tree-path="local.md"]').click()
  await page.locator('[data-file-preview]:has-text("F042-LOCAL-END")').waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1_500)
  assert.deepEqual(rec.external, [], '预览期间页面不得向本实例以外发请求')
  assert.deepEqual(rec.marked, [], '本地图片也不得请求（含经本实例取图）')
  assert.equal(await page.locator('[data-file-preview] img').count(), 0, '预览里不出现图片')
  // F042-CODE-003：预处理确实动过这一段（不预处理时 dsh 把它渲染成图片，正文里不会有「图片：」占位）
  assert.match(await page.locator('[data-file-preview]').innerText(), /图片：local alt/u, '本地图片写法换成占位')
  await page.close()
})

test('F042-CODE-003 对照：本地图片夹具按 dsh 同款语法（parseGfmWithMath + recoverLocalImages）确实是一张图片；前面带文字的写法则不是', () => {
  const local = path.join(localPics, 'f042-local.png')
  assert.deepEqual(riskyNodes(dshParseWithMath(LOCAL_MD)), [{ type: 'image', url: local }], '不预处理时 dsh 会把夹具渲染成图片')
  assert.deepEqual(riskyNodes(dshParseWithMath(`本地图片：![local alt](${local})\n`)), [], '原先的夹具（同段前有文字）dsh 不认作图片：空转')
})

test('「显示隐藏」：缺省不列 node_modules 与 .claude，打开后出现，关上又隐藏；.git 始终不列（US-003 场景 2、FR-008）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const project = await createProjectDirect(page, 'f042-hidden', hidden)
  await openProjects(page)
  await pickProject(page, project.project_id, 'f042-hidden')
  await page.click('[data-project-tab="files"]')
  const tree = page.locator('[data-tree]')
  await tree.locator('[data-tree-path="README.md"]').waitFor({ timeout: 10_000 })
  await tree.locator('[data-tree-path="src"]').waitFor({ timeout: 10_000 })
  const visible = async (p: string): Promise<boolean> => (await tree.locator(`[data-tree-path="${p}"]`).count()) > 0
  assert.equal(await visible('node_modules'), false, '缺省不列 node_modules')
  assert.equal(await visible('.claude'), false, '缺省不列 . 开头的目录')
  assert.equal(await visible('.git'), false, '.git 不列')

  await page.locator('[data-tree-show-hidden]').click()
  await tree.locator('[data-tree-path="node_modules"]').waitFor({ timeout: 10_000 })
  await tree.locator('[data-tree-path=".claude"]').waitFor({ timeout: 10_000 })
  assert.equal(await visible('.git'), false, '打开显示隐藏，.git 仍不列')
  assert.equal(await visible('src'), true)

  await page.locator('[data-tree-show-hidden]').click()
  await tree.locator('[data-tree-path="node_modules"]').waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await visible('.claude'), false, '关上后再次隐藏')
  assert.equal(await visible('.git'), false)
  await page.close()
})
