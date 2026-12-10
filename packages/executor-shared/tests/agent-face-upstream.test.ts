/**
 * F052 T021（FR-005 / AC-004）—— 成员 agent 自检的键与上游 `Agent` 类型的**必填键**对照。
 *
 * 上游给 `Agent` 加必填面（0.2.2 的 `model`，a9c006f9c3）时，成员 agent 若没实现，dsh 命令路径上是
 * `undefined.xxx` 的 TypeError，被包成 `session/agent-busy` / `session/model-unavailable`——编译能过（注册传 `as never`）、
 * 不报错。这里用 TypeScript 类型检查器读**已装的** `@deepseek-ai/dsh-agent` 声明（含 `declare module` 增补），
 * 取 `Agent` 与 `Model` 的必填键，与 `agent-face.ts` 的自检清单逐项相等：上游多一项、或自检少一项（如去掉 `model`）即红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

import { REQUIRED_FACE_METHODS, REQUIRED_FACE_PROPERTIES, REQUIRED_FACE_SUB_METHODS } from '../src/agent-face.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '../../..')

/** 上游类型的必填键：方法与值成员分开（可选键 `?:` 不算）。 */
interface RequiredKeys { readonly methods: readonly string[]; readonly properties: readonly string[] }

function upstreamRequiredKeys(): { agent: RequiredKeys; model: RequiredKeys; version: string } {
  const entryPath = join(HERE, '__agent_face_upstream_entry__.ts')
  const text = "import type { Agent, Model } from '@deepseek-ai/dsh-agent'\nexport declare const agent: Agent\nexport declare const model: Model\n"
  const configPath = join(REPO, 'tsconfig.json')
  const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, REPO, undefined, configPath)
  const options = { ...parsed.options, noEmit: true }
  const host = ts.createCompilerHost(options)
  const { getSourceFile, fileExists, readFile } = host
  host.getSourceFile = (file, lang, ...rest) => (file === entryPath ? ts.createSourceFile(file, text, lang) : getSourceFile.call(host, file, lang, ...rest))
  host.fileExists = file => file === entryPath || fileExists.call(host, file)
  host.readFile = file => (file === entryPath ? text : readFile.call(host, file))
  const program = ts.createProgram([entryPath], options, host)
  const entry = program.getSourceFile(entryPath)
  assert.ok(entry !== undefined)
  // 解析不到的导入会静默变成 any（键集合变空、测试假绿）：入口有任何诊断即失败。
  const diagnostics = [...program.getSyntacticDiagnostics(entry), ...program.getSemanticDiagnostics(entry)]
  assert.equal(diagnostics.length, 0, diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('; '))
  const checker = program.getTypeChecker()
  const keysOf = (name: string): RequiredKeys => {
    const symbol = checker.getExportsOfModule(checker.getSymbolAtLocation(entry)!).find(s => s.name === name)
    assert.ok(symbol !== undefined, name)
    const type = checker.getTypeOfSymbol(symbol)
    const methods: string[] = []
    const properties: string[] = []
    for (const prop of checker.getPropertiesOfType(type)) {
      if ((prop.flags & ts.SymbolFlags.Optional) !== 0) continue
      const isMethod = (prop.flags & ts.SymbolFlags.Method) !== 0 || checker.getTypeOfSymbol(prop).getCallSignatures().length > 0
      ;(isMethod ? methods : properties).push(prop.name)
    }
    return { methods: methods.sort(), properties: properties.sort() }
  }
  const version = (createRequire(join(HERE, '../package.json'))('@deepseek-ai/dsh-agent/package.json') as { version: string }).version
  return { agent: keysOf('agent'), model: keysOf('model'), version }
}

test('F052 T021：成员 agent 自检清单 = 已装 dsh-agent 的 `Agent` 必填键（含 0.2.2 的 model），`model` 的子方法 = 上游 `Model` 必填方法', () => {
  const { agent, model, version } = upstreamRequiredKeys()
  const pinned = (JSON.parse(ts.sys.readFile(join(REPO, 'package.json'))!) as { orkest: { dsh: { version: string } } }).orkest.dsh.version
  assert.equal(version, pinned, '须对照钉住版本的 dsh-agent 声明')
  // 前提：类型读到了（不是 any 导致的空集合），且上游确实把 model 列为必填。
  assert.ok(agent.properties.includes('model'), `前提：上游 Agent 必填键含 model：${agent.properties.join(', ')}`)
  const subs = new Set(Object.keys(REQUIRED_FACE_SUB_METHODS))
  const ourMethods = REQUIRED_FACE_METHODS.filter(m => !subs.has(m)).sort()
  const ourProperties = [...REQUIRED_FACE_PROPERTIES, ...REQUIRED_FACE_METHODS.filter(m => subs.has(m))].sort()
  assert.deepEqual(ourMethods, [...agent.methods], '自检的方法 = 上游 Agent 的必填方法')
  assert.deepEqual(ourProperties, [...agent.properties], '自检的值成员（含带方法的对象 model）= 上游 Agent 的必填值成员')
  assert.deepEqual([...(REQUIRED_FACE_SUB_METHODS.model ?? [])].sort(), [...model.methods], 'model 的子方法 = 上游 Model 的必填方法')
  assert.deepEqual([...model.properties], [], '上游 Model 没有必填值成员（有了要在自检里加）')
})
