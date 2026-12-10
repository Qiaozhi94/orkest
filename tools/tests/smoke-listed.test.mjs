// F053-CODE-001 —— 真实 CLI 冒烟文件必须登记进 package.json 的 `test:smoke`（或 `test:harness`），否则 ci:local 从来不跑它。
// F053 T015 写了 tests/smoke/f053-project-room.test.ts 却没登记：单独实跑通过，ci:local 的冒烟组里却没有它，T016 的结论漏了这一项。
// 门禁：tests/smoke/ 下每个 *.test.ts 都出现在这两个脚本之一；分道配置 tools/smoke-lanes.json 里的文件也都在 `test:smoke` 里。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts;

/** 脚本里出现的 tests/smoke/ 文件（按空白切分，只认精确路径）。 */
export function listedIn(script) {
  return new Set((script ?? "").split(/\s+/u).filter((t) => t.startsWith("tests/smoke/") && t.endsWith(".test.ts")));
}

/** 未登记的冒烟文件。 */
export function unlisted(files, ...scriptsToCheck) {
  const listed = new Set(scriptsToCheck.flatMap((s) => [...listedIn(s)]));
  return files.filter((f) => !listed.has(f)).sort();
}

const smokeFiles = () => fs.readdirSync(path.join(ROOT, "tests/smoke")).filter((f) => f.endsWith(".test.ts")).map((f) => `tests/smoke/${f}`);

test("tests/smoke/*.test.ts 都登记在 test:smoke 或 test:harness 里（F053-CODE-001）", () => {
  assert.deepEqual(unlisted(smokeFiles(), scripts["test:smoke"], scripts["test:harness"]), [], "新增冒烟文件要加进 package.json 的 test:smoke（只测支架本身的放 test:harness），否则 ci:local 不跑");
});

test("smoke-lanes.json 里的文件都在 test:smoke 里（分道只决定怎么跑，不决定跑不跑）", () => {
  const lanes = JSON.parse(fs.readFileSync(path.join(ROOT, "tools/smoke-lanes.json"), "utf8"));
  const entries = [...Object.values(lanes.lanes).flat(), ...(lanes.serialAfter ?? [])].map((e) => (typeof e === "string" ? e : e.file));
  const listed = listedIn(scripts["test:smoke"]);
  assert.deepEqual([...new Set(entries.filter((f) => !listed.has(f)))].sort(), []);
});

test("门禁自测：漏登记的文件被找出来；前缀相同的文件名不算登记", () => {
  const files = ["tests/smoke/a.test.ts", "tests/smoke/b.test.ts", "tests/smoke/ab.test.ts"];
  assert.deepEqual(unlisted(files, "node x tests/smoke/a.test.ts", "node y tests/smoke/b.test.ts"), ["tests/smoke/ab.test.ts"]);
  assert.deepEqual(unlisted(files, "tests/smoke/a.test.ts tests/smoke/ab.test.ts tests/smoke/b.test.ts"), []);
  assert.deepEqual(unlisted(["tests/smoke/f053-project-room.test.ts"], "tests/smoke/f053-project-room.test.tsx"), ["tests/smoke/f053-project-room.test.ts"]);
});
