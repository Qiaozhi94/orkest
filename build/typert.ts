/**
 * Orkest 的 Typert 构建助手（F003 T041 实测后建立）。
 *
 * dsh-typert-generator 自带的 tsdown 插件按 dsh 单仓编排写死：它分析 tsc 预先产出的 `lib/types` 声明，并且只把
 * 工作区 `packages/` 里名为 `@deepseek-ai/dsh-typert-protocol` 的已登记包认作 `@Remote` 的来源。第三方仓库两条都
 * 不满足（插件模式直接崩在 `getExportsOfModule`）。这里拆成两半：
 *   1. `lowerDecorators()`：与上游插件同一段 `ts.transpileModule` 降级 TC39 装饰器（打包前）；
 *   2. `typertArtifacts()`：打包后直接调用公开的 `WorkspaceTypertGenerator` 分析**源码**并写出产物
 *      （`lib/typert.<face>.js/.d.ts`、`lib/typert.remote-client.js/.d.ts/.d.ts.map`），文件名与上游插件一致。
 * 使用前提（生成器约束，T041 实测）：工作区根有 `tsconfig.host.json` 引用参与生成的包；Remote 边界类型从包的
 * 公开非根类型子路径（如 `./types`）导出；工作区内有一份 protocol 的类型镜像并经 `paths` 指向它。
 * @module orkest/build/typert
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { WorkspaceTypertGenerator } from '@deepseek-ai/dsh-typert-generator'

import { syncProtocolMirror } from './typert-protocol-mirror.mjs'
import ts from 'typescript'

const DECORATOR_SYNTAX = /^\s*@[A-Za-z_$][\w$]*/m

/** 打包前降级 TC39 装饰器（与 dsh-typert-generator 的 tsdown 插件同一实现）。 */
export function lowerDecorators() {
  return {
    name: 'orkest-lower-decorators',
    transform(code: string, id: string) {
      const file = id.split('?', 1)[0] ?? id
      if (!/\.[cm]?tsx?$/.test(file) || !DECORATOR_SYNTAX.test(code)) return undefined
      const result = ts.transpileModule(code, {
        fileName: file,
        compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext, sourceMap: true },
      })
      return { code: result.outputText.replace(/\n?\/\/# sourceMappingURL=.*$/u, '\n'), map: result.sourceMapText }
    },
  }
}

/** 打包后按源码生成 Typert 产物并写到包的 `lib/`。 */
export function typertArtifacts(options: { readonly workspaceRoot: string; readonly packageName: string; readonly packageDir: string }) {
  return {
    name: 'orkest-typert-artifacts',
    writeBundle() {
      // 干净检出里镜像的 lib/types 不存在（gitignore）：生成前从已安装真包同步。
      syncProtocolMirror(options.workspaceRoot)
      const artifacts = new WorkspaceTypertGenerator(options.workspaceRoot).generate([options.packageName], ['host'])
      const out = join(options.packageDir, 'lib')
      mkdirSync(out, { recursive: true })
      for (const artifact of artifacts) {
        writeFileSync(join(out, `typert.${artifact.face}.js`), artifact.js)
        writeFileSync(join(out, `typert.${artifact.face}.d.ts`), artifact.dts)
        if (artifact.remote !== undefined) {
          writeFileSync(join(out, 'typert.remote-client.js'), artifact.remote.js)
          writeFileSync(join(out, 'typert.remote-client.d.ts'), artifact.remote.dts)
          // 0.2.2 起生成器给 `.d.ts` 末尾加 `sourceMappingURL`，且要求包的 `files` 列出这份 map（F052 T012）。
          writeFileSync(join(out, 'typert.remote-client.d.ts.map'), artifact.remote.dtsMap)
        }
      }
    },
  }
}
