// check-keyed-slots 自测（F033 T012 / AC-004）：先证明真实仓库为绿，再用夹具逐条证明会变红。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyKeyedSlots } from "../check-keyed-slots.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orkest-keyed-slots-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const ALL = ["absent", "degraded", "blocked", "failed", "incompatible", "query_failed"];
const assertsFor = (states) => states.map((s) => `  assert.equal(viewOf('${s}').state, '${s}')`).join("\n");

let seq = 0;
/** 夹具仓库：install.ts 声明、keyed-slots.ts 登记、契约状态、模型与测试文件。 */
function fixture({ declared = ["task.view"], registered = ["task.view"], contractStates = ["absent", "available", "degraded", "blocked", "failed", "incompatible"], testBody = assertsFor(ALL), preamble = "", extraChildren = [] } = {}) {
  const root = path.join(TMP, `r${seq++}`);
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  const entries = [...declared.map((s) => `  '${s}': { kind: 'keyed', scope: 'root' },`), ...extraChildren.map((line) => `  ${line}`)];
  write("packages/core-ui/src/client/install.ts", [
    preamble,
    `export const MAIN_CHILDREN = {\n${entries.join("\n")}\n  'other': { kind: 'single', scope: 'session' },\n} as const`,
    "export function install(host: any, W: unknown) {\n  return host.slots.register({ name: 'main', key: 'orkest', children: MAIN_CHILDREN }, W)\n}",
    "",
  ].join("\n"));
  write("packages/core-ui/src/client/keyed-slots.ts", `export const KEYED_SLOTS = {\n${registered.map((s) => `  '${s}': { model: 'src/model.ts', test: 'tests/view.test.ts' },`).join("\n")}\n} as const\n`);
  write("packages/core-ui/src/model.ts", "export const x = 1\n");
  write("packages/core-ui/tests/view.test.ts", `import assert from 'node:assert/strict'\ntest('matrix', () => {\n${testBody}\n})\n`);
  write("packages/contracts/src/plugin-capability-catalog.ts", `export const PLUGIN_CAPABILITY_STATES = ${JSON.stringify(contractStates)} as const\n`);
  return root;
}

test("真实仓库：task.view 已登记，契约派生的每一态与查询失败态都有断言", async () => {
  const r = await verifyKeyedSlots(REPO);
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.slots, ["task.view"]);
  assert.deepEqual(r.states, ALL);
});

test("夹具基准为绿", async () => {
  assert.deepEqual((await verifyKeyedSlots(fixture())).violations, []);
});

test("门禁一：新增 kind: 'keyed' 声明不登记即红；登记了不声明也红", async () => {
  const unregistered = await verifyKeyedSlots(fixture({ declared: ["task.view", "room.view"] }));
  assert.deepEqual(unregistered.violations.map((v) => v.split("：")[0]), ["room.view"]);
  const stale = await verifyKeyedSlots(fixture({ registered: ["task.view", "gone.view"] }));
  assert.ok(stale.violations.some((v) => v.startsWith("gone.view：登记了但")));
});

test("门禁二：删掉任一态的断言即红，并指出 slot 与缺的那一态", async () => {
  const r = await verifyKeyedSlots(fixture({ testBody: assertsFor(ALL.filter((s) => s !== "incompatible")) }));
  assert.deepEqual(r.violations, ["task.view：tests/view.test.ts 没有以「incompatible」为实参的断言（缺失态须显式渲染，静默失效清单 #3）"]);
});

test("门禁二：只在注释或非断言字符串里提及某态仍红", async () => {
  const body = `${assertsFor(ALL.filter((s) => s !== "absent"))}\n  // assert.equal(viewOf('absent').state, 'absent')\n  const label = 'absent'`;
  const r = await verifyKeyedSlots(fixture({ testBody: body }));
  assert.equal(r.violations.length, 1);
  assert.match(r.violations[0], /「absent」/);
});

test("门禁二：契约新增状态未覆盖即红", async () => {
  const r = await verifyKeyedSlots(fixture({ contractStates: ["absent", "available", "degraded", "blocked", "failed", "incompatible", "quarantined"] }));
  assert.deepEqual(r.violations.map((v) => /「(.+)」/.exec(v)?.[1]), ["quarantined"]);
});

test("登记表指向不存在的测试文件即红", async () => {
  const root = fixture();
  fs.rmSync(path.join(root, "packages/core-ui/tests/view.test.ts"));
  const r = await verifyKeyedSlots(root);
  assert.ok(r.violations.some((v) => /test 指向不存在的文件/.test(v)));
});

// F033-CODE-007：四种写法曾让门禁失明（新增 keyed 声明不登记仍绿）。每种变异都必须红。
const keyedMutation = async (opts) => (await verifyKeyedSlots(fixture(opts))).violations;

test("变异 as const：kind 或整条声明带 as const / satisfies，剥掉再判，未登记即红", async () => {
  for (const line of ["'room.view': { kind: 'keyed' as const, scope: 'root' },", "'room.view': { kind: 'keyed', scope: 'root' } as const,", "'room.view': { kind: 'keyed', scope: 'root' } satisfies object,"]) {
    assert.deepEqual(await keyedMutation({ extraChildren: [line] }), [`room.view：声明了 kind: 'keyed' 但未登记进 packages/core-ui/src/client/keyed-slots.ts`], line);
  }
});

test("变异计算键：字面量计算键按值判定；求不出值的计算键判红", async () => {
  assert.deepEqual(await keyedMutation({ extraChildren: ["['room.view']: { kind: 'keyed', scope: 'root' },"] }), [`room.view：声明了 kind: 'keyed' 但未登记进 packages/core-ui/src/client/keyed-slots.ts`]);
  const v = await keyedMutation({ preamble: "const ROOM = 'room.view'", extraChildren: ["[ROOM]: { kind: 'keyed', scope: 'root' },"] });
  assert.equal(v.length, 1);
  assert.match(v[0], /children 的键 \[ROOM\] 无法静态求值/);
});

test("变异共享常量：条目值或 kind 引用常量即判红", async () => {
  const shared = await keyedMutation({ preamble: "const KEYED = { kind: 'keyed', scope: 'root' } as const", extraChildren: ["'room.view': KEYED,"] });
  assert.equal(shared.length, 1);
  assert.match(shared[0], /room\.view 的声明不是对象字面量（`KEYED`），无法静态判定 kind/);
  const kindConst = await keyedMutation({ preamble: "const K = 'keyed' as const", extraChildren: ["'room.view': { kind: K, scope: 'root' },"] });
  assert.equal(kindConst.length, 1);
  assert.match(kindConst[0], /room\.view 的 kind 缺失或不是字符串字面量/);
});

test("变异展开：children 里展开别的对象、条目里展开共享常量都判红", async () => {
  const outer = await keyedMutation({ preamble: "const EXTRA = { 'room.view': { kind: 'keyed', scope: 'root' } } as const", extraChildren: ["...EXTRA,"] });
  assert.ok(outer.some((v) => /children 含无法静态判定的条目 `\.\.\.EXTRA`/.test(v)), outer.join("\n"));
  const inner = await keyedMutation({ preamble: "const KEYED = { kind: 'keyed', scope: 'root' } as const", extraChildren: ["'room.view': { ...KEYED },"] });
  assert.equal(inner.length, 1);
  assert.match(inner[0], /room\.view 的声明含展开等无法静态判定的写法/);
});

test("children 指向非同文件常量（如导入的对象）判红", async () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, "packages/core-ui/src/client/other.ts"), "import { SHARED } from './shared.ts'\nexport const x = (host: any) => host.slots.register({ name: 'side', children: SHARED }, null)\n");
  const r = await verifyKeyedSlots(root);
  assert.equal(r.violations.length, 1);
  assert.match(r.violations[0], /other\.ts:2：children 指向的 SHARED 不是同文件常量/);
});

// F033-CODE-035：残余边界写进门禁头注释（「不覆盖」），并把当前行为钉住——改进门禁时同步改头注释与本用例。
test("F033-CODE-035：头注释写明不覆盖的边界；已知边界「name 经展开带入的座位注册」当前不做逐条判定", async () => {
  const header = fs.readFileSync(path.join(REPO, "tools/check-keyed-slots.mjs"), "utf8").split("*/")[0];
  assert.match(header, /\*\*不覆盖\*\*/);
  assert.match(header, /name` 经展开带入/);
  assert.match(header, /通用扫描只认/);
  const root = fixture();
  fs.writeFileSync(path.join(root, "packages/core-ui/src/client/other.ts"), [
    "const SEAT = { name: 'side' } as const",
    "const KEYED = { kind: 'keyed', scope: 'root' } as const",
    "export const x = (host: any) => host.slots.register({ ...SEAT, children: { 'room.view': KEYED } }, null)",
    "",
  ].join("\n"));
  assert.deepEqual((await verifyKeyedSlots(root)).violations, [], "已知边界：漏报（头注释已写明）");
});
