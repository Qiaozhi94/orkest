/**
 * F038（`FR-006` / #39）—— 成员会话清单的读取 hook：会话面与全局搜索共用（CODE-029：搜索自算一份不带 `covered` 的判定会放过刚出现的成员会话）。
 * 读取逻辑在 `member-ids-core.ts`（有 hook 之外的单测）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/member-ids
 */
import { useEffect, useState } from 'react'

import type { CoreApi } from '../../data/api.ts'

import { startMemberIds } from './member-ids-core.ts'
import type { MemberIds } from './native-model.ts'

export function useMemberIds(api: CoreApi | undefined, subscribeList: (l: () => void) => () => void, currentIds: () => readonly string[]): MemberIds {
  const [member, setMember] = useState<MemberIds>({ state: 'unknown' })
  useEffect(() => {
    if (api === undefined) return undefined
    return startMemberIds({ api, subscribeList, currentIds, onChange: setMember })
  }, [api, subscribeList, currentIds])
  return member
}
