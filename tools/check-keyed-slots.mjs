#!/usr/bin/env node
/**
 * Core 不依赖 keyed slot 的 fallback 表达能力缺失的门禁（F033 D-017 / `FR-004`，静默失效清单 #3）。
 *
 * 为什么要有门禁：keyed 未命中且 slot 尚有其它 entry 时，上游渲染空 div——用户看到一片空白且无解释。
 * Core 必须对每一种缺失态显式渲染（ADR-0010 决策 4），这条约束此前只有文档防护。
 *
 * 判据（design §2「D-017：check-keyed-slots 的判据」，静态扫描 + 单元测试矩阵）：
 * - 门禁一：core-ui 源码里 `kind: 'keyed'` 声明的 slot 集合，与登记表 `packages/core-ui/src/client/keyed-slots.ts`
 *   的 `KEYED_SLOTS` 键集合必须相等（声明了不登记、登记了不声明都红）。不靠扫 `renderSlot` 调用反查。
 *   判定前先剥 `as` / `satisfies`；座位注册（同时有 `name` 与 `children` 的对象）的 `children` 条目必须能静态判定
 *   ——展开、求不出的计算键、共享常量做条目值、`kind` 不是字面量一律判红（F033-CODE-007）。
 * - 门禁二：缺失态 = 契约 `PLUGIN_CAPABILITY_STATES` 去掉 `available`，再加页面模型自有的 {@link PAGE_STATES}；
 *   每个登记项的 `test` 文件必须在 `assert.*` / `assert(…)` / `expect(…)` 调用的**实参**里出现以该态为值的字符串字面量
 *   （AST 判定，注释与普通字符串里的提及不算）。契约新增状态时门禁随之要求覆盖。
 *
 * **不覆盖**（静态分析的边界，仍靠人，F033-CODE-035）：
 * - 「座位注册」只认 `name` 与 `children` 都以字面属性写在**同一个对象字面量**上的写法。`name` 经展开带入
 *   （`register({ ...SEAT, children: { … } })`）、或整个注册对象来自变量 / 函数返回值时，不当作座位注册，`children`
 *   条目不做逐条静态判定——其中的展开、共享常量做条目值、非字面量 `kind` 都看不到，只剩下面的通用扫描。
 * - 通用扫描只认 `'<slot>': { kind: 'keyed', … }` 这种字面写法；`kind` 经常量、函数返回、跨文件导入的对象给出的声明认不出。
 * - 只扫 `packages/core-ui/src`：别的包声明的 keyed slot 不在门禁一的范围内。
 *
 * 用法：node tools/check-keyed-slots.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

export const CORE_UI_SRC = "packages/core-ui/src";
export const REGISTRY = "packages/core-ui/src/client/keyed-slots.ts";
export const CONTRACT = "packages/contracts/src/plugin-capability-catalog.ts";
/** 页面模型自有的缺失态：读取 availability 失败（`plugin-view-model.ts` 的 `reason: 'query_failed'`）。 */
export const PAGE_STATES = ["query_failed"];

const parse = (file) => ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const keyOf = (name) => (ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined);

/** 剥掉 `as` / `satisfies` / 括号 / 非空断言（F033-CODE-007：`as const` 曾让判定失明）。 */
const strip = (e) => {
  let cur = e;
  while (cur && (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur) || ts.isTypeAssertionExpression(cur))) cur = cur.expression;
  return cur;
};

/** 属性名的静态值：标识符、字符串 / 数字字面量、以字面量为表达式的计算键；其余（`[SLOT]` 等）返回 undefined。 */
function staticKey(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const e = strip(name.expression);
    if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)) return e.text;
  }
  return undefined;
}

/** 对象字面量里 `kind` 的静态值；`'keyed' as const` 先剥再判。 */
function kindOf(obj) {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && staticKey(p.name) === "kind") {
      const v = strip(p.initializer);
      return ts.isStringLiteralLike(v) ? v.text : undefined;
    }
  }
  return undefined;
}

function sourcesOf(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourcesOf(p));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(p);
  }
  return out;
}

/** 同文件顶层 `const X = <init>` 的初始化式（已剥 as / satisfies；找不到返回 undefined）。 */
function localInit(sf, name) {
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer && strip(d.initializer);
  }
  return undefined;
}

/**
 * 座位注册（同时有 `name` 与 `children` 的对象字面量）的 `children` 条目逐一静态判定。
 * 条目必须写成 `'<slot>': { kind: '<字面量>', … }`（允许 `as const` / `satisfies`、字面量计算键、`children` 指向同文件常量）；
 * 展开、计算键求不出、条目值是共享常量 / 调用 / 展开、`kind` 缺失或不是字面量——一律判红，不猜（F033-CODE-007）。
 */
function childrenEntries(sf, rel, declared, problems) {
  const seen = new Set();
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const props = node.properties.filter((p) => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p));
      const named = props.some((p) => staticKey(p.name) === "name");
      const children = props.find((p) => staticKey(p.name) === "children");
      if (named && children) checkChildren(children, sf, rel, declared, problems, seen);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function checkChildren(prop, sf, rel, declared, problems, seen) {
  const where = (node) => `${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
  let obj = ts.isShorthandPropertyAssignment(prop) ? prop.name : strip(prop.initializer);
  if (ts.isIdentifier(obj)) {
    const init = localInit(sf, obj.text);
    if (init === undefined) { problems.push(`${where(prop)}：children 指向的 ${obj.text} 不是同文件常量，无法静态判定（静默失效清单 #3）`); return; }
    obj = init;
  }
  if (!ts.isObjectLiteralExpression(obj)) { problems.push(`${where(prop)}：children 不是对象字面量，无法静态判定（静默失效清单 #3）`); return; }
  if (seen.has(obj)) return;
  seen.add(obj);
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) { problems.push(`${where(p)}：children 含无法静态判定的条目 \`${p.getText(sf)}\`（展开 / 简写 / 方法），逐条写成 '<slot>': { kind: … }`); continue; }
    const name = staticKey(p.name);
    if (name === undefined) { problems.push(`${where(p)}：children 的键 ${p.name.getText(sf)} 无法静态求值，写成字符串字面量`); continue; }
    const value = strip(p.initializer);
    if (!ts.isObjectLiteralExpression(value)) { problems.push(`${where(p)}：${name} 的声明不是对象字面量（\`${p.initializer.getText(sf)}\`），无法静态判定 kind`); continue; }
    if (value.properties.some((q) => !ts.isPropertyAssignment(q) && !ts.isShorthandPropertyAssignment(q))) { problems.push(`${where(p)}：${name} 的声明含展开等无法静态判定的写法`); continue; }
    const kind = kindOf(value);
    if (kind === undefined) { problems.push(`${where(p)}：${name} 的 kind 缺失或不是字符串字面量，无法静态判定`); continue; }
    if (kind === "keyed") declared.add(name);
  }
}

/**
 * core-ui 源码里声明为 keyed 的 slot：`{ slots, problems }`。
 * 1. 座位注册的 `children` 条目逐一静态判定（见 {@link childrenEntries}），判定不了即进 `problems`；
 * 2. 其余位置以 `'<slot>': { kind: 'keyed', … }` 写出的声明照旧收集（剥 as / satisfies、字面量计算键）。
 */
export function scanKeyed(root) {
  const declared = new Set();
  const problems = [];
  for (const file of sourcesOf(path.join(root, CORE_UI_SRC))) {
    const sf = parse(file);
    const rel = path.relative(root, file);
    childrenEntries(sf, rel, declared, problems);
    const visit = (node) => {
      if (ts.isPropertyAssignment(node)) {
        const value = strip(node.initializer);
        const name = staticKey(node.name);
        if (ts.isObjectLiteralExpression(value) && kindOf(value) === "keyed" && name !== undefined) declared.add(name);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { slots: [...declared].sort(), problems };
}

/** 源码里声明为 keyed 的 slot 名（兼容旧接口；判定不了的写法见 {@link scanKeyed} 的 problems）。 */
export function keyedDeclarations(root) {
  return scanKeyed(root).slots;
}

/** 读登记表 `KEYED_SLOTS`：`{ slot: { model, test } }`（路径相对 core-ui 包根）。 */
export function readRegistry(root) {
  const file = path.join(root, REGISTRY);
  if (!fs.existsSync(file)) return undefined;
  const out = {};
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "KEYED_SLOTS") {
      let init = node.initializer;
      while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isParenthesizedExpression(init))) init = init.expression;
      if (init && ts.isObjectLiteralExpression(init)) {
        for (const p of init.properties) {
          if (!ts.isPropertyAssignment(p) || !ts.isObjectLiteralExpression(p.initializer)) continue;
          const entry = {};
          for (const q of p.initializer.properties) {
            if (ts.isPropertyAssignment(q) && ts.isStringLiteralLike(q.initializer)) entry[keyOf(q.name)] = q.initializer.text;
          }
          out[keyOf(p.name)] = entry;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return out;
}

/** 断言调用（`assert(…)` / `assert.x(…)` / `expect(…)` 及其链）实参里出现的全部字符串字面量。 */
export function assertedLiterals(file) {
  const sf = parse(file);
  const out = new Set();
  const isAssertCallee = (expr) => {
    if (ts.isIdentifier(expr)) return expr.text === "assert" || expr.text === "expect";
    if (ts.isPropertyAccessExpression(expr)) return isAssertCallee(expr.expression);
    if (ts.isCallExpression(expr)) return isAssertCallee(expr.expression);
    return false;
  };
  const collect = (node) => {
    if (ts.isStringLiteralLike(node)) out.add(node.text);
    ts.forEachChild(node, collect);
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && isAssertCallee(node.expression)) for (const arg of node.arguments) collect(arg);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** 缺失态集合：契约状态去掉 available，加页面自有态。 */
export async function missingStates(root) {
  const { PLUGIN_CAPABILITY_STATES } = await import(pathToFileURL(path.join(root, CONTRACT)).href);
  return [...PLUGIN_CAPABILITY_STATES.filter((s) => s !== "available"), ...PAGE_STATES];
}

/**
 * 校验一个仓库。
 * @returns {Promise<{ violations: string[], slots: string[], states: string[] }>}
 */
export async function verifyKeyedSlots(root, states) {
  const required = states ?? (await missingStates(root));
  const { slots: declared, problems } = scanKeyed(root);
  const registry = readRegistry(root);
  const violations = [...problems];
  if (registry === undefined) return { violations: [...violations, `缺登记表 ${REGISTRY}`], slots: declared, states: required };
  for (const slot of declared) if (!(slot in registry)) violations.push(`${slot}：声明了 kind: 'keyed' 但未登记进 ${REGISTRY}`);
  for (const slot of Object.keys(registry)) if (!declared.includes(slot)) violations.push(`${slot}：登记了但 core-ui 没有 kind: 'keyed' 的声明`);
  const pkgRoot = path.join(root, "packages/core-ui");
  for (const [slot, entry] of Object.entries(registry)) {
    for (const col of ["model", "test"]) {
      if (typeof entry[col] !== "string" || !fs.existsSync(path.join(pkgRoot, entry[col]))) violations.push(`${slot}：登记表的 ${col} 指向不存在的文件（${entry[col] ?? "未填"}）`);
    }
    if (typeof entry.test !== "string" || !fs.existsSync(path.join(pkgRoot, entry.test))) continue;
    const literals = assertedLiterals(path.join(pkgRoot, entry.test));
    for (const state of required) {
      if (!literals.has(state)) violations.push(`${slot}：${entry.test} 没有以「${state}」为实参的断言（缺失态须显式渲染，静默失效清单 #3）`);
    }
  }
  return { violations, slots: declared, states: required };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { violations, slots, states } = await verifyKeyedSlots(process.cwd());
  if (violations.length > 0) {
    console.error("check-keyed-slots: 失败（静默失效清单 #3：Core 不得依赖 slot fallback 表达能力缺失）");
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log(`check-keyed-slots: 全部通过（${slots.join(", ")} × ${states.join(" / ")}）`);
}
