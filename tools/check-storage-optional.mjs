#!/usr/bin/env node
/**
 * storage domain「新增字段一律 optional」门禁（F033 D-016 / `FR-003`，静默失效清单 #2）。
 *
 * 为什么要有门禁：新增必填字段编译、测试都过，旧记录却过不了新 schema，重启时被
 * `invalidRecords: 'backup-and-skip'` 挪成 `.bak`——历史数据静默消失。这条约束此前只有文档防护。
 *
 * 判据（design §2「D-016」）：
 * - 覆盖 Orkest 全部 storage domain（{@link DOMAINS}）；`packages/*\/src` 里出现标识符 `defineDomain`（调用、别名导入
 *   `import { defineDomain as dd }`、`const dd = defineDomain` 都算，F033-CODE-035）而清单无对应文件即红。
 * - 基准是入库快照 `packages/core-storage/schema-fields.json`（`<domain>.<table>.<path>` → required / optional），
 *   不用 git 历史：`ci:local` 在干净目录里跑，历史不一定可得；快照的改动在 diff 里可检视。
 * - 已有表里快照没有的路径必须 optional（祖先路径本身是新增时不再追究子路径）；快照里 optional、现在 required 也红。
 *   快照里没有的整张表豁免（新表没有旧记录）；删除字段、required 改 optional 放行。
 * - 内省只用 zod 4 公开 API：`safeParse(undefined)` 判 optional，按 `.def.type` 下钻——包装（optional / nullable / readonly /
 *   default / catch …）进 `innerType`，数组进 `element`（路径记 `[]`），对象进 `shape`，pipe（`.transform` / `.pipe`）进
 *   `.in` / `.out`，union 进 `.options`，intersection 进 `.left` / `.right`，`z.lazy` 进 `unwrap()`，值为复合类型的 record
 *   进 `valueType`（路径记 `{}`）。**其余节点 fail closed**（F033-CODE-005）：报违反并写明节点类型，不静默跳过。
 * - 表集合与 `defineDomain` 核对：静态读出登记模块里唯一一处 `defineDomain({ tables })` 的表名与 `domainTable(<导出>)`
 *   实参，与 {@link DOMAINS} 给门禁的表逐张比对（集合相等、同一 schema 对象），写法无法静态判定即红。
 * - **不覆盖**（仍靠人，静默失效清单 #2「防护」列已写明）：新加 `.strict()`（旧记录多出的键被拒）、枚举缩小、
 *   类型与约束收紧（如加 `.min()`）——这三类同样会让旧记录被 backup-and-skip，但快照只记 required / optional，
 *   判不出来（F033-CODE-014）。
 * - **不覆盖**（静态分析的边界，F033-CODE-035）：调用点按源码里是否出现 `defineDomain` 这个词识别——不经这个名字拿到它
 *   （`storage['define' + 'Domain']`，或另一个文件把它包成别名函数再导出、调用方只 import 那个别名）的 domain 识别不到；
 *   登记模块内部只认名为 `defineDomain` 的调用（经别名调用会因「应恰有一处」判红，不会静默放行）。
 * - 例外：快照同目录 `schema-fields.exceptions.json` 逐条 `{ path, reason }`，理由为空判违反。
 *
 * 用法：node tools/check-storage-optional.mjs [--update]
 * 退出码 0 = 通过；1 = 有违反（`--update` 只在通过时写快照，避免把违反固化进基准）。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

/** 快照与例外文件（相对仓库根）。 */
export const SNAPSHOT = "packages/core-storage/schema-fields.json";
export const EXCEPTIONS = "packages/core-storage/schema-fields.exceptions.json";

/**
 * Orkest 的全部 storage domain。新增 domain 时在这里登记一行（门禁会核对 `defineDomain` 调用点）。
 * `tables` 从模块导出里取出 `{ 表名: zod 对象 schema }`。
 */
export const DOMAINS = [
  { domain: "orkest_core", module: "packages/core-storage/src/schema.ts", tables: (m) => m.recordSchemas },
  { domain: "orkest_executor", module: "packages/executor-shared/src/owned-session.ts", tables: (m) => ({ owned_sessions: m.ownedSessionRecordSchema }) },
  { domain: "orkest_artifact", module: "packages/artifact/src/schema.ts", tables: (m) => m.artifactRecordSchemas },
  { domain: "orkest_evidence", module: "packages/evidence/src/schema.ts", tables: (m) => m.evidenceRecordSchemas },
  { domain: "orkest_executor_opencode", module: "packages/executor-opencode/src/effort/store.ts", tables: (m) => m.effortRecordSchemas },
  { domain: "orkest_notify", module: "packages/notify/src/schema.ts", tables: (m) => m.notifyRecordSchemas },
];

/** 不含子结构的叶子节点（`transform` 只是函数，不约束落盘形状）。 */
const LEAVES = new Set(["string", "number", "int", "bigint", "boolean", "date", "symbol", "undefined", "null", "void", "any", "unknown", "never", "nan", "literal", "enum", "template_literal", "transform"]);
/** 只包一层 `innerType` 的包装节点：在同一路径上继续下钻。 */
const WRAPPERS = new Set(["optional", "nullable", "default", "prefault", "readonly", "catch", "nonoptional"]);
/** 路径深度上限：`z.lazy` 递归 schema 的兜底（超过即判无法内省）。 */
const MAX_DEPTH = 32;

const typeOf = (schema) => schema?.def?.type;

/** 剥掉包装后是否叶子（record 的值是叶子时不展开，路径保持与旧快照一致）。 */
function isLeaf(schema) {
  let cur = schema;
  while (WRAPPERS.has(typeOf(cur))) cur = cur.def.innerType;
  return LEAVES.has(typeOf(cur));
}

/** 同一路径可能被 union / intersection / pipe 的多个分支各写一次：任一分支 required 即 required。 */
function record(out, at, state) {
  if (out[at] !== "required") out[at] = state;
}

/**
 * 按节点类型下钻（zod 4 公开的 `.def`）。未知节点 fail closed：记一条问题，不静默跳过。
 * @param {{ problems: string[], stack: unknown[] }} ctx
 */
function descend(schema, at, out, ctx) {
  const type = typeOf(schema);
  if (ctx.stack.includes(schema)) return; // z.lazy 递归回到祖先：结构已在外层展开过
  if (ctx.stack.length > MAX_DEPTH) {
    ctx.problems.push(`${at}：嵌套超过 ${MAX_DEPTH} 层，门禁无法内省（fail closed）`);
    return;
  }
  if (LEAVES.has(type)) return;
  ctx.stack.push(schema);
  try {
    if (WRAPPERS.has(type)) descend(schema.def.innerType, at, out, ctx);
    else if (type === "object") for (const [key, child] of Object.entries(schema.def.shape)) walk(child, `${at}.${key}`, out, ctx);
    else if (type === "array") walk(schema.def.element, `${at}[]`, out, ctx);
    else if (type === "record") { if (!isLeaf(schema.def.valueType)) walk(schema.def.valueType, `${at}{}`, out, ctx); }
    else if (type === "pipe") { descend(schema.def.in, at, out, ctx); descend(schema.def.out, at, out, ctx); }
    else if (type === "union") for (const option of schema.def.options) descend(option, at, out, ctx);
    else if (type === "intersection") { descend(schema.def.left, at, out, ctx); descend(schema.def.right, at, out, ctx); }
    else if (type === "lazy") descend(schema.unwrap(), at, out, ctx);
    else ctx.problems.push(`${at}：zod 节点类型「${type ?? "未知"}」门禁无法内省（fail closed）——改用可内省的写法，或在 tools/check-storage-optional.mjs 里支持它`);
  } finally {
    ctx.stack.pop();
  }
}

function walk(schema, at, out, ctx) {
  record(out, at, schema.safeParse(undefined).success ? "optional" : "required");
  descend(schema, at, out, ctx);
}

/**
 * 内省一组表：`{ "<domain>.<table>.<path>": "required" | "optional" }`。
 * 下钻 optional / nullable / default / readonly / catch 等包装，以及 pipe（`.transform` / `.pipe`）的 `.in` / `.out`、
 * union 的 `.options`、intersection 的 `.left` / `.right`、`z.lazy`；record 的值是复合类型时以 `{}` 记路径。
 * 其余节点（tuple / map / set / custom …）fail closed。
 * @param {string} domain 落盘单元名
 * @param {Record<string, any>} tables 表名 → zod schema
 * @param {string[]} [problems] 收集无法内省的节点；不传则遇到即抛错（不允许静默跳过）
 */
export function introspect(domain, tables, problems) {
  const out = {};
  const ctx = { problems: problems ?? [], stack: [] };
  for (const [table, schema] of Object.entries(tables)) {
    if (typeOf(schema) === undefined) ctx.problems.push(`${domain}.${table}：不是 zod schema，无法内省`);
    else descend(schema, `${domain}.${table}`, out, ctx);
  }
  if (problems === undefined && ctx.problems.length > 0) throw new Error(ctx.problems.join("\n"));
  return out;
}

/** `a.b[].c{}` 的祖先路径（不含表级前缀 `domain.table`）。 */
function ancestors(p) {
  const out = [];
  let cur = p;
  for (;;) {
    const cut = Math.max(cur.lastIndexOf("."), cur.endsWith("[]") || cur.endsWith("{}") ? cur.length - 2 : -1);
    if (cut <= 0) break;
    cur = cur.slice(0, cut);
    if (cur.split(".").length < 3) break;
    out.push(cur);
  }
  return out;
}

const tableOf = (p) => p.split(".").slice(0, 2).join(".");

/**
 * 比较当前内省结果与快照。
 * @returns {{ violations: { path: string, message: string }[], allowed: { path: string, reason: string }[] }}
 */
export function compare(snapshot, current, exceptions = []) {
  const knownTables = new Set(Object.keys(snapshot).map(tableOf));
  const reasons = new Map();
  const violations = [];
  for (const e of exceptions) {
    if (typeof e.reason !== "string" || e.reason.trim() === "") violations.push({ path: e.path, message: `${e.path} 例外缺理由（${EXCEPTIONS}）` });
    else reasons.set(e.path, e.reason.trim());
  }
  const allowed = [];
  const flag = (p, message) => {
    if (reasons.has(p)) allowed.push({ path: p, reason: reasons.get(p) });
    else violations.push({ path: p, message });
  };
  for (const [p, state] of Object.entries(current)) {
    if (!knownTables.has(tableOf(p))) continue;
    const before = snapshot[p];
    if (before === undefined) {
      if (state === "required" && !ancestors(p).some((a) => snapshot[a] === undefined)) flag(p, `${p} 新增字段须 optional`);
    } else if (before === "optional" && state === "required") {
      flag(p, `${p} 原为 optional、现为 required：旧记录可能缺它`);
    }
  }
  return { violations, allowed };
}

/** 扫 `packages/*\/src` 里出现标识符 `defineDomain` 的文件（相对仓库根；含别名导入 / 赋值，F033-CODE-035）。 */
export function defineDomainSites(root) {
  const packages = path.join(root, "packages");
  const out = [];
  const visit = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(p);
      else if (/\.(ts|tsx|mts)$/.test(entry.name) && /\bdefineDomain\b/.test(fs.readFileSync(p, "utf8"))) out.push(path.relative(root, p));
    }
  };
  for (const pkg of fs.existsSync(packages) ? fs.readdirSync(packages, { withFileTypes: true }) : []) {
    if (pkg.isDirectory()) visit(path.join(packages, pkg.name, "src"));
  }
  return out.sort();
}

const strip = (e) => {
  let cur = e;
  while (cur && (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur) || ts.isTypeAssertionExpression(cur))) cur = cur.expression;
  return cur;
};

/** 同文件顶层 `const X = <init>` 的初始化式（找不到返回 undefined）。 */
function localInit(sf, name) {
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer && strip(d.initializer);
  }
  return undefined;
}

/** 把 `X` / `X.y` / `X['y']` 按模块导出求值（解析不了返回 undefined）。 */
function exportValue(expr, mod) {
  const e = strip(expr);
  if (ts.isIdentifier(e)) return mod[e.text];
  const base = ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) ? exportValue(e.expression, mod) : undefined;
  if (base === undefined || base === null) return undefined;
  if (ts.isPropertyAccessExpression(e)) return base[e.name.text];
  const arg = strip(e.argumentExpression);
  return ts.isStringLiteralLike(arg) ? base[arg.text] : undefined;
}

/** 表名表达式求值：字面量、模块导出的常量，或同文件 `const X = '…'`。 */
function keyValue(expr, sf, mod) {
  const e = strip(expr);
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isIdentifier(e)) {
    if (typeof mod[e.text] === "string") return mod[e.text];
    const init = localInit(sf, e.text);
    if (init && ts.isStringLiteralLike(init)) return init.text;
  }
  return undefined;
}

/**
 * 静态读出模块里唯一一处 `defineDomain({ tables: { … } })` 的表：`{ tables: Map<表名, schema | undefined>, problems }`。
 * schema 取自 `domainTable(<表达式>)` 的实参，按模块导出求值；求不出值记为 undefined（调用方据此判「无法核对」）。
 * 写法无法静态判定（展开、计算键求不出、tables 不是对象字面量）一律记问题，不猜。
 */
export function declaredTables(file, mod) {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const calls = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = strip(node.expression);
      if ((ts.isIdentifier(callee) && callee.text === "defineDomain") || (ts.isPropertyAccessExpression(callee) && callee.name.text === "defineDomain")) calls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const rel = file;
  if (calls.length !== 1) return { tables: undefined, problems: [`${rel}：应恰有一处 defineDomain(…) 调用，实际 ${calls.length} 处，无法核对表集合`] };
  const problems = [];
  const spec = strip(calls[0].arguments[0]);
  if (!spec || !ts.isObjectLiteralExpression(spec)) return { tables: undefined, problems: [`${rel}：defineDomain 的实参不是对象字面量，无法核对表集合`] };
  const prop = spec.properties.find((p) => ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === "tables");
  let obj = prop && strip(prop.initializer);
  if (obj && ts.isIdentifier(obj)) obj = localInit(sf, obj.text);
  if (!obj || !ts.isObjectLiteralExpression(obj)) return { tables: undefined, problems: [`${rel}：defineDomain 的 tables 不是对象字面量（或同文件常量），无法核对表集合`] };
  const tables = new Map();
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) { problems.push(`${rel}：defineDomain 的 tables 含无法静态判定的条目（${ts.SyntaxKind[p.kind]}）`); continue; }
    const name = ts.isComputedPropertyName(p.name) ? keyValue(p.name.expression, sf, mod) : ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name) ? p.name.text : undefined;
    if (name === undefined) { problems.push(`${rel}：defineDomain 的表名 ${p.name.getText(sf)} 无法静态求值`); continue; }
    const value = strip(p.initializer);
    const arg = ts.isCallExpression(value) && ts.isIdentifier(strip(value.expression)) && strip(value.expression).text === "domainTable" ? value.arguments[0] : undefined;
    tables.set(name, arg === undefined ? undefined : exportValue(arg, mod));
  }
  return { tables, problems };
}

/**
 * 核对 {@link DOMAINS} 给门禁的表与 `defineDomain` 实际声明的表：集合相等、且每张表是同一个 schema 对象。
 * @returns {string[]} 问题列表
 */
export function crossCheckTables(d, file, mod, tables) {
  const { tables: declared, problems } = declaredTables(file, mod);
  if (declared === undefined) return problems;
  const out = [...problems];
  for (const [name, schema] of declared) {
    if (!(name in tables)) out.push(`${d.domain}.${name}：defineDomain 声明了这张表，但 DOMAINS 的 tables 没有给门禁内省`);
    else if (schema === undefined) out.push(`${d.domain}.${name}：defineDomain 里这张表的 schema 无法静态核对（须写成 domainTable(<模块导出>)）`);
    else if (schema !== tables[name]) out.push(`${d.domain}.${name}：门禁内省的 schema 与 defineDomain 实际使用的不是同一个对象`);
  }
  for (const name of Object.keys(tables)) if (!declared.has(name)) out.push(`${d.domain}.${name}：DOMAINS 列了这张表，但 defineDomain 没有声明它`);
  return out;
}

/**
 * 按 {@link DOMAINS} 内省整个仓库（`module` 可为相对仓库根或绝对路径），并与 `defineDomain` 的 tables 核对。
 * @returns {Promise<{ current: Record<string, string>, problems: string[] }>}
 */
export async function introspectRepo(root, domains = DOMAINS) {
  const current = {};
  const problems = [];
  for (const d of domains) {
    const file = path.resolve(root, d.module);
    const mod = await import(pathToFileURL(file).href);
    const tables = d.tables(mod);
    problems.push(...crossCheckTables(d, file, mod, tables).map((m) => m.replace(file, path.relative(root, file))));
    Object.assign(current, introspect(d.domain, tables, problems));
  }
  return { current, problems };
}

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);

/**
 * 校验一个仓库。
 * @param {string} root 仓库根
 * @param {{ domains?: typeof DOMAINS, snapshotFile?: string, exceptionsFile?: string }} [options] 自测用：换 domain 清单与快照位置
 */
export async function verifyStorageOptional(root, options = {}) {
  const domains = options.domains ?? DOMAINS;
  const listed = new Set(domains.map((d) => path.relative(root, path.resolve(root, d.module))));
  const unlisted = defineDomainSites(root).filter((f) => !listed.has(f))
    .map((f) => ({ path: f, message: `${f} 调用了 defineDomain，但未登记进 tools/check-storage-optional.mjs 的 DOMAINS` }));
  const { current, problems } = await introspectRepo(root, domains);
  const opaque = problems.map((message) => ({ path: message.split("：")[0], message }));
  const snapshot = readJson(options.snapshotFile ?? path.join(root, SNAPSHOT), {});
  const { violations, allowed } = compare(snapshot, current, readJson(options.exceptionsFile ?? path.join(root, EXCEPTIONS), []));
  return { violations: [...unlisted, ...opaque, ...violations], allowed, current };
}

/** 把当前内省结果写成快照（键排序，便于 diff）。 */
export function writeSnapshot(file, current) {
  const sorted = Object.fromEntries(Object.keys(current).sort().map((k) => [k, current[k]]));
  fs.writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
}

/**
 * 命令行入口（自测直接调它）。
 * @returns {Promise<number>} 退出码
 */
export async function run({ root, argv = [], domains, snapshotFile, exceptionsFile, log = console.log, error = console.error }) {
  const snapshotPath = snapshotFile ?? path.join(root, SNAPSHOT);
  const { violations, allowed, current } = await verifyStorageOptional(root, { domains, snapshotFile: snapshotPath, exceptionsFile });
  for (const a of allowed) log(`check-storage-optional: 例外放行 ${a.path}——${a.reason}`);
  if (violations.length > 0) {
    error("check-storage-optional: 失败（静默失效清单 #2：storage domain 新增字段一律 optional）");
    for (const v of violations) error(`  - ${v.message}`);
    if (argv.includes("--update")) error("  （有违反，未写快照）");
    return 1;
  }
  if (argv.includes("--update")) {
    writeSnapshot(snapshotPath, current);
    log(`check-storage-optional: 快照已更新（${Object.keys(current).length} 条路径）→ ${path.relative(root, snapshotPath)}`);
  } else {
    log("check-storage-optional: 全部通过");
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(await run({ root: process.cwd(), argv: process.argv.slice(2) }));
}
