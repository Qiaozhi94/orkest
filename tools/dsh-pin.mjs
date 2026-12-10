#!/usr/bin/env node
/**
 * dsh 入口的唯一解析处（F052 FR-003，design §2 / §4）：测试、验收脚本与日用入口都经这里取 dsh 的路径并断言版本，
 * 不各自写死 `~/projects/deepseek-harness-<版本>`——漏改一处就会在旧版上跑出假绿（F052 R-013 发现 6 处）。
 *
 * - 钉住值只读根 `package.json` 的 `orkest.dsh`（`version` 与 `pins["@deepseek-ai/cordis"]`，由 `check:dsh-pins` 守一致）；
 * - 缺省路径：`<HOME>/projects/deepseek-harness-<主.次.修订>`（去掉预发布标识：0.2.2-rc.5 → `deepseek-harness-0.2.2`，
 *   与本机 / lab 的独立工作树同名）；`DSH_BIN`（bin.js）与 `DSH_SRC`（源码检出根）可覆盖；
 * - 版本断言：`node <bin> --version` 必须等于 `orkest.dsh.version`，且从 bin 所在位置解析到的
 *   `@deepseek-ai/cordis/package.json` 版本必须等于钉住的 cordis（dsh 自带的 cordis 就是宿主运行时用的那份）。
 *
 * 用法（shell 脚本）：
 *   node tools/dsh-pin.mjs bin            打印 dsh 的 bin.js 路径（服从 DSH_BIN）
 *   node tools/dsh-pin.mjs src            打印 dsh 源码检出根（服从 DSH_SRC）
 *   node tools/dsh-pin.mjs assert [bin]   断言版本；不一致以退出码 1 结束并写明期望值与实际值
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 钉住的 dsh 与 cordis 版本（读根 `package.json` 的 `orkest.dsh`）。 */
export function pinnedDsh(root = REPO) {
  const dsh = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).orkest?.dsh;
  const version = dsh?.version;
  const cordis = dsh?.pins?.["@deepseek-ai/cordis"];
  if (typeof version !== "string" || typeof cordis !== "string") {
    throw new Error("根 package.json 缺 orkest.dsh.version 或 orkest.dsh.pins[\"@deepseek-ai/cordis\"]（见 tools/check-dsh-pins.mjs）");
  }
  return { version, cordis };
}

/** 缺省的 dsh 源码检出根：`<HOME>/projects/deepseek-harness-<主.次.修订>`。 */
export function defaultDshSrc(version = pinnedDsh().version, home = homedir()) {
  const base = /^(\d+\.\d+\.\d+)/.exec(version)?.[1];
  if (base === undefined) throw new Error(`orkest.dsh.version 不是语义化版本：${version}`);
  return join(home, "projects", `deepseek-harness-${base}`);
}

/** dsh 源码检出根：`DSH_SRC` 或缺省路径。 */
export function dshSrcOf(env = process.env) {
  return env.DSH_SRC ?? defaultDshSrc(undefined, env.HOME ?? homedir());
}

/** dsh 的 bin.js：`DSH_BIN` 或缺省检出里的 `apps/cli/lib/bin.js`。 */
export function dshBinOf(env = process.env) {
  return env.DSH_BIN ?? join(defaultDshSrc(undefined, env.HOME ?? homedir()), "apps", "cli", "lib", "bin.js");
}

/** 读一个 dsh 入口实际的 dsh 与 cordis 版本。 */
export function dshVersionsOf(bin) {
  const dsh = execFileSync(process.execPath, [bin, "--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }).trim();
  let cordis;
  try {
    cordis = JSON.parse(readFileSync(createRequire(resolve(bin)).resolve("@deepseek-ai/cordis/package.json"), "utf8")).version;
  } catch {
    cordis = "（从 bin 所在位置解析不到 @deepseek-ai/cordis）";
  }
  return { dsh, cordis };
}

const asserted = new Map();

/**
 * 断言 dsh 入口的版本等于钉住值；不一致抛错并写明期望值与实际值。同一进程内同一 bin 只跑一次。
 * @param {string} [bin] 缺省 {@link dshBinOf}。
 * @returns {{ bin: string, dsh: string, cordis: string }}
 */
export function assertDshVersion(bin = dshBinOf(), root = REPO) {
  const key = `${root}\0${bin}`;
  const done = asserted.get(key);
  if (done !== undefined) return done;
  const pin = pinnedDsh(root);
  let actual;
  try {
    actual = dshVersionsOf(bin);
  } catch (error) {
    throw new Error(`dsh 版本断言失败：跑不了 ${bin} --version（期望 ${pin.version}）：${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
  const wrong = [];
  if (actual.dsh !== pin.version) wrong.push(`dsh 期望 ${pin.version}，实际 ${actual.dsh}`);
  if (actual.cordis !== pin.cordis) wrong.push(`cordis 期望 ${pin.cordis}，实际 ${actual.cordis}`);
  if (wrong.length) throw new Error(`dsh 版本断言失败（${bin}）：${wrong.join("；")}。改 DSH_BIN / DSH_SRC 指向钉住版本的检出，或先升级 orkest.dsh`);
  const result = { bin, ...actual };
  asserted.set(key, result);
  return result;
}

/** 源码检出版：断言 `<src>/apps/cli/lib/bin.js` 的版本。 */
export function assertDshSrc(src = dshSrcOf(), root = REPO) {
  assertDshVersion(join(src, "apps", "cli", "lib", "bin.js"), root);
  return src;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, arg] = process.argv.slice(2);
  try {
    if (command === "bin") console.log(dshBinOf());
    else if (command === "src") console.log(dshSrcOf());
    else if (command === "assert") {
      const r = assertDshVersion(arg ?? dshBinOf());
      console.error(`dsh-pin: ${r.bin} = dsh ${r.dsh} / cordis ${r.cordis}`);
    } else {
      console.error("用法：node tools/dsh-pin.mjs bin | src | assert [bin]");
      process.exit(2);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
