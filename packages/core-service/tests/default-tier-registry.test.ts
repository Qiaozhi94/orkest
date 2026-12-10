/**
 * F013 T014（`FR-004`、`NFR-002`；静默失效 #49；design §7）—— 新建默认审批档的读取登记制。
 *
 * 默认档只作用于新建：只经 `defaultTierOf(config)` 读配置，插件入口把它包成 `defaultTier` 现读函数交给 Core；
 * 这个函数**只在** `createOnce`（新建任务）与 `startRoom`（新建独立会话）里、请求不带档时调用，并把结果显式写进新记录。
 * 解读已有记录档位的入口（`tierOfScope`、`taskApprovalTier`、交付冻结、转成任务…）一概不得碰它。
 *
 * 用 TypeScript AST 逐处枚举（同 #48 门禁的写法，字符串匹配抓不到解构）：
 * - `defaultTierOf(...)` 调用；
 * - 名为 `defaultTier` 的属性访问（区分「调用」与「只转交」）与解构；
 * 每一处按「文件 | 外层函数名 | 种类」登记，没登记即红；登记了却已不存在也红（防止登记表只增不减）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const SRC = new URL('../src/', import.meta.url)

type Kind = 'defaultTierOf()' | 'call' | 'pass' | 'read-config' | 'destructure'

/**
 * `文件 | 外层函数 | 种类` → 说明。
 * - `defaultTierOf()`：调用读配置的函数（只许插件入口装配现读函数；T015 起加 `coreFacts` 的只读显示）。
 * - `read-config`：直接读 `approval.defaultTier`（只许 `defaultTierOf` 本身）。
 * - `call`：调用现读函数（只许两处新建写入）。
 * - `pass`：只转交、不调用（装配层）。
 */
const REGISTRY: Readonly<Record<string, string>> = {
  'config.ts | defaultTierOf | read-config': '唯一读配置的函数',
  'index.ts | defaultTier | defaultTierOf()': '插件入口把配置包成现读函数交给 Core',
  'index.ts | defaultApprovalTier | defaultTierOf()': 'coreFacts 只供显示（新建页初始档、设置页），不写记录',
  'tasks.ts | createOnce | call': '新建任务：请求不带档时',
  'room-lifecycle.ts | startRoom | call': '新建独立会话：请求不带档时',
  'wiring.ts | createCoreFacade | pass': '装配：宿主 → CoreDeps 与生命周期服务',
  'lifecycle-service.ts | constructor | pass': '装配：生命周期服务 → RoomLifecycle',
}

function sourceFiles(dir: URL, prefix = ''): readonly string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...sourceFiles(new URL(`${e.name}/`, dir), `${prefix}${e.name}/`))
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(`${prefix}${e.name}`)
  }
  return out
}

function nameText(name: ts.Node | undefined): string | undefined {
  if (name === undefined) return undefined
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  return undefined
}

/** 外层最近的有名函数：函数 / 方法 / 构造器，或赋给属性 / 变量的箭头函数与函数表达式。 */
function enclosingName(node: ts.Node): string {
  for (let p: ts.Node | undefined = node.parent; p !== undefined; p = p.parent) {
    if (ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) return nameText(p.name) ?? '<anonymous>'
    if (ts.isConstructorDeclaration(p)) return 'constructor'
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parent !== undefined) {
      if (ts.isPropertyAssignment(p.parent) || ts.isVariableDeclaration(p.parent) || ts.isPropertyDeclaration(p.parent)) {
        const n = nameText(p.parent.name)
        if (n !== undefined) return n
      }
    }
  }
  return '<module>'
}

/** 属性访问是否被调用（`x.defaultTier()`、`x.defaultTier?.()`）。 */
const isCalled = (access: ts.Node): boolean => ts.isCallExpression(access.parent) && access.parent.expression === access

function hitsOf(file: string): readonly string[] {
  const text = readFileSync(fileURLToPath(new URL(file, SRC)), 'utf8')
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const hits: string[] = []
  const add = (node: ts.Node, kind: Kind): void => { hits.push(`${file} | ${enclosingName(node)} | ${kind}`) }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'defaultTierOf') add(node, 'defaultTierOf()')
    if ((ts.isPropertyAccessExpression(node) || ts.isPropertyAccessChain(node)) && node.name.text === 'defaultTier') {
      const parent = node.parent
      // `config.approval?.defaultTier?.get()`：读配置本身。
      const readsConfig = (ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'get')
      add(node, readsConfig ? 'read-config' : isCalled(node) ? 'call' : 'pass')
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'defaultTier') add(node, isCalled(node) ? 'call' : 'pass')
    if (ts.isBindingElement(node) && (nameText(node.propertyName) ?? nameText(node.name)) === 'defaultTier') add(node, 'destructure')
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return hits
}

test('默认审批档的每一处读取、调用与转交都已登记（#49：只在两处新建、请求不带档时现读）', () => {
  const hits = sourceFiles(SRC).flatMap(hitsOf)
  const unregistered = [...new Set(hits)].filter(h => REGISTRY[h] === undefined)
  assert.deepEqual(unregistered, [], '默认档只作用于新建：解读已有记录档位的入口不得读它；确属新建写入或装配的，登记进 REGISTRY')
  const stale = Object.keys(REGISTRY).filter(k => !hits.includes(k))
  assert.deepEqual(stale, [], '登记了但已不存在：删掉这一行')
})

test('两处新建写入各只调用一次现读函数', () => {
  const hits = sourceFiles(SRC).flatMap(hitsOf)
  for (const key of ['tasks.ts | createOnce | call', 'room-lifecycle.ts | startRoom | call']) {
    assert.equal(hits.filter(h => h === key).length, 1, key)
  }
})

test('门禁自测：解构、别处调用、直接读配置都会被抓到', () => {
  const probe = (code: string): readonly string[] => {
    const sf = ts.createSourceFile('probe.ts', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const hits: string[] = []
    const visit = (node: ts.Node): void => {
      if ((ts.isPropertyAccessExpression(node) || ts.isPropertyAccessChain(node)) && node.name.text === 'defaultTier') hits.push(`${enclosingName(node)}:${isCalled(node) ? 'call' : 'pass'}`)
      if (ts.isBindingElement(node) && (nameText(node.propertyName) ?? nameText(node.name)) === 'defaultTier') hits.push(`${enclosingName(node)}:destructure`)
      ts.forEachChild(node, visit)
    }
    visit(sf)
    return hits
  }
  assert.deepEqual(probe('function tierOfScope(deps) { return deps.defaultTier?.() }'), ['tierOfScope:call'])
  assert.deepEqual(probe('const link = (deps) => { const { defaultTier } = deps; return defaultTier() }'), ['link:destructure'])
  assert.deepEqual(probe('class A { m() { return this.cfg.approval.defaultTier.get() } }'), ['m:pass'])
})
