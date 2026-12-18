import { readFileSync } from 'node:fs'
import { clientBundle } from '../../build/client-bundle.ts'

const id = '@qiaozhi/orkest-core-ui'

const styles = readFileSync(new URL('./src/client/views/combo-picker/picker.css', import.meta.url), 'utf8')
const preferences = readFileSync(new URL('./src/client/settings/preferences.css', import.meta.url), 'utf8')
const roomAsset = (file: string) => readFileSync(new URL('./src/client/views/task/' + file, import.meta.url))
const roomIcons = Object.fromEntries(['codex.png', 'codex-16.png', 'codex-32.png', 'claude.png', 'opencode.svg', 'opencode-dark.svg'].map(file => [
  file, 'data:image/' + (file.endsWith('.svg') ? 'svg+xml' : 'png') + ';base64,' + roomAsset(file).toString('base64'),
]))
const client = clientBundle({ id, entry: 'src/client/index.ts' })
client.define = {
  ...client.define,
  __ORKEST_ROOM_CSS__: JSON.stringify(roomAsset('room.css').toString('utf8')),
  __ORKEST_ROOM_ICONS__: JSON.stringify(roomIcons),
  __ORKEST_RUNTIME_CSS__: JSON.stringify(readFileSync(new URL('./src/client/views/runtime/inventory.css', import.meta.url), 'utf8')),
  __ORKEST_ENTRY_CSS__: JSON.stringify(readFileSync(new URL('./src/client/views/new-entry/entry.css', import.meta.url), 'utf8')),
  __ORKEST_TASK_CSS__: JSON.stringify(readFileSync(new URL('./src/client/views/task-list.css', import.meta.url), 'utf8')),
  __ORKEST_MARK__: JSON.stringify('data:image/svg+xml;base64,' + readFileSync(new URL('./src/client/views/task-mark.svg', import.meta.url)).toString('base64')),
  __ORKEST_APPROVED_PICKER_CSS__: JSON.stringify(styles),
  __ORKEST_PREFERENCES_CSS__: JSON.stringify(preferences),
}

export default [
  client,
  {
    name: id,
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    sourcemap: true,
    clean: false,
  },
]
