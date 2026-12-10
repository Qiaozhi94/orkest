/**
 * F042 CODE-001 —— 测试用的「dsh 同款解析」：照搬的钉住版本 dsh `parseGfmWithMath` / `parseGfm` 语法（产品代码里那两份照搬扩展；
 * 0.2.2 起 gfm 带 `singleTilde: false`，mdast 侧的 `windowsPathDestinations()` 只改写 `url`、不增删节点，不照搬）
 * 加 `recoverLocalImages`（dsh `ui-primitives/src/markdown/local-image-syntax.ts`，此处照搬；`classifyFileType(...) === 'image'`
 * 按 dsh `FileTypeIcon.tsx` 的 `EXTENSION_TYPES` 图片扩展名表展开）。用来数「dsh 渲染时会画出几张图」。
 */
import type { Nodes, PhrasingContent, Root, RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-math'

import { cjkFriendlyStrong } from '../src/client/views/project/dsh-markdown/cjk-friendly-strong.ts'
import { mathCompatibility } from '../src/client/views/project/dsh-markdown/math-compatibility.ts'

/** dsh `FileTypeIcon.tsx` 里归为 image 的扩展名（0.2.1-alpha.1）。 */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'bmp', 'ico', 'tif', 'tiff', 'heic', 'heif'])
const isImagePath = (p: string): boolean => {
  const name = p.split(/[\\/]/u).at(-1)?.toLowerCase() ?? ''
  const dot = name.lastIndexOf('.')
  return dot >= 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1))
}

function recoverLocalImages(root: Root, source: string): Root {
  const visit = (node: Root | RootContent): void => {
    if (node.type === 'paragraph' && node.children.length === 1) {
      const [child] = node.children as [PhrasingContent]
      if (child.type === 'text' && child.position !== undefined
        && source.slice(child.position.start.offset, child.position.end.offset) === child.value) {
        const pattern = /^!\[([^\]\n]*)\]\(((?:\/(?!\/)|\.{1,2}\/|[a-z]:[\\/])[^\n<>()[\]"']+\.[a-z\d]+)\)$/iu
        const match = pattern.exec(child.value) as [string, string, string] | null
        if (match !== null && match[2].includes(' ') && isImagePath(match[2])) {
          node.children = [{ type: 'image', alt: match[1], url: match[2], position: child.position }]
        }
      }
    } else if ('children' in node) {
      for (const c of node.children) visit(c)
    }
  }
  visit(root)
  return root
}

/** dsh `parseGfmWithMath`（定稿那一臂）。 */
export const dshParseWithMath = (text: string): Root => recoverLocalImages(fromMarkdown(text, {
  extensions: [gfm({ singleTilde: false }), cjkFriendlyStrong(), mathCompatibility(), math()],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
}), text)

/** dsh `parseGfm`（流式那一臂）。 */
export const dshParseGfm = (text: string): Root => recoverLocalImages(fromMarkdown(text, {
  extensions: [gfm({ singleTilde: false }), cjkFriendlyStrong()],
  mdastExtensions: [gfmFromMarkdown()],
}), text)

/** 树里会画成 `<img>` 或原始 HTML 的节点：image / imageReference / html。 */
export function riskyNodes(root: Root): { type: string; url?: string }[] {
  const out: { type: string; url?: string }[] = []
  const walk = (n: Nodes): void => {
    if (n.type === 'image') out.push({ type: n.type, url: n.url })
    else if (n.type === 'imageReference' || n.type === 'html') out.push({ type: n.type })
    if ('children' in n) for (const c of n.children) walk(c)
  }
  walk(root)
  return out
}

export const imageCount = (root: Root): number => riskyNodes(root).filter(n => n.type !== 'html').length
