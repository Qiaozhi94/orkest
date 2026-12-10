/**
 * F042 T014（`FR-007`、`AC-007`）—— Markdown 预览的安全预处理与复制路径降级。
 * 「真实 MarkdownText 渲染、浏览器网络请求为 0」在 e2e `project-preview.spec.ts`（本仓库没有 React 运行时，单测只锁预处理的产出）。
 * 这里锁：行内 / 引用式图片换成「图片：替代文字」，`<img>` 与行内 HTML 去掉，只被图片引用的定义去掉、被链接引用的保留，
 * dsh `recoverLocalImages` 能认出、纯 `fromMarkdown` 认不出的本地图片写法也换成占位；按源码位置切片（其余正文一字不动）；
 * 替换后再解析仍有图片 / HTML 即退回源码视图。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { fromMarkdown } from 'mdast-util-from-markdown'

import { copyOrSelect } from '../src/client/views/project/project-copy.ts'
import { safeMarkdownOf, stillUnsafe } from '../src/client/views/project/project-markdown-safe.ts'
import { dshParseGfm, dshParseWithMath, imageCount, riskyNodes } from './dsh-markdown-support.ts'

const ok = (src: string): string => {
  const out = safeMarkdownOf(src)
  assert.equal(out.ok, true, `应能安全渲染：${src}`)
  return out.ok ? out.text : ''
}

/** 结果里不得再有图片 / HTML 节点：用 dsh 的两套语法（定稿 `parseGfmWithMath`、流式 `parseGfm`，照搬版）各数一遍。 */
function assertNoImagesOrHtml(text: string): void {
  assert.deepEqual(riskyNodes(dshParseWithMath(text)), [], `dsh parseGfmWithMath 还有图片 / HTML：${text}`)
  assert.deepEqual(riskyNodes(dshParseGfm(text)), [], `dsh parseGfm 还有图片 / HTML：${text}`)
}

test('行内与引用式远程图片换成「图片：替代文字」；只被图片引用的定义去掉', () => {
  const src = '# 标题\n\n行内：![inline alt](https://example.com/a.png) 之后\n\n引用：![ref alt][logo]\n\n[logo]: https://example.org/b.png\n\n结尾\n'
  const out = ok(src)
  assert.match(out, /图片：inline alt/u)
  assert.match(out, /图片：ref alt/u)
  assert.doesNotMatch(out, /example\.(com|org)/u, '图片地址一个都不留（定义也去掉）')
  assert.ok(out.startsWith('# 标题\n\n行内：'), '其余正文按源码切片保留')
  assert.match(out, /之后\n/u)
  assertNoImagesOrHtml(out)
})

test('被链接引用的定义保留；图片在链接里时只换图片', () => {
  const out = ok('见[文档][doc]与 ![logo][doc]\n\n[doc]: https://example.com/doc\n\n[![badge](https://img.example/x.svg)](https://example.com/ci)\n')
  assert.match(out, /\[doc\]: https:\/\/example\.com\/doc/u, '链接还要用这个定义')
  assert.match(out, /\[图片：badge\]\(https:\/\/example\.com\/ci\)/u)
  assertNoImagesOrHtml(out)
})

test('<img> 与行内 HTML 去掉，不渲染原始 HTML', () => {
  const out = ok('前\n\n<img src="http://example.net/c.png" alt="html alt">\n\n行内 HTML：<span data-x="1">raw</span> 结束\n')
  assert.doesNotMatch(out, /<img|<span|example\.net/u)
  assert.match(out, /行内 HTML：raw 结束/u)
  assertNoImagesOrHtml(out)
})

test('带空格的本地图片写法（纯 fromMarkdown 认不出、dsh recoverLocalImages 会恢复成图片）也换成占位', () => {
  const src = '![local alt](/home/u/my pics/f042-local.png)\n\nF042-LOCAL-END\n'
  const tree = fromMarkdown(src) as unknown as { children: { type: string; children?: { type: string }[] }[] }
  assert.equal(tree.children[0]?.children?.[0]?.type, 'text', '前提：纯 fromMarkdown 把它当文本')
  const out = ok(src)
  assert.match(out, /^图片：local alt/u)
  assert.doesNotMatch(out, /my pics/u)
  // 转义过的写法是作者有意写成文字，不动
  assert.equal(ok('\\![not image](/a b/c.png)\n'), '\\![not image](/a b/c.png)\n')
})

test('替代文字里的 Markdown 标点被转义，不会再生成图片或 HTML', () => {
  const out = ok('![x ![y](http://e/z.png) <b>](http://e/w.png)\n')
  assertNoImagesOrHtml(out)
})

test('没有图片与 HTML 的正文原样返回；代码块里的图片写法不动', () => {
  const src = '# 说明\n\n```md\n![在代码里](https://e/x.png)\n<img src=x>\n```\n\n普通 `![行内代码](y)` 文字\n'
  assert.equal(ok(src), src)
})

test('兜底：替换后再解析仍有图片 / HTML 时退回源码视图', () => {
  // 去掉夹在中间的 HTML 后拼出新的图片 / HTML：替换一次不干净，不渲染
  assert.deepEqual(safeMarkdownOf('!<span></span>[a](http://e/x.png)\n'), { ok: false })
  assert.deepEqual(safeMarkdownOf('a <<span></span>img src="http://e/x.png"> b\n'), { ok: false })
})

/**
 * F042-CODE-001：解析器差异。dsh 定稿语法多了 `mathCompatibility`（`\\(` `\\)` `\\[` `\\]` 定界与同一行的 `$$`）与 `cjkFriendlyStrong`，
 * 预处理只用 `gfm + math` 时会把 dsh 眼里的图片当成数学或文字放过去。
 */
const PARSER_DIFFERENTIAL = [
  '\\( $ \\) ![x](http://evil/a.png) $\n',
  '\\( $$ \\) ![x](http://evil/a.png) $$\n',
  '\\[\n$\n\\]\n![x](http://evil/a.png) $\n',
  '\\[ $ \\] ![x](http://evil/a.png) $\n',
  '\\( ` \\) ![x](http://evil/a.png) `\n',
  '$$ \\( $$ ![x](http://evil/a.png) \\)\n',
  '$ \\( $ ![x](http://evil/a.png) \\)\n',
  '$$x$$ ![x](http://evil/a.png)\n',
  '\\( $ \\) ![x][r] $\n\n[r]: http://evil/r.png\n',
  '\\( $ \\) <img src="http://evil/h.png"> $\n',
  '**中文：**![x](http://evil/a.png)\n',
  '**强调！**中文![x](http://evil/a.png)**\n',
  '\\( $ \\) **中文：**![x](http://evil/a.png) $\n',
]

test('CODE-001：数学定界符 / CJK 强调与图片交错时，dsh 两套语法下都不剩图片与 HTML（或退回源码视图）', () => {
  for (const src of PARSER_DIFFERENTIAL) {
    const out = safeMarkdownOf(src)
    if (out.ok) assertNoImagesOrHtml(out.text)
  }
})

test('CODE-001 契约：按 dsh 同款语法，原文的图片数 = 预处理的改写数，预处理后再解析图片数为 0', () => {
  const corpus = [
    ...PARSER_DIFFERENTIAL,
    '# 标题\n\n行内：![a](https://e/a.png) 与引用 ![b][logo]\n\n[logo]: https://e/b.png\n',
    '![local alt](/home/u/my pics/f042-local.png)\n',
    '[![badge](https://img.e/x.svg)](https://e/ci) 与 $x$ 和 \\(y\\)\n',
    '\\[\n![不是图片，是数学](http://e/m.png)\n\\]\n',
    '没有图片的正文，**中文：**强调\n',
    // cjkFriendlyStrong 让 `**图：**` 在 dsh 里闭合成强调，段落不再是单个文本节点，recoverLocalImages 不恢复：dsh 0 张，改写也得是 0
    '![a](/my pics/**图：**图.png)\n',
  ]
  for (const src of corpus) {
    const before = imageCount(dshParseWithMath(src))
    const out = safeMarkdownOf(src)
    assert.equal(out.ok, true, `契约语料应能安全渲染：${JSON.stringify(src)}`)
    if (!out.ok) continue
    assert.equal(out.images, before, `改写数与 dsh 数到的图片数不一致：${JSON.stringify(src)}`)
    assert.equal(imageCount(dshParseWithMath(out.text)), 0, `预处理后 dsh 仍解析出图片：${JSON.stringify(out.text)}`)
  }
})

test('CODE-001 兜底：再解析用两套语法，任一套仍有图片 / HTML 即判不安全', () => {
  // 只在 dsh 流式语法（无数学）下是图片
  assert.equal(imageCount(dshParseWithMath('\\[ $ \\] ![x](http://evil/a.png) $\n')), 0, '前提：定稿语法下不是图片')
  assert.equal(stillUnsafe('\\[ $ \\] ![x](http://evil/a.png) $\n'), true)
  // 只在 dsh 定稿语法（带 mathCompatibility）下是图片
  assert.equal(imageCount(dshParseGfm('\\( ` \\) ![x](http://evil/a.png) `\n')), 0, '前提：流式语法下不是图片')
  assert.equal(stillUnsafe('\\( ` \\) ![x](http://evil/a.png) `\n'), true)
  assert.equal(stillUnsafe('普通正文\n'), false)
})

test('复制路径：有剪贴板就写入；没有剪贴板或写入被拒时选中路径文本，选不中报失败', async () => {
  const written: string[] = []
  assert.equal(await copyOrSelect('src/a.ts', { writeText: async t => { written.push(t) } }, () => true), 'copied')
  assert.deepEqual(written, ['src/a.ts'])
  let selected = 0
  assert.equal(await copyOrSelect('src/a.ts', undefined, () => { selected++; return true }), 'selected')
  assert.equal(await copyOrSelect('src/a.ts', { writeText: () => Promise.reject(new Error('denied')) }, () => { selected++; return true }), 'selected')
  assert.equal(selected, 2)
  assert.equal(await copyOrSelect('src/a.ts', {}, () => false), 'failed')
  assert.equal(await copyOrSelect('src/a.ts', undefined, () => { throw new Error('no selection api') }), 'failed')
})
