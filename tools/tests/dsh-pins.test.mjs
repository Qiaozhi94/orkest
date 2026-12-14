// check-dsh-pins 自测（F052 T010 / AC-001）：合规夹具为绿，每类违例各一例变红。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkPins, checkRepository, findManifests, lockPackagesOf, zodVersionsInLock } from "../check-dsh-pins.mjs";

const V = "0.2.2-rc.5";
const PINS = {
  "@deepseek-ai/cordis": "4.1.0",
  "@deepseek-ai/cordis-plugin-loader": "1.1.0",
  "@deepseek-ai/schemastery": "3.19.0",
  zod: "4.6.6",
};
const LOCK = "packages:\n\n  zod@4.6.6:\n    resolution: {}\n\n  '@agentclientprotocol/sdk@1.4.0(zod@4.6.6)':\n    dependencies: {}\n";

/** 合规夹具：根 + 一个带 peer / dev / deps 的包。每个用例在副本上改一处。 */
function fixture() {
  return {
    "package.json": {
      engines: { node: ">=24.9.0" },
      devDependencies: { "@deepseek-ai/cordis": "4.1.0", "@deepseek-ai/dsh-agent": V, zod: "4.6.6", "@qiaozhi/x": "workspace:^" },
      orkest: { dsh: { version: V, distTag: "next", mirrorCommit: "9c2670d3bc", node: ">=24.9.0", pins: { ...PINS } } },
    },
    "packages/a/package.json": {
      dependencies: { "@deepseek-ai/schemastery": "3.19.0", zod: "^4.4.3" },
      devDependencies: { "@deepseek-ai/cordis-plugin-loader": "1.1.0", "@deepseek-ai/dsh-subprocess-local": V },
      peerDependencies: { "@deepseek-ai/cordis": "4.1.0", "@deepseek-ai/dsh-storage-domain": V },
    },
  };
}
const check = (mutate, lock = LOCK) => {
  const m = fixture();
  mutate?.(m);
  return checkPins(m, lock);
};
const one = (errors, pattern) => {
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], pattern);
};

test("合规夹具为绿（非 @deepseek-ai 包的范围写法不管）", () => {
  assert.deepEqual(check(), []);
});

test("peer 跟随 dsh 的包写成旧版本即红，报出文件、字段与期望值", () => {
  one(check((m) => { m["packages/a/package.json"].peerDependencies["@deepseek-ai/dsh-storage-domain"] = "0.2.1-alpha.1"; }),
    /^packages\/a\/package\.json: peerDependencies\.@deepseek-ai\/dsh-storage-domain = 0\.2\.1-alpha\.1，期望 0\.2\.2-rc\.5$/);
});

test("devDependencies 跟随 dsh 的包不一致即红", () => {
  one(check((m) => { m["package.json"].devDependencies["@deepseek-ai/dsh-agent"] = "0.2.2-rc.4"; }), /devDependencies\.@deepseek-ai\/dsh-agent = 0\.2\.2-rc\.4，期望 0\.2\.2-rc\.5/);
});

test("dependencies 里自有版本线的包（schemastery）不等于钉住值即红", () => {
  one(check((m) => { m["packages/a/package.json"].dependencies["@deepseek-ai/schemastery"] = "3.18.5-alpha.1"; }),
    /dependencies\.@deepseek-ai\/schemastery = 3\.18\.5-alpha\.1，期望 3\.19\.0/);
});

test("自有版本线的包写成 dsh 版本也红（cordis / loader 不跟 dsh 版本走）", () => {
  one(check((m) => { m["packages/a/package.json"].peerDependencies["@deepseek-ai/cordis"] = V; }), /peerDependencies\.@deepseek-ai\/cordis = 0\.2\.2-rc\.5，期望 4\.1\.0/);
  one(check((m) => { m["packages/a/package.json"].devDependencies["@deepseek-ai/cordis-plugin-loader"] = "1.0.6-alpha.1"; }), /cordis-plugin-loader = 1\.0\.6-alpha\.1，期望 1\.1\.0/);
});

test("dist-tag 写法即红", () => {
  one(check((m) => { m["package.json"].devDependencies["@deepseek-ai/dsh-agent"] = "next"; }), /"next" 是 dist-tag 或范围写法，须写精确版本 0\.2\.2-rc\.5/);
});

test("范围写法即红（^ / ~ / >= / workspace:）", () => {
  for (const spec of [`^${V}`, "~4.1.0", ">=0.2.2", "workspace:*"]) {
    one(check((m) => { m["packages/a/package.json"].peerDependencies["@deepseek-ai/cordis"] = spec; }), /dist-tag 或范围写法/);
  }
});

test("根 engines.node 不是期望值或缺失即红", () => {
  one(check((m) => { m["package.json"].engines.node = "^22.19.0 || >=24.0.0"; }), /^package\.json: engines\.node = "\^22\.19\.0 \|\| >=24\.0\.0"，期望 ">=24\.9\.0"$/);
  one(check((m) => { delete m["package.json"].engines; }), /^package\.json: 缺少 engines\.node/);
});

test("子包声明了不同的 engines.node 即红；不声明不管", () => {
  one(check((m) => { m["packages/a/package.json"].engines = { node: ">=22" }; }), /^packages\/a\/package\.json: engines\.node/);
});

test("lockfile 里 zod 有两个版本即红", () => {
  one(check(undefined, `${LOCK}\n  zod@4.6.5:\n    resolution: {}\n`), /zod 有 2 个版本 4\.6\.5 \/ 4\.6\.6，只能有一份/);
});

test("lockfile 里唯一的 zod 不等于钉住值即红；缺 lockfile 即红", () => {
  one(check(undefined, LOCK.replaceAll("4.6.6", "4.6.5")), /zod = 4\.6\.5，期望 4\.6\.6/);
  one(check(undefined, null), /缺少 pnpm-lock\.yaml/);
});

test("orkest.dsh 缺钉住值即红", () => {
  one(check((m) => { delete m["package.json"].orkest.dsh.pins["@deepseek-ai/schemastery"]; delete m["packages/a/package.json"].dependencies["@deepseek-ai/schemastery"]; }),
    /orkest\.dsh\.pins\["@deepseek-ai\/schemastery"\] = undefined，须为精确版本/);
  const tagged = check((m) => { m["package.json"].orkest.dsh.version = "next"; });
  assert.match(tagged[0], /^package\.json: orkest\.dsh\.version = "next"，须为精确版本$/);
  assert.deepEqual(checkPins({ "package.json": {} }, LOCK), ["package.json: 缺少 orkest.dsh（钉住版本的唯一来源）"]);
});

test("lockfile 解析：认 zod@ 与 (zod@ 写法，不误认作用域包 @x/zod", () => {
  assert.deepEqual(zodVersionsInLock("  zod@4.6.6:\n  a@1(zod@4.6.5)\n  '@x/zod@9.9.9':\n  zod-to-json@1.0.0:\n"), ["4.6.5", "4.6.6"]);
});

test("F052-CODE-007：lockfile 里一个 zod 都认不出即红（要求恰好一份）", () => {
  one(check(undefined, "packages:\n\n  '@x/zod@9.9.9':\n    resolution: {}\n"), /^pnpm-lock\.yaml: 认不出任何 zod 版本（期望恰好一份 4\.6\.6/);
});

/** 在合规 LOCK 的 packages 段里补几条解析结果（`snapshots:` 段另给）。 */
const lockWith = (pkgs, snapshots = "") => `${LOCK}${pkgs.map((k) => `\n  '${k}':\n    resolution: {}\n`).join("")}${snapshots === "" ? "" : `\nsnapshots:\n${snapshots}`}`;

test("F052-CODE-008：清单都对、旧版 dsh 包经传递依赖进 lockfile 即红；钉住的包解析出别的版本即红；同一包两个版本即红", () => {
  assert.deepEqual(check(undefined, lockWith([`@deepseek-ai/dsh-agent@${V}`, "@deepseek-ai/cordis@4.1.0", "@deepseek-ai/cosmokit@1.9.0", "@deepseek-ai/node-addon-system@0.1.2"])), [], "合规 lockfile 为绿");
  one(check(undefined, lockWith(["@deepseek-ai/dsh-session@0.2.1-alpha.1"])), /^pnpm-lock\.yaml: @deepseek-ai\/dsh-session@0\.2\.1-alpha\.1（含传递依赖），期望 0\.2\.2-rc\.5$/);
  one(check(undefined, lockWith(["@deepseek-ai/dsh@0.2.1-alpha.1"])), /@deepseek-ai\/dsh@0\.2\.1-alpha\.1（含传递依赖），期望 0\.2\.2-rc\.5/);
  one(check(undefined, lockWith(["@deepseek-ai/schemastery@3.18.5-alpha.1"])), /@deepseek-ai\/schemastery@3\.18\.5-alpha\.1（含传递依赖），期望 3\.19\.0/);
  assert.deepEqual(check(undefined, lockWith(["@deepseek-ai/cordis@4.1.0", "@deepseek-ai/cordis@4.0.5-alpha.1"])), [
    "pnpm-lock.yaml: @deepseek-ai/cordis 解析出 2 个版本 4.0.5-alpha.1 / 4.1.0，只能有一份",
    "pnpm-lock.yaml: @deepseek-ai/cordis@4.0.5-alpha.1（含传递依赖），期望 4.1.0",
  ]);
  one(check(undefined, lockWith(["@deepseek-ai/cosmokit@1.9.0", "@deepseek-ai/cosmokit@1.8.0"])), /cosmokit 解析出 2 个版本/);
  // snapshots 段带 peer 后缀的重复键不读（否则同一版本按 peer 组合被数成多份）。
  assert.deepEqual(check(undefined, lockWith([`@deepseek-ai/dsh-agent@${V}`], `\n  '@deepseek-ai/dsh-agent@${V}(zod@4.6.6)':\n    dependencies: {}\n`)), []);
});

test("F052-CODE-008：规则 2 只让 dsh 系列跟 dsh 版本——cosmokit / node-addon-system 等自有版本线的包写精确版本不误判，写范围照样红", () => {
  assert.deepEqual(check((m) => { m["packages/a/package.json"].dependencies["@deepseek-ai/cosmokit"] = "1.9.0"; m["packages/a/package.json"].dependencies["@deepseek-ai/node-addon-system"] = "0.1.2"; }), []);
  one(check((m) => { m["packages/a/package.json"].dependencies["@deepseek-ai/cosmokit"] = "^1.9.0"; }), /cosmokit = "\^1\.9\.0" 是 dist-tag 或范围写法，须写精确版本$/);
  one(check((m) => { m["package.json"].devDependencies["@deepseek-ai/dsh"] = "0.2.1-alpha.1"; }), /devDependencies\.@deepseek-ai\/dsh = 0\.2\.1-alpha\.1，期望 0\.2\.2-rc\.5/);
});

test("lockfile 解析：只读 packages 段，作用域包与普通包都认", () => {
  const map = lockPackagesOf(`importers:\n  .:\n    dependencies: {}\n\npackages:\n\n  zod@4.6.6:\n    resolution: {}\n\n  '@deepseek-ai/dsh-agent@${V}':\n    resolution: {}\n\nsnapshots:\n\n  '@deepseek-ai/dsh-agent@0.0.1':\n    dependencies: {}\n`);
  assert.deepEqual([...map], [["zod", ["4.6.6"]], ["@deepseek-ai/dsh-agent", [V]]]);
});

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-pins-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test("扫目录：覆盖根、packages、e2e/support，跳过 spikes 与 node_modules", () => {
  const put = (rel, json) => {
    fs.mkdirSync(path.dirname(path.join(TMP, rel)), { recursive: true });
    fs.writeFileSync(path.join(TMP, rel), JSON.stringify(json));
  };
  const m = fixture();
  put("package.json", m["package.json"]);
  put("packages/a/package.json", m["packages/a/package.json"]);
  put("e2e/support/fake/package.json", { peerDependencies: { "@deepseek-ai/cordis": "4.0.5-alpha.1" } });
  put("ui/package.json", {});
  put("packages/ui/package.json", {});
  put("spikes/old/package.json", { dependencies: { "@deepseek-ai/dsh-agent": "0.2.1-alpha.1" } });
  put("node_modules/x/package.json", { dependencies: { "@deepseek-ai/dsh-agent": "latest" } });
  fs.writeFileSync(path.join(TMP, "pnpm-lock.yaml"), LOCK);
  assert.deepEqual(findManifests(TMP), ["e2e/support/fake/package.json", "package.json", "packages/a/package.json", "packages/ui/package.json"]);
  const { errors, count } = checkRepository(TMP);
  assert.equal(count, 4);
  assert.deepEqual(errors, ["e2e/support/fake/package.json: peerDependencies.@deepseek-ai/cordis = 4.0.5-alpha.1，期望 4.1.0"]);
});
