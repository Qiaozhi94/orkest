/**
 * F046 FR-006：会话面与全局搜索按 Core 报告的 profile 目录（`coreFacts.profileDir`，IR-001）排除专用工作区的会话。
 * 每个 Core 连接读一次：读回之前为 undefined（会话面按成员清单未知处理、不列 dsh 会话，`member-gate.ts`，F046-CODE-008）；
 * 读失败或 Core 没报为 null（无从排除，按普通会话处理）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/profile-dir
 */
import { useEffect, useState } from 'react'

import type { CoreApi } from '../../data/api.ts'

export function useProfileDir(api: Pick<CoreApi, 'coreFacts'> | undefined): string | null | undefined {
  const [dir, setDir] = useState<string | null | undefined>()
  useEffect(() => {
    let live = true
    setDir(undefined)
    if (api === undefined) { setDir(null); return () => { live = false } }
    void api.coreFacts().then(f => { if (live) setDir(f.profileDir ?? null) }, () => { if (live) setDir(null) })
    return () => { live = false }
  }, [api])
  return dir
}
