/**
 * F043 T011（`FR-006`、`UX-001`）—— 工作目录行：与「所属项目」同一位置、同一样式；路径可复制，没有剪贴板接口时退化为选中文本
 * （与 F042 预览的复制路径同一实现）。项目任务没有这一行。
 * @module @qiaozhi/orkest-core-ui/client/views/workspace-line
 */
import { useRef, useState } from 'react'

import type { WorkspaceView } from '@qiaozhi/orkest-core-service/types'

import { COPY_COPY, copyOrSelect, selectContents } from './project/project-copy.ts'
import type { CopyOutcome } from './project/project-copy.ts'
import { T } from './styles.ts'
import { WORKSPACE_LINE_COPY, workspaceLineOf } from './workspace-line-model.ts'

export function WorkspaceLine({ view }: { view: WorkspaceView | undefined }) {
  const model = workspaceLineOf(view)
  const pathRef = useRef<HTMLElement>(null)
  const [outcome, setOutcome] = useState<CopyOutcome | undefined>()
  if (model === undefined) return null
  const { path } = model
  const copy = (): void => {
    if (path === undefined) return
    void copyOrSelect(path, globalThis.navigator?.clipboard, () => selectContents(pathRef.current)).then(setOutcome)
  }
  return (
    <span data-workspace-line={model.kind} title={model.title} style={{ marginLeft: 8 }}>
      <span data-workspace-label="">{model.label}</span>
      {model.reason !== undefined && <span data-workspace-reason="" style={{ marginLeft: 6, color: T.error }}>{model.reason}</span>}
      {path !== undefined && (
        <>
          <code ref={pathRef} data-workspace-path="" style={{ marginLeft: 6, fontSize: 11 }}>{path}</code>
          <button type="button" data-workspace-copy="" data-copy-outcome={outcome ?? ''} onClick={copy}
            style={{ marginLeft: 4, padding: 0, border: 'none', background: 'transparent', color: T.link, font: 'inherit', fontSize: 11, cursor: 'pointer' }}>
            {outcome === undefined ? WORKSPACE_LINE_COPY.copy : COPY_COPY[outcome]}
          </button>
        </>
      )}
    </span>
  )
}
