// check-storage-optional 自测（F033 T010 / AC-003）：先证明真实仓库为绿，再用夹具 schema 逐条证明会变红。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { compare, defineDomainSites, introspect, run, verifyStorageOptional } from "../check-storage-optional.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// 夹具目录放在仓库内，夹具模块才解析得到根 node_modules 里的 zod；用完即删。
const TMP = fs.mkdtempSync(path.join(REPO, "tools/tests/.tmp-storage-optional-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const base = {
  t: z.object({
    id: z.string(),
    note: z.string().optional(),
    ids: z.array(z.string()).readonly(),
    meta: z.object({ goal: z.string() }).nullable(),
    items: z.array(z.object({ k: z.string() })).readonly(),
  }),
};
const SNAP = introspect("d", base);
const check = (tables, exceptions) => compare(SNAP, introspect("d", tables), exceptions);
const extend = (fields) => ({ t: base.t.extend(fields) });

test("真实仓库：全部 domain 与快照一致，门禁为绿", async () => {
  const { violations, current } = await verifyStorageOptional(REPO);
  assert.deepEqual(violations, []);
  assert.ok(Object.keys(current).some((k) => k.startsWith("orkest_core.dispatches.")), "覆盖 core-storage 各表");
  assert.ok(Object.keys(current).some((k) => k.startsWith("orkest_executor.owned_sessions.")), "覆盖 executor-shared 成员会话域");
});

test("内省：optional / default / readonly 数组元素 / 可空对象都按路径展开", () => {
  const out = introspect("d", { t: z.object({ a: z.string().default("x"), r: z.array(z.object({ b: z.number() })).readonly(), n: z.object({ c: z.string() }).nullable().optional() }) });
  assert.deepEqual(out, { "d.t.a": "optional", "d.t.r": "required", "d.t.r[]": "required", "d.t.r[].b": "required", "d.t.n": "optional", "d.t.n.c": "required" });
});

test("已有表新增 required 字段即红，输出 domain、字段与「新增字段须 optional」", () => {
  const { violations } = check(extend({ added: z.string() }));
  assert.deepEqual(violations.map((v) => v.message), ["d.t.added 新增字段须 optional"]);
});

test("新增 optional 字段为绿；新增 optional 对象下的 required 子字段不追究", () => {
  assert.deepEqual(check(extend({ added: z.string().optional() })).violations, []);
  assert.deepEqual(check(extend({ box: z.object({ inner: z.string() }).optional() })).violations, []);
});

test("新增整张表为绿（新表没有旧记录）", () => {
  assert.deepEqual(check({ ...base, fresh: z.object({ must: z.string() }) }).violations, []);
});

test("optional 改 required 即红；required 改 optional、删除字段为绿", () => {
  const tightened = { t: base.t.extend({ note: z.string() }) };
  assert.deepEqual(check(tightened).violations.map((v) => v.path), ["d.t.note"]);
  assert.deepEqual(check({ t: base.t.extend({ id: z.string().optional() }) }).violations, []);
  assert.deepEqual(check({ t: base.t.omit({ note: true }) }).violations, []);
});

test("嵌套：可空对象内、readonly 数组元素内新增 required 即红", () => {
  const nested = { t: base.t.extend({ meta: z.object({ goal: z.string(), extra: z.string() }).nullable() }) };
  assert.deepEqual(check(nested).violations.map((v) => v.path), ["d.t.meta.extra"]);
  const element = { t: base.t.extend({ items: z.array(z.object({ k: z.string(), v: z.number() })).readonly() }) };
  assert.deepEqual(check(element).violations.map((v) => v.path), ["d.t.items[].v"]);
});

test("例外：写了理由放行并列出；理由为空仍红", () => {
  const tables = extend({ added: z.string() });
  const ok = check(tables, [{ path: "d.t.added", reason: "全表重建，旧记录不存在" }]);
  assert.deepEqual(ok.violations, []);
  assert.deepEqual(ok.allowed, [{ path: "d.t.added", reason: "全表重建，旧记录不存在" }]);
  const blank = check(tables, [{ path: "d.t.added", reason: "  " }]);
  assert.ok(blank.violations.some((v) => /例外缺理由/.test(v.message)));
  assert.ok(blank.violations.some((v) => /新增字段须 optional/.test(v.message)));
});

/** 夹具里的 defineDomain：门禁静态读它的 tables，本地桩函数即可（不依赖 dsh 包）。 */
const DOMAIN_STUB = "const defineDomain = (s: any) => s\nconst domainTable = (s: any) => ({ valueSchema: s })\n";
const ID_TABLE = 'import { z } from "zod"\nexport const tables = { t: z.object({ id: z.string() }) }\n';
const SPEC_T = "export const SPEC = defineDomain({ name: 'd', version: 1, tables: { t: domainTable(tables.t) } })\n";

/** 夹具仓库：一个 schema 模块（含 defineDomain 声明）+ 快照；可选再放一个调用 defineDomain 的源文件。 */
function fixtureRepo(name, { schema, spec = SPEC_T, extraDomainFile = false }) {
  const root = path.join(TMP, name);
  fs.mkdirSync(path.join(root, "packages/p/src"), { recursive: true });
  fs.writeFileSync(path.join(root, "packages/p/src/schema.ts"), `${schema}${DOMAIN_STUB}${spec}`);
  if (extraDomainFile) fs.writeFileSync(path.join(root, "packages/p/src/other.ts"), "export const x = defineDomain({})\n");
  return {
    root,
    domains: [{ domain: "d", module: "packages/p/src/schema.ts", tables: (m) => m.tables }],
    snapshotFile: path.join(root, "snap.json"),
    exceptionsFile: path.join(root, "exceptions.json"),
  };
}
const quiet = { log: () => {}, error: () => {} };

test("defineDomain 出现在未登记的文件里即红", async () => {
  const fx = fixtureRepo("unlisted", { schema: ID_TABLE, extraDomainFile: true });
  assert.deepEqual(defineDomainSites(fx.root), ["packages/p/src/other.ts", "packages/p/src/schema.ts"]);
  const { violations } = await verifyStorageOptional(fx.root, fx);
  assert.deepEqual(violations.map((v) => v.path), ["packages/p/src/other.ts"]);
});

// F033-CODE-035：经别名调用 defineDomain 的文件曾因正则只认 `defineDomain(` 而漏登记。
test("F033-CODE-035：别名导入 / 别名赋值后调用 defineDomain 的文件也算调用点，未登记即红", async () => {
  const fx = fixtureRepo("alias", { schema: ID_TABLE });
  fs.writeFileSync(path.join(fx.root, "packages/p/src/aliased.ts"), "import { defineDomain as dd } from '@deepseek-ai/dsh-storage'\nexport const x = dd({})\n");
  fs.writeFileSync(path.join(fx.root, "packages/p/src/assigned.ts"), "import * as storage from '@deepseek-ai/dsh-storage'\nconst { defineDomain: make } = storage\nexport const y = make({})\n");
  assert.deepEqual(defineDomainSites(fx.root), ["packages/p/src/aliased.ts", "packages/p/src/assigned.ts", "packages/p/src/schema.ts"]);
  const { violations } = await verifyStorageOptional(fx.root, fx);
  assert.deepEqual(violations.map((v) => v.path), ["packages/p/src/aliased.ts", "packages/p/src/assigned.ts"]);
});

test("--update：通过时写快照；有违反时拒写", async () => {
  const fx = fixtureRepo("update", { schema: ID_TABLE });
  assert.equal(await run({ ...fx, argv: ["--update"], ...quiet }), 0);
  const written = fs.readFileSync(fx.snapshotFile, "utf8");
  assert.deepEqual(JSON.parse(written), { "d.t.id": "required" });

  // ESM 按 URL 缓存模块：改过的 schema 写成新文件（domain 清单指向它，schema.ts 不再登记也会红，不影响本断言）。
  fs.writeFileSync(path.join(fx.root, "packages/p/src/schema-v2.ts"), 'import { z } from "zod"\nexport const tables = { t: z.object({ id: z.string(), added: z.string() }) }\n');
  const domains = [{ ...fx.domains[0], module: "packages/p/src/schema-v2.ts" }];
  const errors = [];
  assert.equal(await run({ ...fx, domains, argv: ["--update"], log: () => {}, error: (m) => errors.push(m) }), 1);
  assert.equal(fs.readFileSync(fx.snapshotFile, "utf8"), written, "有违反时快照不得改写");
  assert.ok(errors.some((m) => /d\.t\.added 新增字段须 optional/.test(m)));
});

// F033-CODE-005：zod 的 pipe / transform / union / lazy 等节点要么下钻，要么 fail closed，不得静默放行。
test("变异 m8：已有表加必填字段再 .transform 即红", () => {
  const { violations } = check({ t: base.t.extend({ added: z.string() }).transform((r) => r) });
  assert.deepEqual(violations.map((v) => v.message), ["d.t.added 新增字段须 optional"]);
});

test("下钻 pipe 的 .in / .out、union 的 .options、intersection 的 .left / .right、z.lazy、复合值 record", () => {
  const added = { added: z.string() };
  const cases = {
    pipe: { t: base.t.pipe(base.t.extend(added)) },
    preprocess: { t: z.preprocess((x) => x, base.t.extend(added)) },
    union: { t: z.union([base.t, base.t.extend(added)]) },
    discriminated: { t: z.discriminatedUnion("id", [base.t.extend({ id: z.literal("a"), ...added })]) },
    intersection: { t: z.intersection(base.t, z.object(added)) },
    lazy: { t: z.lazy(() => base.t.extend(added)) },
    nestedLazy: { t: base.t.extend({ meta: z.lazy(() => z.object({ goal: z.string(), ...added })).nullable() }) },
  };
  for (const [name, tables] of Object.entries(cases)) {
    assert.deepEqual(check(tables).violations.map((v) => v.path), [name === "nestedLazy" ? "d.t.meta.added" : "d.t.added"], name);
  }
  const rec = introspect("d", { t: z.object({ m: z.record(z.string(), z.object({ k: z.string() })), s: z.record(z.string(), z.string()) }) });
  assert.deepEqual(rec, { "d.t.m": "required", "d.t.m{}": "required", "d.t.m{}.k": "required", "d.t.s": "required" }, "值为叶子的 record 不展开");
});

test("z.lazy 递归 schema 不死循环", () => {
  const node = z.object({ name: z.string(), get children() { return z.array(node) } });
  const out = introspect("d", { t: node });
  assert.equal(out["d.t.name"], "required");
  assert.equal(out["d.t.children[]"], "required");
});

test("未知节点 fail closed：报违反并写明节点类型；不传问题收集器时直接抛错", () => {
  for (const [type, schema] of [["tuple", z.tuple([z.string()])], ["map", z.map(z.string(), z.string())], ["set", z.set(z.string())], ["custom", z.custom(() => true)]]) {
    const problems = [];
    introspect("d", { t: base.t.extend({ odd: schema.optional() }) }, problems);
    assert.equal(problems.length, 1, type);
    assert.match(problems[0], new RegExp(`^d\\.t\\.odd：zod 节点类型「${type}」门禁无法内省`), type);
    assert.throws(() => introspect("d", { t: base.t.extend({ odd: schema }) }), new RegExp(`「${type}」`), type);
  }
});

test("夹具仓库：表 schema 用 transform 包一层、内含未知节点，整条链路判红", async () => {
  const fx = fixtureRepo("opaque", { schema: 'import { z } from "zod"\nexport const tables = { t: z.object({ id: z.string(), pair: z.tuple([z.string()]) }).transform((r) => r) }\n' });
  const { violations } = await verifyStorageOptional(fx.root, fx);
  assert.deepEqual(violations.map((v) => v.message), ["d.t.pair：zod 节点类型「tuple」门禁无法内省（fail closed）——改用可内省的写法，或在 tools/check-storage-optional.mjs 里支持它"]);
});

test("表集合与 defineDomain 的 tables 核对：漏表、多表、schema 不是同一个、写法无法静态判定都红", async () => {
  const two = 'import { z } from "zod"\nexport const tables = { t: z.object({ id: z.string() }) }\nexport const u = z.object({ id: z.string() })\nexport const T_NAME = "t"\n';
  const run1 = async (name, spec, schema = two) => {
    const fx = fixtureRepo(name, { schema, spec });
    return (await verifyStorageOptional(fx.root, fx)).violations.map((v) => v.message);
  };
  assert.deepEqual(await run1("ok-computed", "export const SPEC = defineDomain({ name: 'd', version: 1, tables: { [T_NAME]: domainTable<string, unknown>(tables.t) } })\n"), [], "计算键可由模块导出求值即可");
  assert.deepEqual(await run1("missing", "export const SPEC = defineDomain({ name: 'd', version: 1, tables: { t: domainTable(tables.t), u: domainTable(u) } })\n"),
    ["d.u：defineDomain 声明了这张表，但 DOMAINS 的 tables 没有给门禁内省"]);
  assert.deepEqual(await run1("extra", "export const SPEC = defineDomain({ name: 'd', version: 1, tables: {} })\n"),
    ["d.t：DOMAINS 列了这张表，但 defineDomain 没有声明它"]);
  assert.deepEqual(await run1("other-schema", "export const SPEC = defineDomain({ name: 'd', version: 1, tables: { t: domainTable(u) } })\n"),
    ["d.t：门禁内省的 schema 与 defineDomain 实际使用的不是同一个对象"]);
  assert.deepEqual(await run1("private-schema", "const hidden = tables.t\nexport const SPEC = defineDomain({ name: 'd', version: 1, tables: { t: domainTable(hidden) } })\n"),
    ["d.t：defineDomain 里这张表的 schema 无法静态核对（须写成 domainTable(<模块导出>)）"]);
  const spread = await run1("spread", "const more = {}\nexport const SPEC = defineDomain({ name: 'd', version: 1, tables: { ...more, t: domainTable(tables.t) } })\n");
  assert.equal(spread.length, 1);
  assert.match(spread[0], /packages\/p\/src\/schema\.ts：defineDomain 的 tables 含无法静态判定的条目/);
  const unknownKey = await run1("unknown-key", "export const SPEC = defineDomain({ name: 'd', version: 1, tables: { [String(1)]: domainTable(tables.t) } })\n");
  assert.ok(unknownKey.some((m) => /表名 \[String\(1\)\] 无法静态求值/.test(m)), unknownKey.join("\n"));
  const none = await run1("no-call", "", two);
  assert.deepEqual(none, ["packages/p/src/schema.ts：应恰有一处 defineDomain(…) 调用，实际 0 处，无法核对表集合"]);
});

test("F033-CODE-035：头注释写明不覆盖的边界（不经 defineDomain 这个名字拿到它的 domain）", () => {
  const header = fs.readFileSync(path.join(REPO, "tools/check-storage-optional.mjs"), "utf8").split("*/")[0];
  assert.match(header, /\*\*不覆盖\*\*（静态分析的边界，F033-CODE-035）/);
  assert.match(header, /storage\['define' \+ 'Domain'\]/);
  assert.match(header, /别名函数再导出/);
});
