/**
 * Main-panel key contract for Orkest's `main` keyed panel.
 *
 * dsh's `main` slot is keyed/root and reserves the `conversation` key for the
 * Conversation surface (ui-layout `SlotMap['main']`). Registering under it
 * would either collide with the session surface or shadow it, so Orkest
 * refuses every reserved key at registration time rather than at render time.
 * @module @qiaozhi/orkest-core-ui/client/panel-key
 */

/** Main-slot keys dsh reserves; Orkest must never register one. */
export const RESERVED_PANEL_KEYS: readonly string[] = ['conversation']

/** The stable key Orkest's workbench registers under (package-derived). */
export const ORKEST_PANEL_KEY = 'orkest-workbench'

/**
 * Assert that Orkest may register a main-panel key.
 * @param key - candidate main-panel key.
 * @throws when the key is one dsh reserves.
 */
export function assertPanelKey(key: string): void {
  if (RESERVED_PANEL_KEYS.includes(key)) {
    throw new Error(
      `orkest-core-ui: main panel key "${key}" is reserved by dsh and cannot be registered`,
    )
  }
}
