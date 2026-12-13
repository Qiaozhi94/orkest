import { readFileSync } from 'node:fs'
import { clientBundle } from '../../build/client-bundle.ts'

const id = '@qiaozhi/orkest-core-ui'

const styles = readFileSync(new URL('./src/client/views/combo-picker/picker.css', import.meta.url), 'utf8')
const client = clientBundle({ id, entry: 'src/client/index.ts' })
client.define = { ...client.define, __ORKEST_APPROVED_PICKER_CSS__: JSON.stringify(styles) }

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
