/**
 * F042 T014（`FR-007`、`AC-007`）—— Markdown 预览的安全预处理：交给 dsh `MarkdownText` 之前去掉全部图片与原始 HTML，预览不发任何请求。
 * dsh 的 `parseGfm` / `parseGfmWithMath` 不在公开导出里，这里用同一组库与**同一套扩展**自行解析（F042-CODE-001：语法差一项就是
 * 解析器差异——dsh 眼里的图片被当成数学或文字放过去）。`cjkFriendlyStrong` / `mathCompatibility` 照搬自钉住的 dsh（`./dsh-markdown/`，
 * 锁版本），两套语法（定稿 `parseGfmWithMath`、流式 `parseGfm`）各解析一遍，要改写的位置取并集（重叠的合并成一段）：
 * - `image` / `imageReference` 换成文本「图片：<替代文字>」，`html` 节点删除，只被图片引用的 `definition` 删除；
 * - dsh `recoverLocalImages` 会把「整段只有一个带空格本地路径的图片写法」恢复成图片，这里同一形状的段落也换成占位；
 * - 按节点的源码位置切片替换（不回写序列化，正文其余部分一字不动）；
 * - **兜底**：替换后用两套语法再解析，任一套仍有图片 / HTML（或上述本地图片段落）时不渲染，退回源码视图。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-markdown-safe
 */
import type { Nodes, Root } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-math'

import { cjkFriendlyStrong } from './dsh-markdown/cjk-friendly-strong.ts'
import { mathCompatibility } from './dsh-markdown/math-compatibility.ts'

/** `images`：按 dsh 定稿语法改写掉的图片个数（契约测试拿它与 dsh 数到的图片数比对）。 */
export type SafeMarkdown = { readonly ok: true; readonly text: string; readonly images: number } | { readonly ok: false }

export const IMAGE_PLACEHOLDER = (alt: string): string => (alt.trim() === '' ? '图片' : `图片：${alt.trim()}`)

/** dsh 0.2.2 起 gfm 不认单个 `~` 的删除线（`parse.ts` 的 `gfmOptions`）。 */
const gfmOptions = { singleTilde: false }

/** dsh `parseGfmWithMath` 的语法（不含其后的 `recoverLocalImages`，那一步由下面的本地图片段落判定覆盖）。 */
const parseSettled = (text: string): Root => fromMarkdown(text, {
  extensions: [gfm(gfmOptions), cjkFriendlyStrong(), mathCompatibility(), math()],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
})
/** dsh `parseGfm` 的语法：不带数学扩展，作纵深防御。 */
const parseStreaming = (text: string): Root => fromMarkdown(text, { extensions: [gfm(gfmOptions), cjkFriendlyStrong()], mdastExtensions: [gfmFromMarkdown()] })
const GRAMMARS = [parseSettled, parseStreaming] as const

/** 占位文字里的 Markdown 标点全部转义，避免替代文字本身再被解析成图片、链接或 HTML。 */
const escapeMarkdown = (s: string): string => s.replace(/[\\`*_{}[\]()#+\-.!<>|~$&]/gu, m => `\\${m}`)

/** dsh `recoverLocalImages` 会恢复成图片的形状（放宽：任意目标），整段只有这一个文本节点、且源码与值一致（没有转义）。 */
const LOCAL_IMAGE = /^!\[([^\]\n]*)\]\([^\n]*\)$/u

interface Edit { readonly start: number; readonly end: number; readonly text: string; readonly image?: true }

function editsOf(root: Root, source: string): Edit[] {
  const edits: Edit[] = []
  const imageIds = new Set<string>()
  const linkIds = new Set<string>()
  const defs: { id: string; start: number; end: number }[] = []
  const at = (n: Nodes): { start: number; end: number } | undefined => {
    const s = n.position?.start.offset
    const e = n.position?.end.offset
    return s === undefined || e === undefined ? undefined : { start: s, end: e }
  }
  const visit = (n: Nodes): void => {
    const pos = at(n)
    if (n.type === 'image' || n.type === 'imageReference') {
      if (n.type === 'imageReference') imageIds.add(n.identifier)
      if (pos !== undefined) edits.push({ ...pos, text: escapeMarkdown(IMAGE_PLACEHOLDER(n.alt ?? '')), image: true })
      return
    }
    if (n.type === 'html') { if (pos !== undefined) edits.push({ ...pos, text: '' }); return }
    if (n.type === 'linkReference') linkIds.add(n.identifier)
    if (n.type === 'definition') { if (pos !== undefined) defs.push({ id: n.identifier, ...pos }); return }
    if (n.type === 'paragraph' && n.children.length === 1) {
      const [child] = n.children
      if (child?.type === 'text' && child.position !== undefined && pos !== undefined
        && source.slice(child.position.start.offset, child.position.end.offset) === child.value) {
        const m = LOCAL_IMAGE.exec(child.value)
        if (m !== null) { edits.push({ ...pos, text: escapeMarkdown(IMAGE_PLACEHOLDER(m[1] ?? '')), image: true }); return }
      }
    }
    if ('children' in n) for (const c of n.children) visit(c)
  }
  visit(root)
  for (const d of defs) if (imageIds.has(d.id) && !linkIds.has(d.id)) edits.push({ start: d.start, end: d.end, text: '' })
  return edits
}

/** 两套语法的改写位置取并集：重叠（或同一段）的合并成一段，占位文字去重后依次保留。 */
function union(edits: readonly Edit[]): Edit[] {
  const merged: { start: number; end: number; texts: string[] }[] = []
  for (const e of [...edits].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = merged.at(-1)
    if (last !== undefined && e.start < last.end) {
      last.end = Math.max(last.end, e.end)
      if (e.text !== '' && !last.texts.includes(e.text)) last.texts.push(e.text)
    } else merged.push({ start: e.start, end: e.end, texts: e.text === '' ? [] : [e.text] })
  }
  return merged.map(m => ({ start: m.start, end: m.end, text: m.texts.join(' ') }))
}

/** 是否还有图片 / HTML（或会被恢复成图片的本地图片段落）：两套语法任一套还有要改的地方即不安全（只被图片引用的定义已随图片一起去掉）。 */
export const stillUnsafe = (text: string): boolean => GRAMMARS.some(parse => editsOf(parse(text), text).length > 0)

export function safeMarkdownOf(source: string): SafeMarkdown {
  let text = source
  let images = 0
  try {
    const perGrammar = GRAMMARS.map(parse => editsOf(parse(source), source))
    images = perGrammar[0]?.filter(e => e.image === true).length ?? 0
    const edits = union(perGrammar.flat()).sort((a, b) => b.start - a.start)
    for (const e of edits) text = text.slice(0, e.start) + e.text + text.slice(e.end)
    if (stillUnsafe(text)) return { ok: false }
  } catch {
    return { ok: false }
  }
  return { ok: true, text, images }
}
