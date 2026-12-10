/**
 * F011 T027（`FR-007`、`UX-004`；基线 `VS-07` 概览「改目标」、`f011-goal-edit-revision`）——概览「目标」段：显示「第 N 版」，
 * 「改目标」就地编辑（textarea、保存 / 取消）；空目标就地提示「目标不能为空」不保存；带期望版本保存，别处已改过（goal_conflict）写明。
 * 不显示「受影响的主张」（基线偏差 ②）。
 * F011-CODE-007：编辑开始时冻结期望版本（后台刷新不悄悄换基线）；撞 goal_conflict 就地取最新记录、写明最新目标，草稿保留，
 * 再次保存以最新版本为基线。
 * @module @qiaozhi/orkest-core-ui/client/views/task/goal-editor
 */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Task } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import { isRejection } from '../../data/api.ts'
import { muted, T } from '../styles.ts'
import { goalConflictOf, goalEditErrorOf, revisionText } from './lifecycle-model.ts'

export function GoalEditor({ goal, task, api, editing, onEditing, onSaved, reload }: {
  goal: string; task: Task | undefined; api: Pick<CoreApi, 'setGoal'> | undefined
  editing: boolean; onEditing: (editing: boolean) => void; onSaved: (task: Task) => void
  reload?: () => Promise<Task | undefined>
}) {
  const [value, setValue] = useState(goal)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [base, setBase] = useState<number | undefined>()
  useEffect(() => { if (editing) { setValue(task?.goal ?? goal); setError(undefined); setBase(task?.goal_revision ?? 1) } }, [editing])
  const revision = editing ? (base ?? task?.goal_revision ?? 1) : (task?.goal_revision ?? 1)
  const save = (): void => {
    const invalid = goalEditErrorOf(value)
    if (invalid !== undefined) { setError(invalid); return }
    if (task === undefined || api === undefined) return
    setBusy(true)
    api.setGoal(task.task_id, value, revision).then(r => {
      setBusy(false)
      if (isRejection(r)) {
        if (r.code !== 'goal_conflict' || reload === undefined) { setError(r.message); return }
        void reload().then(latest => {
          if (latest === undefined) { setError(r.message); return }
          setBase(latest.goal_revision ?? 1)
          setError(goalConflictOf(latest))
        })
        return
      }
      onSaved(r)
      onEditing(false)
    }, (e: unknown) => { setBusy(false); setError(e instanceof Error ? e.message : String(e)) })
  }
  if (!editing) {
    return (
      <>
        <div data-overview-goal="" style={{ whiteSpace: 'pre-wrap' }}>{goal}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {task !== undefined && <small data-goal-revision="" style={muted}>{revisionText(revision)}</small>}
          {task !== undefined && api !== undefined && <Button size="sm" variant="ghost" data-goal-edit="" onClick={() => { onEditing(true) }}>改目标</Button>}
        </div>
      </>
    )
  }
  return (
    <form data-goal-editor="" style={{ display: 'flex', flexDirection: 'column', gap: 6 }} onSubmit={e => { e.preventDefault(); save() }}>
      <textarea aria-label="任务目标" data-goal-input="" value={value} rows={4} autoFocus disabled={busy}
        onChange={e => { setValue(e.target.value); if (error !== undefined) setError(undefined) }}
        style={{ resize: 'vertical', font: 'inherit', padding: 8, borderRadius: 6, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }} />
      {error !== undefined && <div role="alert" data-goal-error="" style={{ color: T.warnLabel, fontSize: 12 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <small style={muted}>保存为{revisionText(revision + 1)}</small>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <Button size="sm" data-goal-cancel="" disabled={busy} onClick={() => { onEditing(false) }}>取消</Button>
          <Button size="sm" variant="primary" data-goal-save="" disabled={busy} onClick={save}>保存</Button>
        </span>
      </div>
    </form>
  )
}
