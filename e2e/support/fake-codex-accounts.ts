/** F054: start the real Orkest plugin against a deterministic Codex app-server protocol fixture. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface CodexFixtureEvent {
  readonly home: string
  readonly method: string
  readonly threadId?: string
  readonly context?: string
}

export function fakeCodexAccounts() {
  const root = mkdtempSync(join(tmpdir(), 'f054-codex-'))
  const defaultHome = join(root, 'default')
  mkdirSync(defaultHome, { mode: 0o700 })
  writeFileSync(join(defaultHome, 'approved-for-test'), '')
  const bin = join(root, 'codex.mjs')
  const source = readFileSync(fileURLToPath(new URL('./fake-codex-app-server.mjs', import.meta.url)), 'utf8')
  writeFileSync(bin, '#!' + process.execPath + '\n' + source)
  chmodSync(bin, 0o700)
  const journal = join(root, 'requests.jsonl')
  const barrier = join(root, 'hold-turns')
  return {
    defaultHome,
    env: { CODEX_BIN: bin, CODEX_HOME: defaultHome, CODEX_SQLITE_HOME: defaultHome, ORKEST_F054_FAKE: root },
    holdTurns: () => { writeFileSync(barrier, '') },
    releaseTurns: () => { rmSync(barrier, { force: true }) },
    events: (): readonly CodexFixtureEvent[] => existsSync(journal)
      ? readFileSync(journal, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as CodexFixtureEvent)
      : [],
    close: () => { rmSync(root, { recursive: true, force: true }) },
  }
}
