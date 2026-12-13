// BUG-20261130001 —— 单元测试建在 os.tmpdir() 下的临时目录跑完不删，tmpfs /tmp 的 inode 被耗尽，ci:local 报 ENOSPC。
// 修法：所有 `node --test` 脚本经 tools/test-tmp.mjs 跑——每次运行一个独立的 TMPDIR，结束（成功 / 失败 / 信号）后整个删掉。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WRAPPER = path.join(ROOT, "tools/test-tmp.mjs");

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "test-tmp-selftest-"));
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// 子命令：在 os.tmpdir() 下建目录和文件、打印 TMPDIR，按参数给出退出码。
const CHILD = `
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const d = fs.mkdtempSync(path.join(os.tmpdir(), "leak-"));
fs.mkdirSync(path.join(d, "a/b"), { recursive: true });
fs.writeFileSync(path.join(d, "a/b/f"), "x");
console.log("TMPDIR=" + process.env.TMPDIR);
process.exit(Number(process.argv[1] ?? 0));
`;

function run(code, outer) {
  const env = { ...process.env };
  if (outer === undefined) {
    delete env.TMPDIR;
    delete env.TMP;
    delete env.TEMP;
  } else {
    env.TMPDIR = outer;
  }
  const r = spawnSync(process.execPath, [WRAPPER, process.execPath, "-e", CHILD, String(code)], { env, encoding: "utf8" });
  const tmp = /TMPDIR=(.*)/u.exec(r.stdout)?.[1];
  return { status: r.status, tmp };
}

test("包装器：Linux 未指定临时目录时使用 /var/tmp，避免 /tmp 下的临时 Git 标记", t => {
  if (process.platform !== "linux") return t.skip("仅适用于 Linux");
  try {
    fs.accessSync("/var/tmp", fs.constants.W_OK | fs.constants.X_OK);
  } catch {
    return t.skip("/var/tmp 不可写");
  }
  const { status, tmp } = run(0);
  assert.equal(status, 0);
  assert.ok(tmp);
  assert.equal(path.dirname(tmp), "/var/tmp");
  assert.equal(fs.existsSync(tmp), false);
});

test("包装器：子命令拿到 TMPDIR 下的独立目录，结束后整个删掉，外层 TMPDIR 不留任何东西", () => {
  const s = sandbox();
  try {
    const { status, tmp } = run(0, s.dir);
    assert.equal(status, 0);
    assert.ok(tmp !== undefined && path.dirname(tmp) === s.dir, `子命令的 TMPDIR 应在外层 TMPDIR 下：${String(tmp)}`);
    assert.deepEqual(fs.readdirSync(s.dir), [], "跑完外层 TMPDIR 应为空");
  } finally { s.done(); }
});

test("包装器：子命令失败时照样清理，并原样传回退出码", () => {
  const s = sandbox();
  try {
    const { status } = run(3, s.dir);
    assert.equal(status, 3);
    assert.deepEqual(fs.readdirSync(s.dir), []);
  } finally { s.done(); }
});

test("包装器：独立目录名短（zcode 在 TMPDIR 下建 Unix socket，路径超 108 字节即失败，BUG-20261010003）", () => {
  const s = sandbox();
  try {
    const { tmp } = run(0, s.dir);
    assert.ok(tmp !== undefined && path.basename(tmp).length <= 16, `目录名过长：${String(tmp)}`);
  } finally { s.done(); }
});

test("结构：package.json 里每个调 `node --test` 的脚本都经 tools/test-tmp.mjs", () => {
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts;
  const bad = Object.entries(scripts).filter(([, v]) => /\bnode --test\b/u.test(v) && !/\bnode tools\/test-tmp\.mjs node --test\b/u.test(v)).map(([k]) => k);
  assert.deepEqual(bad, [], `这些脚本直接调 node --test，跑完会把临时目录留在 /tmp：${bad.join("、")}`);
});
