// tools/dsh-pin.mjs 自测与结构门禁（F052 T014 / FR-003 / AC-002）：dsh 入口只经这一个模块解析，跑错版本当场失败。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertDshVersion, defaultDshSrc, dshBinOf, dshSrcOf, pinnedDsh } from "../dsh-pin.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PIN = pinnedDsh(REPO);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-pin-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

/** 替身 dsh：答 `--version`，旁边放一份可从 bin 解析到的 cordis。 */
function stub(name, { dsh = PIN.version, cordis = PIN.cordis } = {}) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(path.join(dir, "node_modules", "@deepseek-ai", "cordis"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", "@deepseek-ai", "cordis", "package.json"), JSON.stringify({ version: cordis }));
  const bin = path.join(dir, "bin.js");
  fs.writeFileSync(bin, `console.log(${JSON.stringify(dsh)})\n`);
  return bin;
}

test("钉住值只读根 orkest.dsh：version 与 pins 里的 cordis", () => {
  const root = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8")).orkest.dsh;
  assert.deepEqual(PIN, { version: root.version, cordis: root.pins["@deepseek-ai/cordis"] });
});

test("缺省路径由钉住版本推出（去掉预发布标识），DSH_BIN / DSH_SRC 可覆盖", () => {
  // 期望值拼出来：本文件也在下面的结构门禁里，不能自己写死工作树路径。
  const tree = (v) => `/h/projects/${["deepseek-harness", v].join("-")}`;
  assert.equal(defaultDshSrc("0.2.2-rc.5", "/h"), tree("0.2.2"));
  assert.equal(defaultDshSrc("0.2.1-alpha.1", "/h"), tree("0.2.1"));
  const base = /^(\d+\.\d+\.\d+)/.exec(PIN.version)[1];
  assert.equal(dshBinOf({ HOME: "/h" }), `/h/projects/deepseek-harness-${base}/apps/cli/lib/bin.js`);
  assert.equal(dshSrcOf({ HOME: "/h" }), `/h/projects/deepseek-harness-${base}`);
  assert.equal(dshBinOf({ HOME: "/h", DSH_BIN: "/x/bin.js" }), "/x/bin.js");
  assert.equal(dshSrcOf({ HOME: "/h", DSH_SRC: "/x" }), "/x");
  assert.throws(() => defaultDshSrc("next", "/h"), /不是语义化版本/);
});

test("版本断言：dsh 与 cordis 都等于钉住值即通过", () => {
  const bin = stub("ok");
  assert.deepEqual(assertDshVersion(bin, REPO), { bin, dsh: PIN.version, cordis: PIN.cordis });
});

test("版本断言：dsh 版本不同即失败，写明期望值与实际值", () => {
  assert.throws(() => assertDshVersion(stub("old-dsh", { dsh: "0.2.1-alpha.1" }), REPO), new RegExp(`dsh 期望 ${PIN.version.replaceAll(".", "\\.")}，实际 0\\.2\\.1-alpha\\.1`));
});

test("版本断言：cordis 版本不同即失败；解析不到 cordis 也失败", () => {
  assert.throws(() => assertDshVersion(stub("old-cordis", { cordis: "4.0.5-alpha.1" }), REPO), /cordis 期望 .*，实际 4\.0\.5-alpha\.1/);
  const bare = path.join(TMP, "bare.js");
  fs.writeFileSync(bare, `console.log(${JSON.stringify(PIN.version)})\n`);
  assert.throws(() => assertDshVersion(bare, REPO), /cordis 期望 .*解析不到/);
});

test("版本断言：bin 不存在或跑不起来即失败", () => {
  assert.throws(() => assertDshVersion(path.join(TMP, "missing.js"), REPO), /跑不了 .*missing\.js --version/);
});

// ------------------------------------------------------------------ 结构门禁

/** 拼接出来，免得本文件自己命中。 */
const VERSIONED = ["deepseek-harness", "-0.2."].join("");
const SHARED_MIRROR_BIN = ["projects/deepseek-harness", "/apps/"].join("");
const SKIP_DIRS = new Set(["node_modules", "spikes", "docs", "conversations", "lib", "dist", "test-results"]);
const CODE = /\.(?:[cm]?[jt]sx?|sh|bash|ya?ml|json)$/u;
const MODULE = "tools/dsh-pin.mjs";

function codeFiles(rel = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(REPO, rel), { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) out.push(...codeFiles(child)); }
    else if (CODE.test(entry.name)) out.push(child);
  }
  return out;
}

test("结构：tools/dsh-pin.mjs 以外的源码、测试与脚本（含 tests/acceptance）不写死 dsh 工作树路径", () => {
  const files = codeFiles();
  if (fs.existsSync(path.join(REPO, "tests/acceptance/f002/run.sh"))) {
    assert.ok(files.includes("tests/acceptance/f002/run.sh"), "扫描覆盖 tests/acceptance");
  }
  if (fs.existsSync(path.join(REPO, "tools/dogfood/orkest.sh"))) {
    assert.ok(files.includes("tools/dogfood/orkest.sh"), "扫描覆盖日用入口");
  }
  assert.ok(files.includes("e2e/support/dsh.ts"), "扫描覆盖 e2e 支架");
  const hits = [];
  for (const file of files) {
    if (file === MODULE) continue;
    fs.readFileSync(path.join(REPO, file), "utf8").split("\n").forEach((line, i) => {
      if (line.includes(VERSIONED)) hits.push(`${file}:${i + 1}: 写死了带版本的 dsh 工作树路径（改用 ${MODULE}）`);
      if (line.includes(SHARED_MIRROR_BIN)) hits.push(`${file}:${i + 1}: 用了共享镜像（0.1.6）的 dsh 入口（改用 ${MODULE}）`);
    });
  }
  assert.deepEqual(hits, []);
});

// F052-CODE-003：入口表不再手写（手写表漏了 F033 重采入口 d007-rerun.ts）——凡引入 dsh 入口（TS / JS：从 e2e 支架或本模块
// 具名导入 DSH_BIN / dshBinOf / dshSrcOf；shell：经本模块 `bin` / `src` 取路径）且用到 dsh（起进程、装载运行时、交给支架起实例）的文件，都必须调用版本断言。
const ENTRY_IMPORT = /import\s*\{[^}]*\b(?:DSH_BIN|dshBinOf|dshSrcOf)\b[^}]*\}\s*from\s*["'][^"']*(?:e2e\/support\/dsh(?:\.ts)?|dsh-pin\.mjs)["']/u;
const SHELL_ENTRY = /(?:dsh-pin\.mjs["']?|"\$PIN")\s+(?:bin|src)\b/u;
// 「用到 dsh」：起进程，或从 bin 所在位置装载 dsh 运行时模块（createRequire / 动态 import，f035 旅程、bundle-layer），
// 或交给 e2e 支架起实例 / 改 profile（startDsh / ensureProfile）。
const USES_DSH = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|fork|createRequire|import|startDsh|ensureProfile)\s*\(/u;
const ASSERTS = /\bassertDshVersion\s*\(|\bassertDshSrc\s*\(|(?:dsh-pin\.mjs["']?|"\$PIN")\s+assert\b/u;
const SELF = new Set([MODULE, "tools/tests/dsh-pin.test.mjs"]);

/** 自动发现的 dsh 入口与其中没调版本断言的（纯函数，供自测喂假文件）。 */
function dshEntriesOf(files) {
  const entries = [];
  const unasserted = [];
  for (const { file, text } of files) {
    if (SELF.has(file)) continue;
    const shell = /\.(?:sh|bash)$/u.test(file);
    const isEntry = shell ? SHELL_ENTRY.test(text) : ENTRY_IMPORT.test(text) && USES_DSH.test(text);
    if (!isEntry) continue;
    entries.push(file);
    if (!ASSERTS.test(text)) unasserted.push(`${file}：引入 dsh 入口并用到 dsh，却没调用 assertDshVersion / assertDshSrc（或 dsh-pin.mjs assert）`);
  }
  return { entries: entries.sort(), unasserted };
}

const repoFiles = () => codeFiles().map((file) => ({ file, text: fs.readFileSync(path.join(REPO, file), "utf8") }));

test("结构：自动发现的 dsh 入口（引入 DSH_BIN / dshBinOf / dshSrcOf 且用到 dsh）都调用版本断言", () => {
  const { entries, unasserted } = dshEntriesOf(repoFiles());
  assert.deepEqual(unasserted, []);
  // 发现不是空转：原先手写的 8 处（f015 与 artifact 支架用 assertDshSrc）与本轮补上的 3 处都被找到（只作下限，新入口自动纳入、不必改这里）。
  const known = [
    "tests/acceptance/f002/run.sh", "e2e/support/dsh.ts", "tools/dogfood/orkest.sh", "tests/journeys/f035/config-profile.ts",
    "packages/executor-shared/tests/startup-gate-compose.test.ts", "tests/profile/bundle-layer.test.ts", "tests/journeys/f015/harness.ts",
    "packages/artifact/tests/support/attachments.ts",
    "tests/acceptance/f033/d007-rerun.ts", "tests/acceptance/f004/legacy.ts", "tests/acceptance/f004/probe-resume-after-restart.ts",
  ].filter((f) => fs.existsSync(path.join(REPO, f)));
  assert.ok(known.length >= 6, "核心 dsh 入口应至少保留 6 处");
  assert.deepEqual(known.filter((f) => !entries.includes(f)), [], `发现的入口：${entries.join("、")}`);
});

test("结构自测：新加一个引入 DSH_BIN 并起进程、却不调断言的入口即红；调了断言、或只引入不起进程的不报", () => {
  const bad = { file: "tests/acceptance/fxxx/new-entry.ts", text: "import { execFileSync } from 'node:child_process'\nimport { DSH_BIN } from '../../../e2e/support/dsh.ts'\nexecFileSync(process.execPath, [DSH_BIN, 'plugin', 'add'])\n" };
  const badPin = { file: "tests/x/pin.ts", text: "import { spawn } from 'node:child_process'\nimport { dshBinOf } from '../../tools/dsh-pin.mjs'\nspawn(process.execPath, [dshBinOf()])\n" };
  const badShell = { file: "tools/x/run.sh", text: "DSH_BIN=\"${DSH_BIN:-$(node \"$REPO/tools/dsh-pin.mjs\" bin)}\"\nnode \"$DSH_BIN\" --profile p\n" };
  const good = { file: "tests/x/good.ts", text: `${bad.text}assertDshVersion(DSH_BIN)\n` };
  const goodShell = { file: "tools/x/ok.sh", text: `${badShell.text}node "$REPO/tools/dsh-pin.mjs" assert "$DSH_BIN" || exit 1\n` };
  const importOnly = { file: "tests/x/types.ts", text: "import { DSH_BIN } from '../../e2e/support/dsh.ts'\nconsole.log(DSH_BIN)\n" };
  const { entries, unasserted } = dshEntriesOf([bad, badPin, badShell, good, goodShell, importOnly]);
  assert.deepEqual(entries, ["tests/acceptance/fxxx/new-entry.ts", "tests/x/good.ts", "tests/x/pin.ts", "tools/x/ok.sh", "tools/x/run.sh"]);
  assert.deepEqual(unasserted.map((u) => u.split("：")[0]), ["tests/acceptance/fxxx/new-entry.ts", "tests/x/pin.ts", "tools/x/run.sh"]);
  // 真实仓库里去掉一个真实入口的断言即红（私有仓测 d007-rerun，公开仓测 e2e/support/dsh.ts）。
  const mutationTarget = fs.existsSync(path.join(REPO, "tests/acceptance/f033/d007-rerun.ts"))
    ? "tests/acceptance/f033/d007-rerun.ts"
    : "e2e/support/dsh.ts";
  const files = repoFiles().map((f) => (f.file === mutationTarget ? { ...f, text: f.text.replaceAll("assertDshVersion(", "noop(") } : f));
  assert.deepEqual(dshEntriesOf(files).unasserted.map((u) => u.split("：")[0]), [mutationTarget]);
});
