/**
 * F043（`NFR-001`，F043-DOC-002 / F043-CODE-001；静默失效 #51）—— Task 整行写方的登记制：`CoreStore.put` 没有 CAS，任务记录的每个写方都必须在
 * `serializeTaskWrite` 链里现读现写，否则并发时会把别的写方刚写的字段（如只写一次的 `scratch_path`）整行覆盖掉——任务随即被判成「旧工作」、
 * 同一任务的成员被拆到两个目录，不报错。
 *
 * 判据（TypeScript AST，同 `project-workspace-registry.test.ts` 的做法；正则抓不到双引号、模板、常量表名与新调用方，F043-CODE-001）：
 * - 写入点：`.put(<表>, …)` 中 `<表>` 静态解析为 `'tasks'`（任意引号、模板字面量、同文件 `const` 字符串）的全部调用。`<表>` 解析不出的 `.put`
 *   必须登记在 {@link UNRESOLVED} 里并写理由（新增即红）。
 * - 链内：写入点向上找，经过的某个函数是 `serializeTaskWrite(…)` 的实参回调 → 在链内。否则取最近的具名函数 F，枚举 F 在 `src/` 里的
 *   **全部**调用点（`F(` 与 `.F(`），每一处都必须递归地在链内——给已登记的辅助函数新增一个链外调用方即红。
 * - 登记：写入点所在的具名函数集合必须与 {@link WRITERS} 相等（新增未登记即红，登记了却不存在也红），保证每个新写方都被人看过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const SRC = new URL('../src/', import.meta.url)
const CHAIN = 'serializeTaskWrite'

/** 写入点所在的具名函数（`文件:函数`）→ 理由。 */
const WRITERS: Readonly<Record<string, string>> = {
  'approval-effects.ts:applyActionEffects': '记住规则 / 升档时改任务档（链内）',
  'approval-policy.ts:setTaskApprovalTier': '改任务审批档（链内）',
  'approval-policy.ts:setTaskRedLines': '改任务红线（链内）',
  'tasks.ts:setProject': '改所属项目（链内）',
  'tasks.ts:migrateTaskStarredToPinned': 'F038 迁移（链内）',
  'tasks.ts:writeGoal': '改目标（只经链内调用）',
  'tasks.ts:finishPendingGoal': '续完中断的改目标（只经链内调用）',
  'auto-title.ts:autoTitleService': '首轮标题的认领与回写在任务链内现读现写',
  'tasks.ts:writeTitle': '改名（只经链内调用）',
  'tasks.ts:writeFlags': '置顶 / 收藏（只经链内调用）',
  'task-lifecycle.ts:windDownHandler': 'F011 关闭 / 归档的提交阶段（链内）',
  'task-lifecycle.ts:restoreHandler': 'F011 重开 / 恢复的提交阶段（链内）',
  'task-writes.ts:putNewTask': '新建任务：编号链内，调用方都在该任务的任务链内',
  'scratch-workspace.ts:recordScratchPath': 'F043 草稿目录记录只写一次（链内）',
}

/** 表名解析不出的 `.put`（泛型转发）：`文件:函数` → 理由。 */
const UNRESOLVED: Readonly<Record<string, string>> = {
  'hook-scope.ts:guardHookWrites': 'F033 关停后拒写的存储包装：原样转发调用方的表名，写方本身另行登记',
  'room-writer.ts:putIfAbsent': '幂等新建：记录已存在就原样返回，不覆盖已有记录（不会丢更新）',
}

type Sources = ReadonlyMap<string, string>

function constStrings(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>()
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined && ts.isStringLiteralLike(n.initializer)
      && ts.isVariableDeclarationList(n.parent) && (n.parent.flags & ts.NodeFlags.Const) !== 0) out.set(n.name.text, n.initializer.text)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

function tableOf(arg: ts.Expression | undefined, consts: ReadonlyMap<string, string>): string | undefined {
  if (arg === undefined) return undefined
  if (ts.isStringLiteralLike(arg)) return arg.text
  if (ts.isIdentifier(arg)) return consts.get(arg.text)
  if (ts.isAsExpression(arg) || ts.isParenthesizedExpression(arg)) return tableOf(arg.expression, consts)
  return undefined
}

function calleeName(call: ts.CallExpression): string | undefined {
  const e = call.expression
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return undefined
}

/** 具名函数的名字（函数声明、方法、`const f = () =>` / `const f = function`）；不是具名函数返回 undefined。 */
function namedFunction(n: ts.Node): string | undefined {
  if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name !== undefined && (ts.isIdentifier(n.name) || ts.isPrivateIdentifier(n.name))) return n.name.text.replace(/^#/u, '')
  if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)) return n.parent.name.text
  return undefined
}

/** 写入点所在的最近具名函数（登记用，与是否在链内无关）。 */
function enclosingName(node: ts.Node): string {
  for (let cur: ts.Node | undefined = node.parent; cur !== undefined; cur = cur.parent) {
    const name = namedFunction(cur)
    if (name !== undefined) return name
  }
  return '<anonymous>'
}

/**
 * 只含 `src/` 的内存程序（F043-CODE-013：按**声明**解析调用点，不按名字）：相对导入解析到同一组源文件，外部包一律不解析（类型为 any，
 * 经外部包类型的调用解析不到声明，不计为调用方——同名的 Remote 门面方法因此不会被当成「递归调用」放过）。
 */
function programOf(sources: Sources): { readonly program: ts.Program; readonly checker: ts.TypeChecker } {
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true, noEmit: true, skipLibCheck: true, noLib: true, types: [] }
  const abs = (f: string): string => `/src/${f}`
  const files = new Map([...sources].map(([f, text]) => [abs(f), text] as const))
  const host: ts.CompilerHost = {
    getSourceFile: (name, lang) => { const text = files.get(name); return text === undefined ? undefined : ts.createSourceFile(name, text, lang, true, ts.ScriptKind.TS) },
    getDefaultLibFileName: () => '/lib.d.ts', writeFile: () => undefined, getCurrentDirectory: () => '/src', getCanonicalFileName: f => f,
    useCaseSensitiveFileNames: () => true, getNewLine: () => '\n', fileExists: f => files.has(f), readFile: f => files.get(f),
    resolveModuleNameLiterals: (lits, containing) => lits.map(lit => {
      const spec = lit.text
      if (!spec.startsWith('.')) return { resolvedModule: undefined }
      const base = containing.slice(0, containing.lastIndexOf('/'))
      const parts: string[] = []
      for (const seg of `${base}/${spec}`.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.' && seg !== '') parts.push(seg) }
      const resolved = `/${parts.join('/')}`
      return files.has(resolved) ? { resolvedModule: { resolvedFileName: resolved, extension: ts.Extension.Ts, isExternalLibraryImport: false } } : { resolvedModule: undefined }
    }),
  }
  const program = ts.createProgram({ rootNames: [...files.keys()], options, host })
  return { program, checker: program.getTypeChecker() }
}

const isFunctionLike = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)

/** 一个调用 / 引用解析到的声明（跟随导入别名）。 */
function declarationOf(checker: ts.TypeChecker, id: ts.Node): ts.Declaration | undefined {
  let sym = checker.getSymbolAtLocation(id)
  if (sym !== undefined && (sym.flags & ts.SymbolFlags.Alias) !== 0) sym = checker.getAliasedSymbol(sym)
  return sym?.declarations?.[0]
}

/** 具名函数的「声明节点」：函数声明 / 方法本身，或 `const f = () =>` 的变量声明。 */
function declarationNodeOf(fn: ts.FunctionLikeDeclaration): ts.Node {
  return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) ? fn.parent : fn
}

/** 是不是 `serializeTaskWrite(…)` 的实参回调。 */
const isChainCallback = (n: ts.Node): boolean => (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isCallExpression(n.parent)
  && n.parent.arguments.includes(n as ts.Expression) && calleeName(n.parent) === CHAIN

/** 向上找：在 `serializeTaskWrite` 回调内 → chain；先碰到具名函数 → 它的声明节点；都没有 → 匿名。 */
function enclosingDecl(node: ts.Node): { readonly chain: true } | { readonly chain: false; readonly decl?: ts.Node; readonly name: string } {
  for (let cur: ts.Node = node; cur.parent !== undefined; cur = cur.parent) {
    if (cur !== node && isChainCallback(cur)) return { chain: true }
    const name = cur !== node ? namedFunction(cur) : undefined
    if (name !== undefined && isFunctionLike(cur)) return { chain: false, decl: declarationNodeOf(cur), name }
  }
  return { chain: false, name: '<anonymous>' }
}

/** 标识符是声明自身的名字（函数 / 方法 / 变量名、导入导出说明符），不是引用。 */
function isDeclarationName(n: ts.Node): boolean {
  const p = n.parent
  if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isImportClause(p)) return true
  return (ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p) || ts.isVariableDeclaration(p) || ts.isPropertyDeclaration(p)) && p.name === n
}

/** 一处代码是否（递归地）只在任务链内执行。按**声明节点**枚举全部引用：调用 → 递归核对调用点；作为 `serializeTaskWrite` 的回调实参 → 链内；其余引用（赋给变量、作为别的参数、解构）→ 逃逸，判链外。 */
function inChain(ctx: { readonly program: ts.Program; readonly checker: ts.TypeChecker }, node: ts.Node, seen: Set<ts.Node>, why: string[]): boolean {
  const where = enclosingDecl(node)
  if (where.chain) return true
  const label = `${node.getSourceFile().fileName.replace('/src/', '')}:${where.name}`
  if (where.decl === undefined) { why.push(`${label}（匿名、不在 ${CHAIN} 回调内）`); return false }
  if (seen.has(where.decl)) return true // 真递归：由外层调用点决定
  seen.add(where.decl)
  const refs: ts.Identifier[] = []
  for (const sf of ctx.program.getSourceFiles()) {
    const visit = (n: ts.Node): void => {
      if ((ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) && !isDeclarationName(n) && declarationOf(ctx.checker, n) === where.decl) refs.push(n as ts.Identifier)
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  if (refs.length === 0) { why.push(`${label}（没有调用点，也不在 ${CHAIN} 回调内）`); return false }
  let ok = true
  for (const ref of refs) {
    const at = `${ref.getSourceFile().fileName.replace('/src/', '')}:${String(ref.getSourceFile().getLineAndCharacterOfPosition(ref.getStart()).line + 1)}`
    const access = ts.isPropertyAccessExpression(ref.parent) && ref.parent.name === ref ? ref.parent : ref
    const call = ts.isCallExpression(access.parent) && access.parent.expression === access ? access.parent : undefined
    if (call !== undefined) {
      if (!inChain(ctx, call, seen, why)) { ok = false; why.push(`${label} ← ${at}`) }
    } else if (!(ts.isCallExpression(access.parent) && calleeName(access.parent) === CHAIN && access.parent.arguments.includes(access as ts.Expression))) {
      ok = false
      why.push(`${label} 被当作值引用（${at}）：调用链判不了，视为链外`)
    }
  }
  return ok
}

/** 门禁本体：写方集合、表名解析不出的 put、链外写入。 */
function analyze(sources: Sources): { writers: Set<string>; unresolved: Set<string>; outside: string[] } {
  const ctx = programOf(sources)
  const writers = new Set<string>()
  const unresolved = new Set<string>()
  const outside: string[] = []
  for (const sf of ctx.program.getSourceFiles()) {
    const file = sf.fileName.replace('/src/', '')
    const consts = constStrings(sf)
    const visit = (n: ts.Node): void => {
      // `x.put(…)` 与解构出来的 `put(…)` 都算写入（F043-CODE-013）
      if (ts.isCallExpression(n) && calleeName(n) === 'put' && n.arguments.length >= 2) {
        const table = tableOf(n.arguments[0], consts)
        const at = `${file}:${enclosingName(n)}`
        if (table === undefined) unresolved.add(at)
        else if (table === 'tasks') {
          writers.add(at)
          const why: string[] = []
          if (!inChain(ctx, n, new Set(), why)) outside.push(`${file}:${String(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1)}：${why.join('；')}`)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return { writers, unresolved, outside }
}

const sources = (): Map<string, string> => new Map((readdirSync(fileURLToPath(SRC), { recursive: true }) as string[])
  .filter(f => f.endsWith('.ts')).map(f => [f.split('\\').join('/'), readFileSync(new URL(f, SRC), 'utf8')]))

test('Task 整行写方都已登记，且都（递归地）只在 serializeTaskWrite 链内执行（F043-DOC-002 / CODE-001）', () => {
  const { writers, unresolved, outside } = analyze(sources())
  assert.deepEqual([...writers].sort(), Object.keys(WRITERS).sort(), '写方集合与登记不符（新增未登记，或登记了却不存在）')
  assert.deepEqual([...unresolved].sort(), Object.keys(UNRESOLVED).sort(), '表名解析不出的 put 与登记不符')
  assert.deepEqual(outside, [], '有 Task 写入不在任务链内')
})

test('门禁自测：检视方的变异各自变红（F043-CODE-001 / CODE-013）', () => {
  const base = `
    export function serializeTaskWrite(s: unknown, id: string, fn: () => unknown) { return fn() }
    async function writeTitle(store: any) { await store.put('tasks', {}) }
    export class S { rename(store: any) { return serializeTaskWrite(store, 'x', () => writeTitle(store)) } }
  `
  const outside = (files: Record<string, string>): string[] => analyze(new Map(Object.entries(files))).outside
  assert.deepEqual(outside({ 'a.ts': base }), [], '对照组：只经链内调用即通过')
  // ① 给已登记的辅助函数新增一个链外调用方
  assert.notDeepEqual(outside({ 'a.ts': `${base}\n export async function sneaky(store: any) { await writeTitle(store) }` }), [])
  // ② 用常量表名写；③ 用双引号写
  assert.notDeepEqual(outside({ 'b.ts': `const T = 'tasks'\n export async function viaConst(store: any) { await store.put(T, {}) }` }), [])
  assert.notDeepEqual(outside({ 'c.ts': 'export async function dq(store: any) { await store.put("tasks", {}) }' }), [])
  // ④ 表名解析不出：进 unresolved（须登记）
  assert.deepEqual([...analyze(new Map([['d.ts', 'export async function dyn(store: any, t: string) { await store.put(t, {}) }']])).unresolved], ['d.ts:dyn'])
  // ⑤ CODE-013：服务方法去掉链、经**同名** Remote 门面暴露——门面调用不解析到服务方法，不能当成递归放过
  const service = `export class Policy { constructor(private readonly store: any) {}\n async setTaskRedLines(id: string) { await this.store.put('tasks', { id }) } }`
  const facade = `export class Remote { constructor(private readonly core: any) {}\n async setTaskRedLines(input: { id: string }) { return this.core.policy.setTaskRedLines(input.id) } }`
  assert.notDeepEqual(outside({ 'policy.ts': service, 'remote.ts': facade }), [], '同名门面转发不得掩盖链外写入')
  // ⑥ 已登记写方经链调用 → 通过（对照：门面存在不影响正确的写方）
  const chained = `import { serializeTaskWrite } from './chain.ts'\n export class Policy { constructor(private readonly store: any) {}\n setTaskRedLines(id: string) { return serializeTaskWrite(this.store, id, async () => { await this.store.put('tasks', { id }) }) } }`
  assert.deepEqual(outside({ 'chain.ts': 'export function serializeTaskWrite(s: unknown, id: string, fn: () => unknown) { return fn() }', 'policy.ts': chained, 'remote.ts': facade }), [])
  // ⑦ 函数被当作值传出（const f = writeTitle）→ 调用链判不了，视为链外
  assert.notDeepEqual(outside({ 'a.ts': `${base}\n export const f = writeTitle` }), [])
  // ⑧ 解构出来的 put
  assert.notDeepEqual(outside({ 'e.ts': "export async function destructured(store: any) { const { put } = store; await put('tasks', {}) }" }), [])
  // ⑨ 跨文件导入的辅助函数：导入方在链内即通过、在链外即红
  const helper = "export async function writeFlags(store: any) { await store.put('tasks', {}) }"
  const okUse = "import { writeFlags } from './helper.ts'\n import { serializeTaskWrite } from './chain.ts'\n export function pin(store: any) { return serializeTaskWrite(store, 'x', () => writeFlags(store)) }"
  const chain = 'export function serializeTaskWrite(s: unknown, id: string, fn: () => unknown) { return fn() }'
  assert.deepEqual(outside({ 'helper.ts': helper, 'use.ts': okUse, 'chain.ts': chain }), [])
  assert.notDeepEqual(outside({ 'helper.ts': helper, 'use.ts': "import { writeFlags } from './helper.ts'\n export async function bad(store: any) { await writeFlags(store) }" }), [])
})
