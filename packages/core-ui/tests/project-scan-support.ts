/**
 * F042 T005（`FR-004`、design §8「静态扫描」）—— 项目视图静态扫描的 AST 工具（被 `project-baseline-style.test.ts` 使用，本身不是测试）。
 * - 原生控件（`input` / `button` / `select` / `textarea`）的候选类：自身 `className` 与最近的带类祖先（无类包装元素穿透）；
 * - 候选类取法：字符串字面量按空白切；表达式取其中全部字符串字面量与模板字面量静态片段；标识符在所在函数作用域里找 `const` 初始化递归取；
 * - 样式表里每个类能不能「直接命中控件」：`.cls`（控件自带类）或 `.cls <控件标签>`（类 + 控件标签）。
 * - F042-CODE-004：静态扫描 1 按「选择器能不能真的命中这个控件」判：从右往左逐个复合选择器对控件与它的 JSX 祖先链核对
 *   标签、类与属性限定（`input[type="text"]` 只认 type=text），`>` 只认直接父元素、后代组合符可隔级，兄弟组合符不算。
 */
import ts from 'typescript'

export const CONTROL_TAGS: ReadonlySet<string> = new Set(['input', 'button', 'select', 'textarea'])

export interface ControlSite {
  readonly file: string
  readonly line: number
  readonly tag: string
  /** 控件自身的候选类；`undefined` = 没写 className；`null` = 写了但取不到（无法判定）。 */
  readonly own: readonly string[] | null | undefined
  /** 最近的带类祖先的候选类（`null` = 祖先的 className 无法判定；没有带类祖先为 `undefined`）。 */
  readonly ancestor: readonly string[] | null | undefined
  /** 控件上的 `data-*` 属性名（例外表按它认）。 */
  readonly anchors: readonly string[]
  /** 控件自身（选择器主体按它核对）。 */
  readonly element: ElementInfo
  /** JSX 祖先链，从父元素往上；`'opaque'` = 组件元素（渲染出什么 DOM 不知道）。Fragment 不产生 DOM，跳过。 */
  readonly chain: readonly (ElementInfo | 'opaque')[]
}

/** 选择器核对用的元素信息：标签、候选类（`null` = 无法判定）、属性（值 `null` = 动态）。 */
export interface ElementInfo {
  readonly tag: string
  readonly classes: readonly string[] | null
  readonly attrs: ReadonlyMap<string, string | null>
}

const attrOf = (el: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined =>
  el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name)

/** 从一个表达式里取全部静态类名片段；取不到任何东西时返回 null。 */
function classesOfExpression(expr: ts.Node, seen: Set<string>): string[] | null {
  const out: string[] = []
  let opaque = false
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) { out.push(...n.text.split(/\s+/u)); return }
    if (ts.isTemplateExpression(n)) {
      out.push(...n.head.text.split(/\s+/u))
      for (const span of n.templateSpans) { visit(span.expression); out.push(...span.literal.text.split(/\s+/u)) }
      return
    }
    if (ts.isIdentifier(n) && n.text !== 'undefined') {
      const init = constInitializerOf(n, seen)
      if (init === undefined) { opaque = true; return }
      const got = classesOfExpression(init, seen)
      if (got === null) opaque = true
      else out.push(...got)
      return
    }
    // 条件表达式的判定部分、函数调用的被调者不贡献类名，只看值分支 / 参数
    if (ts.isConditionalExpression(n)) { visit(n.whenTrue); visit(n.whenFalse); return }
    if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)) { visit(n.right); return }
    if (ts.isCallExpression(n)) { if (ts.isPropertyAccessExpression(n.expression)) visit(n.expression.expression); n.arguments.forEach(visit); return }
    if (ts.isPropertyAccessExpression(n)) return
    ts.forEachChild(n, visit)
  }
  visit(expr)
  const classes = out.filter(c => c !== '')
  return classes.length === 0 && opaque ? null : classes.length === 0 ? null : classes
}

/** 在标识符所在的各级函数 / 块作用域里找同名 `const` 声明的初始化表达式。 */
function constInitializerOf(id: ts.Identifier, seen: Set<string>): ts.Expression | undefined {
  const key = `${id.getSourceFile().fileName}:${String(id.pos)}`
  if (seen.has(key)) return undefined
  seen.add(key)
  for (let scope: ts.Node | undefined = id.parent; scope !== undefined; scope = scope.parent) {
    if (!(ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isArrowFunction(scope) || ts.isFunctionDeclaration(scope))) continue
    let found: ts.Expression | undefined
    const look = (n: ts.Node): void => {
      if (found !== undefined) return
      if (ts.isVariableDeclarationList(n) && (n.flags & ts.NodeFlags.Const) !== 0) {
        for (const d of n.declarations) if (ts.isIdentifier(d.name) && d.name.text === id.text && d.initializer !== undefined) found = d.initializer
      }
      // 不进嵌套函数（那是别的作用域）
      if (n !== scope && (ts.isArrowFunction(n) || ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n))) return
      ts.forEachChild(n, look)
    }
    ts.forEachChild(scope, look)
    if (found !== undefined) return found
  }
  return undefined
}

/** 一个 JSX 元素的 className 候选类：没写为 undefined，写了取不到为 null。 */
function classesOfElement(el: ts.JsxOpeningLikeElement): readonly string[] | null | undefined {
  const attr = attrOf(el, 'className')
  if (attr === undefined) return undefined
  const init = attr.initializer
  if (init === undefined) return null
  if (ts.isStringLiteral(init)) return init.text.split(/\s+/u).filter(c => c !== '')
  if (ts.isJsxExpression(init) && init.expression !== undefined) return classesOfExpression(init.expression, new Set())
  return null
}

const openingOf = (n: ts.Node): ts.JsxOpeningLikeElement | undefined =>
  ts.isJsxSelfClosingElement(n) ? n : ts.isJsxElement(n) ? n.openingElement : undefined

const isIntrinsic = (el: ts.JsxOpeningLikeElement): boolean => /^[a-z][\w-]*$/u.test(el.tagName.getText())

function elementInfoOf(el: ts.JsxOpeningLikeElement): ElementInfo {
  const attrs = new Map<string, string | null>()
  for (const p of el.attributes.properties) {
    if (!ts.isJsxAttribute(p)) continue
    const name = p.name.getText()
    if (name === 'className') continue
    const init = p.initializer
    const value = init === undefined ? '' : ts.isStringLiteral(init) ? init.text
      : ts.isJsxExpression(init) && init.expression !== undefined && (ts.isStringLiteral(init.expression) || ts.isNoSubstitutionTemplateLiteral(init.expression)) ? init.expression.text : null
    attrs.set(name, value)
  }
  return { tag: el.tagName.getText(), classes: classesOfElement(el) ?? [], attrs }
}

/** 扫一个 tsx 源文件里的全部原生控件。 */
export function controlSitesOf(file: string, source: string): ControlSite[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const sites: ControlSite[] = []
  const visit = (n: ts.Node): void => {
    const el = openingOf(n)
    if (el !== undefined && CONTROL_TAGS.has(el.tagName.getText())) {
      let ancestor: readonly string[] | null | undefined
      const chain: (ElementInfo | 'opaque')[] = []
      for (let p: ts.Node | undefined = n.parent; p !== undefined; p = p.parent) {
        const pe = openingOf(p)
        if (pe === undefined) continue
        chain.push(isIntrinsic(pe) ? elementInfoOf(pe) : 'opaque')
        const cls = classesOfElement(pe)
        if (cls !== undefined && ancestor === undefined) ancestor = cls
      }
      sites.push({
        file,
        line: sf.getLineAndCharacterOfPosition(el.getStart()).line + 1,
        tag: el.tagName.getText(),
        own: classesOfElement(el),
        ancestor,
        anchors: el.attributes.properties.filter(ts.isJsxAttribute).map(a => a.name.getText()).filter(a => a.startsWith('data-')),
        element: elementInfoOf(el),
        chain,
      })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return sites
}

/** 视图文件里的颜色字面量（`#hex`、`rgb(`、`hsl(`）与 `style` 对象里的颜色属性。 */
export function colorViolationsOf(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/iu
  const COLOR_PROP = /^(?:color|background|backgroundColor|borderColor|border(?:Top|Right|Bottom|Left)?Color|outlineColor|fill|stroke|caretColor|textDecorationColor|boxShadow)$/u
  const out: string[] = []
  const at = (n: ts.Node): string => `${file}:${String(sf.getLineAndCharacterOfPosition(n.getStart()).line + 1)}`
  const visit = (n: ts.Node): void => {
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n)) && COLOR.test(n.getText())) out.push(`${at(n)} 颜色字面量 ${n.getText().trim()}`)
    if (ts.isTemplateExpression(n) && [n.head, ...n.templateSpans.map(s => s.literal)].some(p => COLOR.test(p.text))) out.push(`${at(n)} 颜色字面量（模板）`)
    if (ts.isJsxAttribute(n) && n.name.getText() === 'style' && n.initializer !== undefined && ts.isJsxExpression(n.initializer) && n.initializer.expression !== undefined) {
      const obj = n.initializer.expression
      const props = ts.isObjectLiteralExpression(obj) ? obj.properties : []
      for (const p of props) if (p.name !== undefined && COLOR_PROP.test(p.name.getText().replace(/['"]/gu, ''))) out.push(`${at(p)} style 里的颜色属性 ${p.name.getText()}`)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** 从目录外（`../`）导入的值名：`specifier → 名字`（`import type` 与 `type` 修饰的名字不算）。 */
export function outsideImportsOf(file: string, source: string): { readonly specifier: string; readonly name: string; readonly line: number }[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const out: { specifier: string; name: string; line: number }[] = []
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue
    const specifier = st.moduleSpecifier.text
    if (!specifier.startsWith('../')) continue
    const clause = st.importClause
    if (clause === undefined || clause.isTypeOnly) continue
    const line = sf.getLineAndCharacterOfPosition(st.getStart()).line + 1
    if (clause.name !== undefined) out.push({ specifier, name: 'default', line })
    const nb = clause.namedBindings
    if (nb !== undefined && ts.isNamespaceImport(nb)) out.push({ specifier, name: '*', line })
    if (nb !== undefined && ts.isNamedImports(nb)) for (const e of nb.elements) if (!e.isTypeOnly) out.push({ specifier, name: (e.propertyName ?? e.name).text, line })
  }
  return out
}

/** 拆开 CSS 规则：每条规则的选择器列表（逗号在括号外才算分隔）。 */
function selectorsOf(css: string): string[] {
  const out: string[] = []
  for (const m of css.matchAll(/([^{}]+)\{[^{}]*\}/gu)) {
    let depth = 0
    let cur = ''
    for (const ch of m[1]!) {
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += ch
    }
    if (cur.trim() !== '') out.push(cur.trim())
  }
  return out
}

/** 选择器 → 复合选择器序列（按后代 / 子 / 兄弟组合符切；括号内不切）。 */
function compoundsOf(selector: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of selector) {
    if (ch === '(' || ch === '[') depth++
    if (ch === ')' || ch === ']') depth--
    if (depth === 0 && /[\s>+~]/u.test(ch)) { if (cur !== '') out.push(cur); cur = '' } else cur += ch
  }
  if (cur !== '') out.push(cur)
  return out
}

/** 选择器 → 复合选择器与它们之间的组合符（`combinators[i]` 连接 `compounds[i]` 与 `compounds[i + 1]`）。 */
function partsOf(selector: string): { compounds: string[]; combinators: string[] } {
  const compounds: string[] = []
  const combinators: string[] = []
  let depth = 0
  let cur = ''
  let pending = ''
  for (const ch of selector) {
    if (ch === '(' || ch === '[') depth++
    if (ch === ')' || ch === ']') depth--
    if (depth === 0 && /[\s>+~]/u.test(ch)) {
      if (cur !== '') { compounds.push(cur); cur = ''; pending = ' ' }
      if (ch !== ' ' && ch !== '\t' && ch !== '\n') pending = ch
      continue
    }
    if (cur === '' && compounds.length > 0) combinators.push(pending)
    cur += ch
  }
  if (cur !== '') compounds.push(cur)
  return { compounds, combinators }
}

interface Compound { readonly tag?: string; readonly classes: readonly string[]; readonly attrs: readonly { name: string; value?: string }[]; readonly pseudoElement: boolean }

function parseCompound(text: string): Compound {
  const body = text.replace(/:not\([^)]*\)/gu, '')
  const attrs: { name: string; value?: string }[] = []
  for (const m of body.matchAll(/\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]/gu)) {
    const value = m[3] ?? m[4] ?? m[5]
    attrs.push(m[2] === '=' && value !== undefined ? { name: m[1]!, value } : { name: m[1]! })
  }
  const bare = body.replace(/\[[^\]]*\]/gu, '')
  const tag = /^([a-z][\w-]*|\*)/u.exec(bare)?.[1]
  return {
    ...(tag === undefined || tag === '*' ? {} : { tag }),
    classes: [...bare.matchAll(/\.([\w-]+)/gu)].map(m => m[1]!),
    attrs,
    pseudoElement: /::/u.test(bare),
  }
}

const SCOPE = /^\[data-project-(?:surface|dialog)\]$/u

function compoundMatches(c: Compound, el: ElementInfo): boolean {
  if (c.tag !== undefined && c.tag !== el.tag) return false
  if (c.classes.length > 0 && (el.classes === null || !c.classes.every(x => el.classes!.includes(x)))) return false
  return c.attrs.every(a => el.attrs.has(a.name) && (a.value === undefined || el.attrs.get(a.name) === a.value))
}

/**
 * 一条选择器能不能命中这个控件：主体对控件自身，往左按组合符对 JSX 祖先链（`>` 只认直接父元素，后代组合符可隔级，`+` / `~` 不认）。
 * 开头的作用域属性（`[data-project-surface]` / `[data-project-dialog]`）由宿主根元素提供，不在视图文件里，略过；伪元素选择器不算命中控件本身。
 */
export function selectorMatchesSite(selector: string, site: ControlSite): boolean {
  const { compounds, combinators } = partsOf(selector)
  if (compounds.length > 1 && SCOPE.test(compounds[0]!)) { compounds.shift(); combinators.shift() }
  const parsed = compounds.map(parseCompound)
  const subject = parsed[parsed.length - 1]
  if (subject === undefined || subject.pseudoElement || !compoundMatches(subject, site.element)) return false
  const match = (i: number, from: number): boolean => {
    if (i < 0) return true
    const comb = combinators[i]
    const c = parsed[i]!
    if (comb === '>') {
      const el = site.chain[from]
      return el !== undefined && el !== 'opaque' && compoundMatches(c, el) && match(i - 1, from + 1)
    }
    if (comb !== ' ') return false
    for (let k = from; k < site.chain.length; k++) {
      const el = site.chain[k]!
      if (el !== 'opaque' && compoundMatches(c, el) && match(i - 1, k + 1)) return true
    }
    return false
  }
  return match(parsed.length - 2, 0)
}

const hasClass = (compound: string, cls: string): boolean => new RegExp(`\\.${cls}(?![\\w-])`, 'u').test(compound)
const isControlCompound = (compound: string): boolean => /^(?:input|button|select|textarea)(?![\w-])/u.test(compound)

/**
 * 样式表里的类按「能不能直接命中控件」分两种：
 * - `self`：某条选择器的主体（最后一个复合选择器）带这个类——控件自带它即被样式命中（如 `.pane-action`、`.tree-node.dir`）；
 * - `descendant`：某条选择器形如 `.cls … <控件标签>`（主体是控件标签、前面某个复合选择器带这个类，如 `.fm-field input`、`.sp-head > button`、
 *   `.dir-tools > label > input[type="checkbox"]`）。
 * 只出现在其它位置的类（容器，如 `.sp-main`）两种都不是。
 */
export function controlClassKinds(css: string, cls: string): { readonly self: boolean; readonly descendant: boolean } {
  let self = false
  let descendant = false
  for (const sel of selectorsOf(css)) {
    const parts = compoundsOf(sel)
    // `:not(...)` 里的类不算命中（`button:not(.pane-action)` 命中的恰恰是不带它的控件）
    const subject = (parts[parts.length - 1] ?? '').replace(/:not\([^)]*\)/gu, '')
    if (hasClass(subject, cls)) self = true
    if (parts.length >= 2 && isControlCompound(subject) && parts.slice(0, -1).some(p => hasClass(p.replace(/:not\([^)]*\)/gu, ''), cls))) descendant = true
  }
  return { self, descendant }
}

/** 全部原生元素（小写标签）上出现过的类：`类 → 用它的标签集合`（判断一个类是控件类还是容器类）。 */
export function classUsageOf(file: string, source: string, into: Map<string, Set<string>>): void {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const visit = (n: ts.Node): void => {
    const el = openingOf(n)
    if (el !== undefined && /^[a-z]/u.test(el.tagName.getText())) {
      for (const c of classesOfElement(el) ?? []) {
        const tags = into.get(c) ?? new Set<string>()
        tags.add(el.tagName.getText())
        into.set(c, tags)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
}


/**
 * 静态扫描 1 的判定：控件要被某条**真能命中它**的选择器（`selectorMatchesSite`）覆盖，且这条选择器里带登记表里的类。
 * 返回没被覆盖的控件（`文件:行 <标签> 原因`）。
 */
export function unstyledControlsOf(
  views: readonly (readonly [string, string])[],
  css: string,
  registered: ReadonlySet<string>,
  exceptions: readonly { readonly file: string; readonly anchor: string }[] = [],
): { readonly bad: string[]; readonly count: number } {
  const rules = selectorsOf(css).filter(sel => parseCompoundsClasses(sel).some(c => registered.has(c)))
  const bad: string[] = []
  let count = 0
  for (const [file, src] of views) {
    for (const site of controlSitesOf(file, src)) {
      count++
      const excepted = exceptions.some(e => e.file === file && site.anchors.includes(e.anchor))
      if (excepted || rules.some(sel => selectorMatchesSite(sel, site))) continue
      const why = site.own === null || (site.own === undefined && site.ancestor === null) ? '类名无法判定'
        : `自身类 ${JSON.stringify(site.own ?? [])}、最近带类祖先 ${JSON.stringify(site.ancestor ?? [])}：没有带登记类、且标签 / 属性 / 组合符都相符的选择器`
      bad.push(`${file}:${String(site.line)} <${site.tag}> ${why}`)
    }
  }
  return { bad, count }
}

/** 选择器里（`:not(...)` 之外）出现的全部类。 */
const parseCompoundsClasses = (selector: string): string[] => partsOf(selector).compounds.flatMap(c => parseCompound(c).classes)
