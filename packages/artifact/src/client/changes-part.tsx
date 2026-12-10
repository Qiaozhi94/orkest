/**
 * F015 T024（`FR-010`, `UX-001`, `UX-002`）—— 资源视图「变更」区（插件交互稿 AV-05–AV-10）：按派工倒序、一个派工一组；
 * 组头标注快照状态 / 重叠 / 晚到 / 补丁过大；文件行展开带行号的 hunk；工作区外单列小节；文件级「预览恢复」「登记为产出」。
 * 只排版：数据与动作由 `resources-view.tsx` 给。
 * @module @qiaozhi/orkest-artifact/client/changes-part
 */
import type { WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

import { COPY } from './copy.ts'
import { DiffBodyView, RestorePreview } from './diff-views.tsx'
import type { LabelOf } from './labels.ts'
import { ActionButton, GroupCard, ViewPart } from './parts.tsx'
import { changeGroupOf, changesPartOf } from './resources-model.ts'
import type { ChangeGroupView, DiffBody, FileView, Query, RestoreView } from './resources-model.ts'
import { S, T } from './styles.ts'

export interface ChangesHandlers {
  toggleFile(executionId: string, path: string): void
  preview(executionId: string, path: string): void
  closePreview(): void
  register(set: WorkspaceChangeSet, path: string): void
  patch(set: WorkspaceChangeSet, direction: 'forward' | 'reverse', paths?: readonly string[]): void
  refused(reason: string): void
  retry(): void
  groupRef(dispatchId: string, el: HTMLElement | null): void
}

export interface ChangesState {
  readonly openFiles: ReadonlySet<string>
  readonly diffs: ReadonlyMap<string, DiffBody>
  /** `${executionId}:${path}`：一次只开一个恢复预览。 */
  readonly restoreKey: string | undefined
  readonly restore: { readonly view?: RestoreView; readonly error?: string } | undefined
  readonly patchTooLarge: ReadonlyMap<string, string>
  readonly focusedDispatch: string | undefined
}

const fileKey = (executionId: string, path: string): string => `${executionId}:${path}`

function FileRow(props: { set: WorkspaceChangeSet; file: FileView; state: ChangesState; on: ChangesHandlers }) {
  const { set, file, state, on } = props
  const key = fileKey(set.execution_id, file.path)
  const open = state.openFiles.has(key)
  const statusColor = file.status === 'added' ? T.success : file.status === 'deleted' ? T.error : undefined
  return (
    <div data-change-file={file.path} data-change-status={file.status} data-change-key={key} style={S.fileRow}>
      <button type="button" aria-expanded={open} data-change-toggle={file.path} style={S.fileMain} onClick={() => { on.toggleFile(set.execution_id, file.path) }}>
        <span style={{ ...S.fileStatus, ...(statusColor === undefined ? {} : { color: statusColor }) }}>{file.statusText}</span>
        <code style={S.filePath}>{file.name}</code>
        {file.counts === undefined
          ? <span style={S.fileFlag}>{file.flag}</span>
          : <span data-change-counts={`+${String(file.counts.add)} -${String(file.counts.del)}`} style={S.fileCounts}><b style={S.countAdd}>+{file.counts.add}</b> <b style={S.countDel}>−{file.counts.del}</b></span>}
      </button>
      <span style={S.fileActions}>
        {file.actions.map(a => (
          <ActionButton key={a.action} action={a} onRefused={on.refused} data={{ 'change-dispatch': set.dispatch_id, 'change-path': file.path }}
            onClick={() => { if (a.action === 'preview') on.preview(set.execution_id, file.path); else on.register(set, file.path) }} />
        ))}
      </span>
      {open && <DiffBodyView body={state.diffs.get(key)} path={file.path} />}
      {state.restoreKey === key && (
        <RestorePreview view={state.restore?.view} path={file.path} loading="正在生成恢复预览…" {...(state.restore?.error === undefined ? {} : { error: state.restore.error })}
          onRefused={on.refused} onClose={on.closePreview} onExport={() => { on.patch(set, 'reverse', [file.path]) }} />
      )}
    </div>
  )
}

function ChangeGroup(props: { set: WorkspaceChangeSet; group: ChangeGroupView; state: ChangesState; on: ChangesHandlers }) {
  const { set, group, state, on } = props
  const actions = group.actions.length === 0 ? undefined : group.actions.map(a => (
    <ActionButton key={a.action} action={a} onRefused={on.refused} data={{ 'change-dispatch': group.dispatchId }}
      onClick={() => { on.patch(set, a.action === 'patch' ? 'forward' : 'reverse') }} />
  ))
  return (
    <GroupCard title={group.title} meta={group.meta} focused={state.focusedDispatch === group.dispatchId} tags={group.tags} actions={actions}
      data={{ 'change-group': group.dispatchId, 'snapshot-state': group.snapshotState }} cardRef={el => { on.groupRef(group.dispatchId, el) }}>
      {group.files.map(f => <FileRow key={f.path} set={set} file={f} state={state} on={on} />)}
      {group.outside.length > 0 && (
        <>
          <p data-change-outside={String(group.outside.length)} style={S.sub}>{COPY.outside}<small style={S.subSmall}>{COPY.outsideNote}</small></p>
          {group.outside.map(f => <FileRow key={f.path} set={set} file={f} state={state} on={on} />)}
        </>
      )}
    </GroupCard>
  )
}

export function ChangesPart(props: { query: Query<readonly WorkspaceChangeSet[]>; labelOf: LabelOf; now: Date; state: ChangesState; on: ChangesHandlers }) {
  const { query } = props
  const part = changesPartOf(query)
  return (
    <ViewPart id="changes" part={part} onRetry={props.on.retry}>
      {query.status === 'ready' && query.value.map(set => (
        <ChangeGroup key={set.execution_id} set={set} state={props.state} on={props.on}
          group={changeGroupOf(set, props.labelOf, props.now, props.state.patchTooLarge.get(set.dispatch_id))} />
      ))}
    </ViewPart>
  )
}
