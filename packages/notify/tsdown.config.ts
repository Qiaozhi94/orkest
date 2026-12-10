import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { lowerDecorators, typertArtifacts } from '../../build/typert.ts'

const here = dirname(fileURLToPath(import.meta.url))

// 宿主入口 src/host.ts → lib/index.js（index.ts 的全部 + 带装饰器的 Remote 门面）；随后按源码生成 Typert 产物（./typert、./remote）。
export default {
  name: '@qiaozhi/orkest-notify',
  entry: { index: 'src/host.ts' },
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  sourcemap: true,
  clean: false,
  // 只打包本包源码：其它包（contracts / core-domain / dsh / zod / schemastery）一律运行时解析，不内联别的插件。
  deps: { neverBundle: (s: string) => !s.startsWith('.') && !s.startsWith('/') },
  plugins: [lowerDecorators(), typertArtifacts({ workspaceRoot: resolve(here, '../..'), packageName: '@qiaozhi/orkest-notify', packageDir: here })],
}
