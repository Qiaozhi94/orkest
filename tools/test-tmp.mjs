#!/usr/bin/env node
// 测试运行的临时目录隔离（BUG-20261130001）。
//
// 用法：node tools/test-tmp.mjs <命令> [参数…]（package.json 里的 `node --test` 脚本都经它跑，tools/tests/test-tmp.test.mjs 结构断言）。
//
// 在测试临时根下建一个短名独立目录，把 TMPDIR 指向它再跑命令；命令结束（成功、失败、被信号结束）后整个删掉，
// 退出码原样传回。测试里各处 mkdtemp(os.tmpdir()) 建的目录随之一起清掉，反复跑 verify 不再让 tmpfs /tmp 的 inode 单调增长。
// 目录名保持短：zcode 在 TMPDIR 下建 Unix socket，路径超过 108 字节即 listen EINVAL（BUG-20261010003）。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [command, ...args] = process.argv.slice(2);
if (command === undefined) {
  console.error("用法：node tools/test-tmp.mjs <命令> [参数…]");
  process.exit(2);
}

function makeTestDir() {
  const fallback = path.join(os.tmpdir(), "at-");
  if (process.platform !== "linux" || process.env.TMPDIR || process.env.TMP || process.env.TEMP) {
    return fs.mkdtempSync(fallback);
  }
  // BUG-20261122005：沙箱会短暂在 /tmp 下创建 .git，派工会因此拒绝测试的草稿目录。
  try {
    return fs.mkdtempSync("/var/tmp/at-");
  } catch (error) {
    if (!["EACCES", "ENOENT", "ENOTDIR", "EPERM", "EROFS"].includes(error.code)) throw error;
    return fs.mkdtempSync(fallback);
  }
}

const dir = makeTestDir();
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (error) {
    console.error(`[test-tmp] 删除临时目录失败：${dir}（${error instanceof Error ? error.message : String(error)}）`);
  }
}

const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir } });
const forward = signal => { child.kill(signal); };
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, forward);
child.on("error", error => {
  console.error(`[test-tmp] 无法启动 ${command}：${error.message}`);
  cleanup();
  process.exit(127);
});
child.on("exit", (code, signal) => {
  cleanup();
  if (signal !== null) {
    for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.removeListener(s, forward);
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
