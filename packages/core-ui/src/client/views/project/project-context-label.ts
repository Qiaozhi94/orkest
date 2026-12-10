/**
 * F012 T021（`AC-008`）—— 「这次给了它什么」里参考仓那一项写什么：按派工当时记下的 id 写名字，后来移除的照常写出并注明。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-context-label
 */
import type { Dispatch, ReferenceRepoView } from '@qiaozhi/orkest-core-service/types'

export const REFERENCE_REPO_COPY = {
  removed: '已移除',
  /** 记录也读不到时不编名字。 */
  unknown: '读不到的代码仓',
  /** 派工上没有记 id（不应发生）时的说明，不留空白。 */
  none: '参考代码仓',
  separator: '、',
} as const

export function referenceReposLabelOf(dispatch: Pick<Dispatch, 'reference_repo_ids'>, repos: readonly ReferenceRepoView[] | undefined): string {
  const ids = dispatch.reference_repo_ids ?? []
  if (ids.length === 0) return REFERENCE_REPO_COPY.none
  return ids.map(id => {
    const repo = repos?.find(r => r.repo_id === id)
    if (repo === undefined) return REFERENCE_REPO_COPY.unknown
    return repo.removed ? `${repo.display_name}（${REFERENCE_REPO_COPY.removed}）` : repo.display_name
  }).join(REFERENCE_REPO_COPY.separator)
}
