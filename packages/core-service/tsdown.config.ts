import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { lowerDecorators, typertArtifacts } from '../../build/typert.ts'

const here = dirname(fileURLToPath(import.meta.url))

export default {
  name: '@qiaozhi/orkest-core-service',
  entry: { index: 'src/index.ts' },
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  sourcemap: true,
  clean: false,
  // 只打包本包源码：其它包（core-domain / contracts / dsh）一律运行时解析，不内联别的插件。
  deps: { neverBundle: (s: string) => !s.startsWith('.') && !s.startsWith('/') },
  plugins: [lowerDecorators(), typertArtifacts({ workspaceRoot: resolve(here, '../..'), packageName: '@qiaozhi/orkest-core-service', packageDir: here })],
}
