import { useEffect, useState } from 'react'
import { NO_OVERRIDE } from './dispatch-panel.tsx'
import type { ContextOverrideDraft } from './dispatch-panel.tsx'

interface DraftScope {
  readonly override: ContextOverrideDraft
  readonly subject: string | undefined
  readonly pathsText: string
  readonly instance: string | undefined
  readonly briefDroppedFor: string | undefined
}

const EMPTY_SCOPE: DraftScope = { override: NO_OVERRIDE, subject: undefined, pathsText: '', instance: undefined, briefDroppedFor: undefined }

/** 预览和发送只读取属于当前收件人、行为和推荐关联的设置。 */
export function useComposerScope(
  key: string,
  markEdited: () => void,
  initial?: { readonly instance?: string | undefined; readonly briefDroppedFor?: string | undefined },
) {
  const [stored, setStored] = useState<{ key: string; value: DraftScope } | undefined>(() =>
    initial?.instance === undefined && initial?.briefDroppedFor === undefined
      ? undefined
      : { key, value: { ...EMPTY_SCOPE, instance: initial.instance, briefDroppedFor: initial.briefDroppedFor } },
  )
  const scope = stored?.key === key ? stored.value : EMPTY_SCOPE
  useEffect(() => { setStored(previous => previous?.key === key ? previous : undefined) }, [key])
  return {
    scope,
    clear: () => { setStored(undefined) },
    update: (patch: Partial<DraftScope>): void => {
      markEdited()
      setStored(previous => ({ key, value: { ...(previous?.key === key ? previous.value : EMPTY_SCOPE), ...patch } }))
    },
  }
}
