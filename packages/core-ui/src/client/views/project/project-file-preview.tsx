/**
 * F012 T018 / BUG-20261110003 —— 文件 tab 的只读预览（基线 VS-26 `.file-main`：`.fv-bar` 路径 / 类型 / 复制路径 + `.fv-body`）。
 * F042 FR-010 返修 6a：类型一栏照基线「<语言或类型> · <git 状态>」（如 `TypeScript · 未提交：+3 ~1 −1`），没有改动只写类型，Markdown 同一格式。
 * F042 T013：源码视图相对 `HEAD` 着色——新增 `+`、修改 `~`（悬停看「修改前：…」），删除处在行间打标记、悬停看被删内容（锚点 `data-diff-add` / `-mod` / `-del`）。
 * Markdown 复用回答的渲染器（F012-CODE-007）；F042 T014：渲染前经 `project-markdown-safe.ts` 去掉图片与原始 HTML（不发任何请求），
 * 去不干净就按源码显示。复制路径没有剪贴板接口时选中路径文本并提示手动复制。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-file-preview
 */
import { useMemo, useRef, useState } from 'react'

import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProjectFileContent, ProjectFileDiffView } from '@qiaozhi/orkest-core-service/types'

import { MARKDOWN_LABELS } from '../dispatch-row.tsx'
import { COPY_COPY, copyOrSelect, selectContents } from './project-copy.ts'
import type { CopyOutcome } from './project-copy.ts'
import { GIT_COPY, codeRowsOf, diffSummaryOf } from './project-git-model.ts'
import { safeMarkdownOf } from './project-markdown-safe.ts'
import { PROJECT_COPY, previewCaptionOf, previewFormatOf } from './project-model.ts'

export type Preview = { readonly status: 'idle' } | { readonly status: 'loading'; readonly path: string } | { readonly status: 'error'; readonly path: string; readonly message: string } | { readonly status: 'ready'; readonly file: ProjectFileContent; readonly stale?: true }

const SIGN = { add: '+', mod: '~' } as const

function CodeView({ content, diff }: { content: string; diff: ProjectFileDiffView | undefined }) {
  if (diff === undefined || (!diff.lines.length && !diff.deletions.length)) {
    return <pre className="fv-body code" data-file-preview-body="" data-file-preview-format="text">{content}</pre>
  }
  return (
    <div className="fv-body code" data-file-preview-body="" data-file-preview-format="text">
      {codeRowsOf(content, diff).map(row => row.type === 'deleted'
        ? (
          <div key={`del:${String(row.afterLine)}`} className="cl-del" data-diff-del={row.afterLine} title={row.text} tabIndex={0} aria-label={`这里删除了 ${String(row.count)} 行`}>
            <span className="cl-del-mark">−{row.count}</span><pre className="cl-del-text">{row.text}</pre>
          </div>
        )
        : (
          <div key={row.n} className={row.diff === undefined ? 'cl' : `cl ${row.diff}`} {...(row.diff === 'add' ? { 'data-diff-add': row.n } : row.diff === 'mod' ? { 'data-diff-mod': row.n, title: GIT_COPY.modBefore(row.before ?? '') } : {})}>
            <span className="ln">{row.n}</span><span className="sg">{row.diff === undefined ? ' ' : SIGN[row.diff]}</span><span className="ct">{row.text}</span>
          </div>
        ))}
    </div>
  )
}

export function FilePreview({ preview, diff }: { preview: Preview; diff: ProjectFileDiffView | undefined }) {
  const [copied, setCopied] = useState<{ readonly path: string; readonly outcome: CopyOutcome } | undefined>()
  const pathRef = useRef<HTMLElement>(null)
  const file = preview.status === 'ready' ? preview.file : undefined
  const markdown = file !== undefined && previewFormatOf(file.path) === 'markdown'
  const safe = useMemo(() => (file !== undefined && markdown ? safeMarkdownOf(file.content) : undefined), [file, markdown])
  if (preview.status === 'idle') return <p className="fv-empty">{PROJECT_COPY.previewHint}</p>
  if (preview.status === 'loading') return <p className="fv-empty">{PROJECT_COPY.previewLoading}</p>
  if (preview.status === 'error' || file === undefined) return <p className="fv-empty error" data-file-preview-error="">{preview.status === 'error' ? preview.message : ''}</p>
  const copyPath = (): void => {
    void copyOrSelect(file.path, globalThis.navigator?.clipboard, () => selectContents(pathRef.current)).then(outcome => { setCopied({ path: file.path, outcome }) })
  }
  const outcome = copied?.path === file.path ? copied.outcome : undefined
  const caption = previewCaptionOf(file.path, diffSummaryOf(diff))
  return (
    <div className="file-view">
      <div className="fv-bar">
        <p><code ref={pathRef} data-file-preview-path="">{file.path}</code><small data-file-preview-type="">{caption}</small></p>
        <div className="fv-actions">
          <button type="button" data-file-copy-path="" data-copy-outcome={outcome} onClick={copyPath}>{outcome === 'copied' ? COPY_COPY.copied : PROJECT_COPY.copyPath}</button>
        </div>
      </div>
      {outcome !== undefined && outcome !== 'copied' && <p className="fv-note" role="status" data-file-copy-hint={outcome}>{COPY_COPY[outcome]}</p>}
      {safe?.ok === true
        ? <div className="fv-body md" data-file-preview-body="" data-file-preview-format="markdown"><MarkdownText text={safe.text} labels={MARKDOWN_LABELS} /></div>
        : (
          <>
            {safe?.ok === false && <p className="fv-note" data-md-fallback="">{PROJECT_COPY.markdownFallback}</p>}
            <CodeView content={file.content} diff={diff} />
          </>
        )}
    </div>
  )
}
