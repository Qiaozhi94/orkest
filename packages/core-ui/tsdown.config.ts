import { clientBundle } from '../../build/client-bundle.ts'

const id = '@qiaozhi/orkest-core-ui'

export default [
  clientBundle({
    id,
    entry: 'src/client/index.ts',
  }),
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
