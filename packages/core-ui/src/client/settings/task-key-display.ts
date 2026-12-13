import { useSyncExternalStore } from 'react'
import { COLLAB_NS, showTaskKeyOf } from './collab-model.ts'
import { settingsAccess, subscribeSettingsAccess } from './settings-access.ts'

export function useTaskKeyDisplay(): boolean {
  const access = useSyncExternalStore(subscribeSettingsAccess, settingsAccess)
  const form = access?.forms.get(COLLAB_NS)
  const get = () => showTaskKeyOf(form?.getSnapshot().value)
  return useSyncExternalStore(listener => form?.subscribe(listener) ?? (() => undefined), get)
}
