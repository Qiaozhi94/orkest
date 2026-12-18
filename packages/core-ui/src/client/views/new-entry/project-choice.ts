/**
 * F012 T019（`FR-004`、`IR-002`）—— 新建页的项目选择（任务页；F053 起也用于新建独立会话页，缺省值另记 `key`）：只列未归档项目，记住上次选择；记住的项目已归档或没了就退回不选。
 * 读取失败不挡新建任务：照样能建不带项目的任务，触发键写明原因；读取中挡住提交（F012-CODE-002）。项目服务不在按读取失败处理，不永远挡住。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/project-choice
 */
import { useEffect, useMemo, useState } from 'react'

import { isRejection } from '../../data/api.ts'
import { useProjectRevision } from '../project/project-refresh.ts'
import type { ProjectsApi } from '../../data/api.ts'
import { NO_PROJECT_ITEM, PROJECT_CHOICE_COPY, chipTextOf, explicitWantedProjectOf, projectBlockerOf, readLastProject, selectedProjectOf, writeLastProject } from './project-choice-model.ts'
import type { ChoiceStorage, Loaded, ProjectChoice } from './project-choice-model.ts'
import { ROOM_PROJECT_CHOICE_KEY } from './project-choice-model.ts'
import { defaultAttachmentDrafts, readDraft } from './new-entry-draft.ts'

export function useProjectChoice(projects: ProjectsApi | undefined, storage: () => ChoiceStorage | undefined, key?: string, scope?: string): ProjectChoice {
  const [fetched, setLoaded] = useState<Loaded>({ status: 'loading' })
  const loaded: Loaded = projects === undefined ? { status: 'failed' } : fetched
  const [wanted, setWanted] = useState<string | undefined>(() => (scope === 'unowned' ? undefined : scope !== undefined && scope !== 'all' ? scope : readLastProject(storage(), key)))
  const [manualPick, setManualPick] = useState<'none' | string | undefined>(undefined)
  useEffect(() => {
    setManualPick(undefined)
    if (scope === undefined) return
    if (scope === 'unowned') setWanted(undefined)
    else if (scope !== 'all') setWanted(scope)
    else setWanted(readLastProject(storage(), key))
  }, [scope, key])
  const revision = useProjectRevision()
  useEffect(() => {
    if (projects === undefined) return undefined
    let live = true
    void (async () => {
      try {
        const out = await projects.list({})
        if (live) setLoaded(isRejection(out) ? { status: 'failed' } : { status: 'ready', projects: out })
      } catch {
        if (live) setLoaded({ status: 'failed' })
      }
    })()
    return () => { live = false }
  }, [projects, revision])
  const active = useMemo(() => (fetched.status === 'ready' && projects !== undefined ? fetched.projects.filter(p => p.state === 'active') : []), [fetched, projects])
  const selectedId = selectedProjectOf(wanted, active)
  const draftContext = key === ROOM_PROJECT_CHOICE_KEY ? { kind: 'room' as const } : { kind: 'task' as const }
  const hasRestoredDraftForWanted = wanted !== undefined && (readDraft(storage(), draftContext, wanted).length > 0 || defaultAttachmentDrafts.read(draftContext, wanted).length > 0)
  const explicitWanted = explicitWantedProjectOf({ scope, manualPick, wanted, hasRestoredDraftForWanted })
  return {
    selectedId,
    wantedId: wanted,
    blocker: projectBlockerOf(loaded, explicitWanted, selectedId),
    chip: {
      text: chipTextOf(loaded, selectedId, explicitWanted),
      items: [{ id: NO_PROJECT_ITEM, label: PROJECT_CHOICE_COPY.noneItem }, ...active.map(p => ({ id: p.project_id, label: p.title }))],
      selectedId,
      onSelect: id => {
        const next = id === NO_PROJECT_ITEM ? undefined : id
        setManualPick(next === undefined ? 'none' : next)
        setWanted(next)
        writeLastProject(storage(), next, key)
      },
    },
  }
}
