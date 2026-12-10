// check-plugin-imports 自测（F033 T009 / AC-002）：夹具含插件 / 库两类包，逐条证明会变红；再证明真实仓库为绿。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyPluginImports } from "../check-plugin-imports.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orkest-plugin-imports-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

let seq = 0;
/** 夹具仓库：`plug`（导出 apply 的插件，带子路径 types）、`lib`（只有 applyPageRules 的库）、`user`（被检文件）。 */
function fixture(userSource, extra = {}) {
  const root = path.join(TMP, `r${seq++}`);
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  write("packages/plug/package.json", JSON.stringify({ name: "@x/plug" }));
  write("packages/plug/src/index.ts", "export function apply(ctx: unknown): void {}\nexport const helper = 1\nexport type T = number\n");
  write("packages/plug/src/types.ts", "export interface Shape { a: number }\nexport const value = 1\n");
  write("packages/plug/src/self.ts", "import { helper } from '@x/plug'\nexport const again = helper\n");
  write("packages/lib/package.json", JSON.stringify({ name: "@x/lib" }));
  write("packages/lib/src/index.ts", "export function applyPageRules(): void {}\nexport const util = 2\n");
  write("packages/user/package.json", JSON.stringify({ name: "@x/user" }));
  write("packages/user/src/index.ts", userSource);
  write("packages/user/tests/drive.test.ts", "import { apply } from '@x/plug'\n");
  for (const [rel, text] of Object.entries(extra)) write(rel, text);
  return verifyPluginImports(root);
}
const hits = (r) => r.violations.map((v) => `${v.line} ${v.plugin} ${v.names.join(",")}`);

test("插件集合由 apply 导出派生；applyPageRules 不算", () => {
  assert.deepEqual(fixture("export {}\n").plugins, ["@x/plug"]);
  const reexport = fixture("export {}\n", {
    "packages/re/package.json": JSON.stringify({ name: "@x/re" }),
    "packages/re/src/index.ts": "export { apply } from './service.ts'\n",
    "packages/re/src/service.ts": "export function apply(): void {}\n",
  });
  assert.deepEqual(reexport.plugins, ["@x/plug", "@x/re"]);
});

test("值 import 插件即红（含子路径、默认、命名空间），指出行号、插件包与绑定名", () => {
  const r = fixture([
    "import { helper } from '@x/plug'",
    "import { value } from '@x/plug/types'",
    "import plug from '@x/plug'",
    "import * as ns from '@x/plug'",
    "",
  ].join("\n"));
  assert.deepEqual(hits(r), ["1 @x/plug helper", "2 @x/plug value", "3 @x/plug plug", "4 @x/plug * as ns"]);
  assert.equal(r.violations[0].file, path.join("packages", "user", "src", "index.ts"));
});

test("多行 import 里混着 type specifier 时只报值绑定", () => {
  const r = fixture("import {\n  type T,\n  helper,\n} from '@x/plug'\n");
  assert.deepEqual(hits(r), ["1 @x/plug helper"]);
});

test("export … from、裸 import、动态 import 都算违反", () => {
  const r = fixture("export { helper } from '@x/plug'\nexport * from '@x/plug/types'\nimport '@x/plug'\nexport async function f() { return import('@x/plug') }\n");
  assert.deepEqual(hits(r), ["1 @x/plug export helper", "2 @x/plug export *", "3 @x/plug （裸 import）", "4 @x/plug import()"]);
});

test("相对路径跨进别的插件包同样算", () => {
  assert.deepEqual(hits(fixture("import { helper } from '../../plug/src/index.ts'\n")), ["1 @x/plug helper"]);
});

test("import type、export type 整句、库包、同包自引用、测试目录都不红", () => {
  const r = fixture([
    "import type { T } from '@x/plug'",
    "import type { Shape } from '@x/plug/types'",
    "export type { Shape } from '@x/plug/types'",
    "export type { T as V } from '@x/plug'",
    "import { util, applyPageRules } from '@x/lib'",
    "",
  ].join("\n"));
  assert.deepEqual(r.violations, []);
});

// F033-CODE-006：Node 类型剥离把这些写法留成 `import {} from` / `export {} from`，运行时照样加载对方插件。
test("全部 specifier 为 inline type、空 named import、空 export … from 都红，提示改写为 import type / export type", () => {
  const r = fixture([
    "import { type T as U, type Shape } from '@x/plug/types'",
    "import {} from '@x/plug'",
    "export { type T as V } from '@x/plug'",
    "export {} from '@x/plug/types'",
    "",
  ].join("\n"));
  assert.deepEqual(r.violations.map((v) => `${v.line} ${v.plugin}`), ["1 @x/plug", "2 @x/plug", "3 @x/plug", "4 @x/plug"]);
  assert.match(r.violations[0].names[0], /改写为 import type/);
  assert.match(r.violations[1].names[0], /改写为 import type/);
  assert.match(r.violations[2].names[0], /改写为 export type/);
});

test("豁免：写了理由放行并列出；理由为空仍红", () => {
  const ok = fixture("// orkest:allow-plugin-import: 过渡期，T999 移除\nimport { helper } from '@x/plug'\nimport { value } from '@x/plug/types' // orkest:allow-plugin-import: 同上\n");
  assert.deepEqual(ok.violations, []);
  assert.deepEqual(ok.waived.map((w) => `${w.line} ${w.reason}`), ["2 过渡期，T999 移除", "3 同上"]);
  const blank = fixture("// orkest:allow-plugin-import:   \nimport { helper } from '@x/plug'\n");
  assert.deepEqual(hits(blank), ["2 @x/plug helper"]);
  assert.equal(blank.violations[0].note, "豁免注释缺理由");
});

// F033-CODE-022：豁免只认紧挨着的上一行独立注释或同行行尾注释，且只作用于那一条引用。
test("豁免：上一条 import 的行尾豁免不连带放行下一行", () => {
  const r = fixture("import { value } from '@x/plug/types' // orkest:allow-plugin-import: 过渡期\nimport { helper } from '@x/plug'\n");
  assert.deepEqual(r.waived.map((w) => w.line), [1]);
  assert.deepEqual(hits(r), ["2 @x/plug helper"]);
});

test("豁免：上一行不是独立注释（挂在别的语句行尾）不算", () => {
  const r = fixture("export const a = 1 // orkest:allow-plugin-import: 过渡期\nimport { helper } from '@x/plug'\n");
  assert.deepEqual(r.waived, []);
  assert.deepEqual(hits(r), ["2 @x/plug helper"]);
});

test("豁免：同一行两条 import，行尾豁免只管最后一条、上一行豁免只管第一条", () => {
  const trailing = fixture("import { helper } from '@x/plug'; import { value } from '@x/plug/types' // orkest:allow-plugin-import: 过渡期\n");
  assert.deepEqual(hits(trailing), ["1 @x/plug helper"]);
  assert.deepEqual(trailing.waived.map((w) => w.names.join(",")), ["value"]);
  const above = fixture("// orkest:allow-plugin-import: 过渡期\nimport { helper } from '@x/plug'; import { value } from '@x/plug/types'\n");
  assert.deepEqual(above.waived.map((w) => w.names.join(",")), ["helper"]);
  assert.deepEqual(hits(above), ["2 @x/plug value"]);
});

test("豁免：多行 import 认首行之上的独立注释与末行行尾注释", () => {
  const r = fixture("// orkest:allow-plugin-import: 甲\nimport {\n  helper,\n} from '@x/plug'\nimport {\n  value,\n} from '@x/plug/types' // orkest:allow-plugin-import: 乙\n");
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.waived.map((w) => `${w.line} ${w.reason}`), ["2 甲", "5 乙"]);
});

test("import = require 指向插件即红；import type = require 不红", () => {
  const r = fixture("import plug = require('@x/plug')\nimport type P = require('@x/plug/types')\n");
  assert.deepEqual(hits(r), ["1 @x/plug plug = require()"]);
});

test("createRequire(…)(…)、绑定后的 require 函数、module.createRequire、CJS require 指向插件都红；require.resolve 与库包不红", () => {
  const r = fixture([
    "import { createRequire } from 'node:module'",
    "import { createRequire as cr } from 'module'",
    "import * as nodeModule from 'node:module'",
    "export const a = createRequire(import.meta.url)('@x/plug')",
    "const req = cr(import.meta.url)",
    "export const b = req('@x/plug/types')",
    "export const c = nodeModule.createRequire(import.meta.url)('@x/plug')",
    "export const d = require('@x/plug')",
    "export const e = require.resolve('@x/plug')",
    "export const f = req('@x/lib')",
    "",
  ].join("\n"));
  assert.deepEqual(hits(r), ["4 @x/plug createRequire()()", "6 @x/plug req()", "7 @x/plug createRequire()()", "8 @x/plug require()"]);
});

// F033-CODE-035：`import(变量)` 落到哪个包静态判不出，放行就是给任意插件开了后门——非字面量一律判红（可豁免）。
test("F033-CODE-035：动态 import / require / createRequire 的实参不是字面量即红（变量、拼接、带插值的模板串）；无插值模板串按字面量判；写理由可豁免", () => {
  const r = fixture([
    "import { createRequire } from 'node:module'",
    "const name = '@x/plug'",
    "export const a = () => import(name)",
    "export const b = () => import('@x/' + 'plug')",
    "export const c = (p: string) => import(`@x/${p}`)",
    "export const d = () => import(`@x/lib`)",
    "export const e = () => require(name)",
    "export const f = createRequire(import.meta.url)(name)",
    "// orkest:allow-plugin-import: 按配置加载语言包，路径来自受信清单",
    "export const g = () => import(name)",
    "export const h = () => import(`@x/plug`)",
    "",
  ].join("\n"));
  const reason = "实参不是字符串字面量";
  assert.deepEqual(r.violations.map((v) => `${v.line} ${v.plugin} ${v.names.join(",").split("：")[0]}`), [
    "3 （无法静态判定） import()",
    "4 （无法静态判定） import()",
    "5 （无法静态判定） import()",
    "7 （无法静态判定） require()",
    "8 （无法静态判定） createRequire()()",
    "11 @x/plug import()",
  ]);
  for (const v of r.violations.slice(0, 5)) assert.match(v.names[0], new RegExp(reason), "提示写明为何判红");
  assert.deepEqual(r.waived.map((w) => `${w.line} ${w.plugin}`), ["10 （无法静态判定）"], "写了理由的非字面量动态加载放行并列出");
});

test("真实仓库：全仓扫描为绿", () => {
  const r = verifyPluginImports(REPO);
  assert.deepEqual(r.violations, []);
  assert.ok(r.plugins.includes("@qiaozhi/orkest-runner-local") && !r.plugins.includes("@qiaozhi/orkest-contracts"));
});

test("F033-CODE-035：头注释写明不覆盖的边界（块注释 / 模板串里的豁免、其它途径的加载函数、重导出链）", () => {
  const header = fs.readFileSync(path.join(REPO, "tools/check-plugin-imports.mjs"), "utf8").split("*/")[0];
  assert.match(header, /\*\*不覆盖\*\*/);
  assert.match(header, /块注释或模板串/);
  assert.match(header, /const load = require; load\(x\)/);
  assert.match(header, /不追踪重导出链/);
  assert.match(header, /实参\*\*不是字符串字面量\*\*/);
});
