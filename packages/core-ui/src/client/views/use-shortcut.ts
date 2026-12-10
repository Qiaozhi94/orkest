/** F038: command contribution follows the mounted surface and the optional public dsh service. */
import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react'
import { commandOf, shortcutHintOf } from './shortcuts.ts'
import type { Shortcut, ShortcutScope, ShortcutRow, ShortcutService } from './shortcuts.ts'

export const ShortcutScopeContext = createContext<ShortcutScope | undefined>(undefined)
const noSubscribe = (): (() => void) => () => {}
const noService = (): undefined => undefined
const EMPTY: readonly ShortcutRow[] = []
const noRows = (): readonly ShortcutRow[] => EMPTY
const UNAVAILABLE = { status: 'unreadable' }
const noConfig = (): { status: string } => UNAVAILABLE

function useService(scope: ShortcutScope | undefined): ShortcutService | undefined {
  return useSyncExternalStore(scope?.subscribeShortcuts ?? noSubscribe, scope?.shortcuts ?? noService)
}
export function useShortcut(which: Shortcut, handler: () => void, owner?: ShortcutScope): void {
  const latest = useRef(handler)
  latest.current = handler
  const context = useContext(ShortcutScopeContext)
  const scope = owner ?? context
  const service = useService(scope)
  useEffect(() => {
    if (service === undefined || scope === undefined) return
    let live = true
    const command = commandOf(which, () => {}, scope)
    const off = service.register({ ...command, resolve(context) {
      const resolution = command.resolve(context)
      if (resolution.status !== 'handled') return resolution
      const run = latest.current
      return { status: 'handled', run: () => { if (live) run() } }
    } })
    return () => { live = false; off() }
  }, [which, scope, service])
}

/** Actual effective binding and availability drive labels, tooltips and aria-keyshortcuts. */
export function useShortcutHint(which: Shortcut): ReturnType<typeof shortcutHintOf> {
  const service = useService(useContext(ShortcutScopeContext))
  const rows = useSyncExternalStore(service?.catalog.subscribe ?? noSubscribe, service?.catalog.getSnapshot ?? noRows)
  const config = useSyncExternalStore(service?.config.subscribe ?? noSubscribe, service?.config.getSnapshot ?? noConfig)
  return shortcutHintOf(rows.find(row => row.id === `orkest.${which}`), config.status)
}
