#!/usr/bin/env node
/**
 * 插件之间不得 value-import 的门禁（F033 D-015 / `FR-002`，静默失效清单 #5）。
 *
 * 为什么要有门禁：跨插件 value-import 一时能跑，但 bundle 的可拆装前提破了——卸载被引用的插件即崩，
 * 且编译、测试都不报错。这条约束此前只有文档防护，三个执行器曾在六处从插件 `runner-local` 取值。
 *
 * 判据（design §2「D-015：check-plugin-imports 的判据」）：
 * 1. 插件包集合从源码派生：`packages/<p>/src/**` 里有导出名为 `apply` 的导出即为插件包（AST 判定，`applyPageRules` 不算）。
 * 2. 扫描 `packages/*\/src/**\/*.{ts,tsx}`；测试目录不扫（测试为了驱动插件本来就要 import 它）。
 * 3. 违反：对**另一个**包的插件包（含子路径导出）做带值绑定的 `import`、`export … from`、裸 `import '…'`、动态 `import('…')`、
 *    `import x = require('…')`、`createRequire(…)('…')` / `const req = createRequire(…); req('…')`、CJS `require('…')`；
 *    全部 specifier 都是 inline type 或为空（`import { type X } from` / `import {} from`，`export` 同理）**也算**——类型剥离后
 *    留下空 import，运行时照样加载对方插件（F033-CODE-006），须改写为 `import type` / `export type`；
 *    只有 `import type` / `export type` 整句不算；同包自引用不算；相对路径跨进别的插件包同样算。
 *    动态 `import(…)` / `require(…)` / `createRequire(…)(…)` 的实参**不是字符串字面量**（变量、拼接、带插值的模板串）
 *    一律判违反（F033-CODE-035）：落到哪个包静态判不出，放行就是给任意插件开了后门；插件包一栏写「（无法静态判定）」。
 * 4. 豁免：`// orkest:allow-plugin-import: <理由>` 只认紧挨着的上一行独立注释或同行行尾注释，且只作用于那一条引用
 *    （F033-CODE-022：行尾豁免不再连带放行下一行）；理由为空仍判违反；放行的豁免逐条打印。
 * 5. 输出 `<文件>:<行> <被引用的插件包> <值绑定名>`，有违反即非零退出。
 *
 * **不覆盖**（静态分析的边界，仍靠人，F033-CODE-035）：
 * - 豁免注释按**原始行文本**识别，不经词法分析：落在块注释或模板串里、恰好长成 `// orkest:allow-plugin-import: …`
 *   的一行同样会被当成豁免（作用于紧挨着的下一条引用）。
 * - 只认 `import` / `export … from` / `import = require` / 动态 `import()` 与名为 `require`、经 `createRequire` 绑定的函数；
 *   经别的途径拿到的加载函数（如 `const load = require; load(x)`、`globalThis.require`、`module.require`）不识别。
 * - 不追踪重导出链：库包把插件的值转手导出，再由别的插件从库包取值，门禁只看得到「从库包取值」。
 *
 * 用法：node tools/check-plugin-imports.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

export const WAIVER = "orkest:allow-plugin-import:";
/** 全部 specifier 为 inline type 或为空的 import / export：报告里的绑定名占位。 */
export const EMPTY_IMPORT = "（全部 inline type 或空 import，运行时仍加载对方插件：改写为 import type）";
export const EMPTY_EXPORT = "（全部 inline type 或空 export … from，运行时仍加载对方插件：改写为 export type）";
/** 非字面量的动态加载：报告里「被引用的插件包」一栏的占位。 */
export const UNRESOLVED = "（无法静态判定）";
/** 非字面量的动态加载：报告里的原因。 */
export const NON_LITERAL = "实参不是字符串字面量，门禁判不出它加载哪个包（可能是别的插件）——改写成字面量，或写豁免注释说明理由";
const SOURCE_RE = /\.(ts|tsx|mts|cts)$/;

function sourcesOf(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourcesOf(p));
    else if (SOURCE_RE.test(entry.name) && !entry.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const parse = (file) => ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const hasExport = (node) => (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;

/** 一个源文件是否导出名为 `apply` 的值。 */
export function exportsApply(sf) {
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && hasExport(st) && st.name?.text === "apply") return true;
    if (ts.isVariableStatement(st) && hasExport(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === "apply")) return true;
    if (ts.isExportDeclaration(st) && !st.isTypeOnly && st.exportClause && ts.isNamedExports(st.exportClause)
      && st.exportClause.elements.some((e) => !e.isTypeOnly && e.name.text === "apply")) return true;
  }
  return false;
}

/** 列出 `packages/*` 下的包：名字、目录、源文件、是否插件。 */
export function listPackages(root) {
  const base = path.join(root, "packages");
  const out = [];
  for (const entry of fs.existsSync(base) ? fs.readdirSync(base, { withFileTypes: true }) : []) {
    const dir = path.join(base, entry.name);
    const manifest = path.join(dir, "package.json");
    if (!entry.isDirectory() || !fs.existsSync(manifest)) continue;
    const files = sourcesOf(path.join(dir, "src"));
    const parsed = files.map((f) => ({ file: f, sf: parse(f) }));
    out.push({ name: JSON.parse(fs.readFileSync(manifest, "utf8")).name, dir, files: parsed, plugin: parsed.some(({ sf }) => exportsApply(sf)) });
  }
  return out;
}

/** `node:module` 的 `createRequire` 在本文件里的本地名（含别名导入）。 */
function createRequireNames(sf) {
  const names = new Set(["createRequire"]);
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !/^(node:)?module$/.test(st.moduleSpecifier.text)) continue;
    const nb = st.importClause?.namedBindings;
    if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) if ((e.propertyName ?? e.name).text === "createRequire") names.add(e.name.text);
  }
  return names;
}

/** 一个源文件里所有「带值」的模块引用：`{ spec, line, names, node }`（`node` 供豁免注释定位）。 */
export function valueReferences(sf) {
  const refs = [];
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const push = (spec, node, names) => refs.push({ spec, line: lineOf(node), names, node });
  const crNames = createRequireNames(sf);
  /** `createRequire(…)` 调用（含 `module.createRequire(…)` 与别名）。 */
  const isCreateRequire = (e) => ts.isCallExpression(e)
    && ((ts.isIdentifier(e.expression) && crNames.has(e.expression.text)) || (ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "createRequire"));
  // `const req = createRequire(import.meta.url)` 绑定出来的 require 函数名（以及 CJS 的全局 require）。
  const requireNames = new Set(["require"]);
  const collectRequire = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isCreateRequire(node.initializer)) requireNames.add(node.name.text);
    ts.forEachChild(node, collectRequire);
  };
  collectRequire(sf);
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const spec = node.moduleSpecifier.text;
      if (clause === undefined) push(spec, node, ["（裸 import）"]);
      else if (!clause.isTypeOnly) {
        const names = [];
        if (clause.name) names.push(clause.name.text);
        const nb = clause.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) names.push(`* as ${nb.name.text}`);
        if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) if (!e.isTypeOnly) names.push(e.name.text);
        // 全部 specifier 都是 inline type 或为空（`import { type X } from` / `import {} from`）：类型剥离后剩下
        // `import {} from '…'`，运行时照样加载对方模块（F033-CODE-006）。须改写为 `import type`。
        push(spec, node, names.length > 0 ? names : [EMPTY_IMPORT]);
      }
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)
      && ts.isStringLiteralLike(node.moduleReference.expression)) {
      // `import x = require('…')`（F033-CODE-022）。
      push(node.moduleReference.expression.text, node, [`${node.name.text} = require()`]);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.isTypeOnly) {
      const clause = node.exportClause;
      const names = clause === undefined ? ["*"]
        : ts.isNamespaceExport(clause) ? [`* as ${clause.name.text}`]
        : clause.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text);
      // `export { type X } from` / `export {} from` 同理：剥离后的 `export {} from '…'` 仍加载对方模块。
      push(node.moduleSpecifier.text, node, names.length > 0 ? names.map((n) => `export ${n}`) : [EMPTY_EXPORT]);
    } else if (ts.isCallExpression(node)) {
      const arg = node.arguments[0];
      const kind = node.expression.kind === ts.SyntaxKind.ImportKeyword ? "import()"
        // `createRequire(…)('…')` 与 `const req = createRequire(…); req('…')`（F033-CODE-022）。
        : isCreateRequire(node.expression) ? "createRequire()()"
        : ts.isIdentifier(node.expression) && requireNames.has(node.expression.text) ? `${node.expression.text}()`
        : undefined;
      if (arg && kind !== undefined) {
        if (ts.isStringLiteralLike(arg)) push(arg.text, node, [kind]);
        // 实参不是字面量（变量、拼接、带插值的模板串）：落到哪个包静态判不出，fail closed（F033-CODE-035）。
        else push(undefined, node, [`${kind}：${NON_LITERAL}`]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return refs;
}

/** 引用指向哪个包（按包名或相对路径落点）；不认识返回 undefined。 */
function targetOf(spec, file, packages) {
  if (spec.startsWith(".")) {
    const abs = path.resolve(path.dirname(file), spec);
    return packages.find((p) => abs === p.dir || abs.startsWith(p.dir + path.sep));
  }
  return packages.find((p) => spec === p.name || spec.startsWith(`${p.name}/`));
}

const WAIVER_COMMENT = /\/\/\s*orkest:allow-plugin-import:(.*)$/;

/**
 * 一条引用的豁免注释：`{ reason }`（理由可能为空）或 undefined。F033-CODE-022：只认两种位置，且只作用于这一条引用——
 * 1. **紧挨着的上一行是独立注释**（整行只有 `// orkest:allow-plugin-import: …`），且本引用是该行的第一条引用；
 * 2. **同行行尾注释**：引用结束处到 `//` 之间只有空白与 `;` `,` `)` 等收尾符号（同一行后面还有别的语句则不算）。
 * 上一条 import 的行尾豁免不再连带放行下一行。
 */
function waiverOf(sf, ref, firstOnLine) {
  const lines = sf.text.split("\n");
  const start = sf.getLineAndCharacterOfPosition(ref.node.getStart(sf));
  if (firstOnLine) {
    const above = lines[start.line - 1];
    const m = above === undefined ? null : /^\s*\/\/\s*orkest:allow-plugin-import:(.*)$/.exec(above);
    if (m) return { reason: m[1].trim() };
  }
  const end = sf.getLineAndCharacterOfPosition(ref.node.getEnd());
  const rest = lines[end.line].slice(end.character);
  const m = WAIVER_COMMENT.exec(rest);
  if (m && /^[\s;,)\]}]*$/.test(rest.slice(0, m.index))) return { reason: m[1].trim() };
  return undefined;
}

/**
 * 校验一个仓库。
 * @returns {{ violations: object[], waived: object[], plugins: string[] }}
 */
export function verifyPluginImports(root) {
  const packages = listPackages(root);
  const violations = [];
  const waived = [];
  for (const pkg of packages) {
    for (const { file, sf } of pkg.files) {
      const seenLines = new Set();
      for (const ref of valueReferences(sf)) {
        const firstOnLine = !seenLines.has(ref.line);
        seenLines.add(ref.line);
        // spec 为 undefined：非字面量的 import() / require()，判不出落点，一律当违反（可豁免，F033-CODE-035）。
        const target = ref.spec === undefined ? undefined : targetOf(ref.spec, file, packages);
        if (ref.spec !== undefined && (target === undefined || target === pkg || !target.plugin)) continue;
        const hit = { file: path.relative(root, file), line: ref.line, plugin: target?.name ?? UNRESOLVED, names: ref.names };
        const waiver = waiverOf(sf, ref, firstOnLine);
        if (waiver !== undefined && waiver.reason !== "") waived.push({ ...hit, reason: waiver.reason });
        else violations.push({ ...hit, ...(waiver === undefined ? {} : { note: "豁免注释缺理由" }) });
      }
    }
  }
  return { violations, waived, plugins: packages.filter((p) => p.plugin).map((p) => p.name).sort() };
}

const describe = (v) => `${v.file}:${v.line} ${v.plugin} ${v.names.join(", ")}`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { violations, waived } = verifyPluginImports(process.cwd());
  for (const w of waived) console.log(`check-plugin-imports: 豁免放行 ${describe(w)}——${w.reason}`);
  if (violations.length > 0) {
    console.error("check-plugin-imports: 失败（静默失效清单 #5：插件之间不得 value-import；共享纯函数放进不导出 apply 的库包）");
    for (const v of violations) console.error(`  - ${describe(v)}${v.note ? `（${v.note}）` : ""}`);
    process.exit(1);
  }
  console.log("check-plugin-imports: 全部通过");
}
