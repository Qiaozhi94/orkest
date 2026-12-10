/**
 * F044 T005（IR-002 / NFR-005 / AC-012）—— 契约快照的「字段形状」：用 TypeScript 类型检查器从**源码类型**导出 JSON Schema（2020-12 子集），
 * 不手抄字段与枚举。导出规则（`tests/fixtures/mobile-contract/README.md` 有同一份说明）：
 * - 工作区包里声明的、无类型参数的具名对象类型（interface / 类型别名）进 `$defs`，引用处写 `$ref`；循环引用因此天然收口。
 * - 字符串 / 数字字面量联合 → `enum`（值按字典序排，不随类型 id 漂移）；单个字面量 → `const`；`boolean` → `type: boolean`。
 * - 可选属性（`?:`）不进 `required`；`| null` → `anyOf` 加 `{type:'null'}`；索引签名（`Record<string, X>`）→ `additionalProperties: X`。
 * - 对象不写 `additionalProperties`（多出的字段忽略，NFR-005）；对象联合若有一个属性在每个分支都是互不相同的字面量，记为 `x-discriminator`。
 * - `unknown` / `any` → `{}`（任意值）；`Record<string, never>` → `additionalProperties: false`（不许带字段）；函数类型不该出现在边界上，出现即抛错。
 * - 虚拟入口有任何类型诊断即抛错：解析不到的导入会静默变成 `any`，形状因此失真。
 */
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

export type Schema = { readonly [key: string]: unknown }

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')

/** 一个契约：名字（`$defs` 键）与求值它的 TypeScript 类型表达式（在 `entryImports` 的上下文里）。 */
export interface ContractType {
  readonly name: string
  readonly type: string
}

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const canonical = (s: unknown): string => JSON.stringify(s)

function compilerOptions(): ts.CompilerOptions {
  const configPath = join(REPO_ROOT, 'tsconfig.json')
  const read = ts.readConfigFile(configPath, ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, REPO_ROOT, undefined, configPath)
  return { ...parsed.options, noEmit: true }
}

/** 建一个只含虚拟入口文件的 Program：入口里第 i 个契约写成 `export type C_<i> = <type>`。 */
function programOf(entryDir: string, imports: string, contracts: readonly ContractType[]): { checker: ts.TypeChecker; entry: ts.SourceFile } {
  const entryPath = join(entryDir, '__mobile_contract_entry__.ts')
  const text = `${imports}\n${contracts.map((c, i) => `export type C_${i} = ${c.type}`).join('\n')}\n`
  const options = compilerOptions()
  const host = ts.createCompilerHost(options)
  const { getSourceFile, fileExists, readFile } = host
  host.getSourceFile = (file, lang, ...rest) => (file === entryPath ? ts.createSourceFile(file, text, lang) : getSourceFile.call(host, file, lang, ...rest))
  host.fileExists = file => file === entryPath || fileExists.call(host, file)
  host.readFile = file => (file === entryPath ? text : readFile.call(host, file))
  const program = ts.createProgram([entryPath], options, host)
  const entry = program.getSourceFile(entryPath)
  if (entry === undefined) throw new Error('契约入口文件没有进 Program')
  // 解析不到的导入会静默变成 any（形状全变成「任意值」）：入口有任何诊断即失败。
  const diagnostics = [...program.getSyntacticDiagnostics(entry), ...program.getSemanticDiagnostics(entry)]
  if (diagnostics.length > 0) throw new Error(`契约入口有类型错误：${diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('; ')}`)
  return { checker: program.getTypeChecker(), entry }
}

const isLiteral = (t: ts.Type): t is ts.LiteralType => (t.flags & (ts.TypeFlags.StringLiteral | ts.TypeFlags.NumberLiteral)) !== 0
const isBoolLiteral = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.BooleanLiteral) !== 0
const boolValue = (checker: ts.TypeChecker, t: ts.Type): boolean => checker.typeToString(t) === 'true'

class SchemaBuilder {
  readonly defs = new Map<string, Schema>()
  private readonly names = new Map<string, string>() // 声明位置 → $defs 键
  private readonly checker: ts.TypeChecker
  private readonly at: ts.Node
  constructor(checker: ts.TypeChecker, at: ts.Node) { this.checker = checker; this.at = at }

  /** 工作区源码里声明的、无类型参数的具名对象类型（枚举、原始类型别名不算）。 */
  private nameOf(t: ts.Type): string | undefined {
    const alias = t.aliasSymbol !== undefined && (t.aliasTypeArguments === undefined || t.aliasTypeArguments.length === 0) ? t.aliasSymbol : undefined
    const iface = (t.flags & ts.TypeFlags.Object) !== 0 && ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Interface) !== 0 ? t.symbol : undefined
    const sym = alias ?? iface
    const decl = sym?.declarations?.[0]
    if (sym === undefined || decl === undefined) return undefined
    const file = decl.getSourceFile().fileName
    if (!file.startsWith(join(REPO_ROOT, 'packages')) || file.includes('node_modules') || file === this.at.getSourceFile().fileName) return undefined
    if (iface !== undefined && alias === undefined && ((t as ts.InterfaceType).typeParameters?.length ?? 0) > 0) return undefined
    const stripped = this.withoutNullish(t)
    if (stripped.every(m => isLiteral(m) || isBoolLiteral(m) || (m.flags & ts.TypeFlags.Object) === 0) && (t.flags & ts.TypeFlags.Intersection) === 0) return undefined
    const key = `${file}:${decl.pos}`
    const known = this.names.get(key)
    if (known !== undefined) return known
    let name = sym.name
    for (let n = 2; [...this.names.values()].includes(name); n++) name = `${sym.name}_${n}`
    this.names.set(key, name)
    return name
  }

  private withoutNullish(t: ts.Type): ts.Type[] {
    const members = t.isUnion() ? t.types : [t]
    return members.filter(m => (m.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)) === 0)
  }

  /** 引用处：具名类型写 `$ref`（首次遇到时生成定义），其余内联。 */
  ref(t: ts.Type): Schema {
    const name = this.nameOf(t)
    if (name === undefined) return this.inline(t)
    if (!this.defs.has(name)) {
      this.defs.set(name, {}) // 占位：自引用时不再展开
      this.defs.set(name, { title: name, ...this.inline(t) })
    }
    return { $ref: `#/$defs/${name}` }
  }

  inline(t: ts.Type): Schema {
    const nullable = t.isUnion() && t.types.some(m => (m.flags & ts.TypeFlags.Null) !== 0)
    const members = this.withoutNullish(t)
    const base = members.length === 1 ? this.single(members[0]!) : this.union(members)
    return nullable ? { anyOf: [base, { type: 'null' }] } : base
  }

  private union(members: readonly ts.Type[]): Schema {
    const bools = members.filter(isBoolLiteral)
    const rest = members.filter(m => !isBoolLiteral(m))
    const parts: Schema[] = []
    if (bools.length === 2) parts.push({ type: 'boolean' })
    else for (const b of bools) parts.push({ const: boolValue(this.checker, b) })
    const literals = rest.filter(isLiteral)
    if (literals.length > 0) {
      const values = literals.map(l => l.value)
      parts.push(values.every(v => typeof v === 'string') ? { enum: [...values as string[]].sort(byString) } : { enum: [...values].sort((a, b) => Number(a) - Number(b)) })
    }
    const others = rest.filter(m => !isLiteral(m)).map(m => this.ref(m))
    parts.push(...others.sort((a, b) => byString(canonical(a), canonical(b))))
    if (parts.length === 1) return parts[0]!
    const disc = this.discriminatorOf(rest.filter(m => !isLiteral(m)))
    return { anyOf: parts, ...(disc === undefined || bools.length > 0 || literals.length > 0 ? {} : { 'x-discriminator': disc }) }
  }

  /** 每个分支都有、都是必填、都是互不相同的单个字面量的属性名（取字典序第一个）。 */
  private discriminatorOf(members: readonly ts.Type[]): string | undefined {
    if (members.length < 2) return undefined
    const names = this.checker.getPropertiesOfType(members[0]!).map(p => p.name).sort(byString)
    return names.find(name => {
      const values = members.map(m => {
        const p = this.checker.getPropertyOfType(m, name)
        if (p === undefined || (p.flags & ts.SymbolFlags.Optional) !== 0) return undefined
        const pt = this.checker.getTypeOfSymbolAtLocation(p, this.at)
        return isLiteral(pt) ? String(pt.value) : isBoolLiteral(pt) ? String(boolValue(this.checker, pt)) : undefined
      })
      return values.every(v => v !== undefined) && new Set(values).size === values.length
    })
  }

  private single(t: ts.Type): Schema {
    const f = t.flags
    if ((f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return {}
    if ((f & ts.TypeFlags.Never) !== 0) return { not: {} } // `Record<string, never>`：一个字段都不许有
    if ((f & ts.TypeFlags.String) !== 0) return { type: 'string' }
    if ((f & ts.TypeFlags.Number) !== 0) return { type: 'number' }
    if ((f & ts.TypeFlags.Boolean) !== 0) return { type: 'boolean' }
    if ((f & ts.TypeFlags.TemplateLiteral) !== 0) return { type: 'string', 'x-template': this.checker.typeToString(t) }
    if (isLiteral(t)) return { const: t.value }
    if (isBoolLiteral(t)) return { const: boolValue(this.checker, t) }
    if (t.isUnion()) return this.union(this.withoutNullish(t))
    if (this.checker.isArrayType(t) || this.checker.isTupleType(t)) {
      const args = this.checker.getTypeArguments(t as ts.TypeReference)
      return { type: 'array', items: args.length === 1 ? this.ref(args[0]!) : this.union(args) }
    }
    if ((f & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0) return this.object(t)
    throw new Error(`契约形状不认识的类型：${this.checker.typeToString(t)}`)
  }

  private object(t: ts.Type): Schema {
    if (t.getCallSignatures().length > 0) throw new Error(`契约边界上出现函数类型：${this.checker.typeToString(t)}`)
    const props = this.checker.getPropertiesOfType(t)
    const index = this.checker.getIndexInfosOfType(t).find(i => (i.keyType.flags & ts.TypeFlags.String) !== 0)
    const properties: Record<string, Schema> = {}
    const required: string[] = []
    for (const p of [...props].sort((a, b) => byString(a.name, b.name))) {
      const pt = this.checker.getTypeOfSymbolAtLocation(p, this.at)
      if ((p.flags & ts.SymbolFlags.Method) !== 0 || pt.getCallSignatures().length > 0) throw new Error(`契约边界上出现方法：${p.name}`)
      properties[p.name] = this.ref(pt)
      if ((p.flags & ts.SymbolFlags.Optional) === 0) required.push(p.name)
    }
    return {
      type: 'object',
      ...(props.length === 0 ? {} : { properties, required }),
      ...(index === undefined ? {} : { additionalProperties: (index.type.flags & ts.TypeFlags.Never) !== 0 ? false : this.ref(index.type) }),
    }
  }
}

/**
 * 导出一组契约的 JSON Schema（一个文档：每个契约与它引用到的具名类型都在 `$defs` 里，键按字典序）。
 * @param entryDir - 虚拟入口文件所在目录（`imports` 里的相对路径按它解析）。
 */
export function contractSchemaOf(entryDir: string, imports: string, contracts: readonly ContractType[]): Schema {
  const { checker, entry } = programOf(entryDir, imports, contracts)
  const builder = new SchemaBuilder(checker, entry)
  const roots = new Map<string, Schema>()
  for (const [i, c] of contracts.entries()) {
    const alias = entry.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === `C_${i}`)
    if (alias === undefined) throw new Error(`契约 ${c.name} 没有进入口文件`)
    const root = builder.ref(checker.getTypeAtLocation(alias.name))
    roots.set(c.name, root)
  }
  // 契约名与具名类型同名时根就是那条定义；否则加一条别名定义（如 `StartRoomResult`）。
  for (const [name, root] of roots) {
    if (root.$ref === `#/$defs/${name}`) continue
    if (builder.defs.has(name)) throw new Error(`契约名 ${name} 与一个不同的具名类型撞名`)
    builder.defs.set(name, { title: name, ...root })
  }
  const defs = Object.fromEntries([...builder.defs.entries()].sort(([a], [b]) => byString(a, b)))
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', $defs: defs }
}

/** 仓库根相对路径（快照里只写这个，不写本机绝对路径）。 */
export const repoRelative = (abs: string): string => relative(REPO_ROOT, abs)
