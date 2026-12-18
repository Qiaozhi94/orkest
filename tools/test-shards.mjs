#!/usr/bin/env node
/**
 * 把 `node --test` 的文件集分片并行跑（用户 2026-11-22：ci:local 的 e2e 串行约 30 分钟，等待太长）。
 *
 * 用法与 `node --test` 相同：`node tools/test-shards.mjs [选项…] <glob…>`。分片数取 `ORKEST_TEST_SHARDS`（缺省 1）：
 * - 1：通常原样执行 `node --test`；含 F056 视觉验收时按文件顺序运行，以便单独隔离其快照库；
 * - N > 1：N 个 worker 从同一个队列取文件（谁空谁取，自动均衡），每个文件单独 `node --test <选项> <文件>`；
 *   每个 worker 用自己的临时 `DSH_HOME` 与 `ORKEST_E2E_PROFILE=<基名>-s<i>`，互不改写对方的 profile（e2e 一个 spec 起一个 dsh）；
 *   各文件输出整段缓冲、跑完再打印，不交错；末尾汇总计数与失败文件，任一文件失败即退出码 1。
 * 上次各文件的耗时记在 `~/.cache/orkest/test-durations.json`，下次先发最慢的文件（缺记录的视为最慢，排最前）。
 * 分道（`ORKEST_TEST_LANES=<json>`，真实 CLI 冒烟用，见 `tools/smoke-lanes.json`）：各道并行、道内按脚本顺序串行，
 * 不在任何道里的文件在各道跑完后串行跑——同一时刻同一个 CLI 只有一个用例在用（共用登录与额度）。道里的条目可写成
 * `{file, env}`：该文件带这组额外环境变量跑（同一文件可在两道里各带一组，如 handoff 按执行器拆成两半）。
 * 门禁 `check:silent-failures` 把本脚本当作 `node --test` 的等价写法解析参数（BUG-20261122004 同批）。
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { smokeCliSkip } from "../e2e/support/smoke-cli-selection.ts";

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith("-"));
const globs = args.filter((a) => !a.startsWith("-"));
const shards = Math.max(1, Number.parseInt(process.env.ORKEST_TEST_SHARDS ?? "1", 10) || 1);
const exclude = process.env.ORKEST_TEST_EXCLUDE_FILE;
const lanesFile = process.env.ORKEST_TEST_LANES;
const useSmokeSelection = lanesFile !== undefined && process.env.ORKEST_SMOKE === "1" && Boolean(process.env.ORKEST_SMOKE_DISABLED_EXECUTORS);

// 保留参数里的先后（分道与 serialAfter 按脚本顺序跑；未分道的共享队列另按耗时排序）。
const matched = [...new Set(globs.flatMap((g) => fs.globSync(g.replace(/^["']|["']$/gu, "")).sort()))];
const norm = (f) => path.normalize(f);
const files = exclude === undefined ? matched : matched.filter((file) => norm(file) !== norm(exclude));
if (exclude !== undefined && (files.length === matched.length || files.length === 0)) {
  console.error(`独立运行的文件必须匹配测试集中的一个文件，且测试集仍需有其它文件：${exclude}`);
  process.exit(1);
}
const visualSpec = path.resolve("e2e/workbench-layout.spec.ts");
const needsVisualHome = (file) => process.env.ORKEST_E2E === "1" && path.resolve(file) === visualSpec;
if (shards === 1 && !useSmokeSelection && !files.some(needsVisualHome)) {
  const testArgs = exclude === undefined ? args : [...flags, ...files];
  const r = spawnSync(process.execPath, ["--test", ...testArgs], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
const cacheFile = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "orkest", "test-durations.json");
const readCache = () => { try { return JSON.parse(fs.readFileSync(cacheFile, "utf8")); } catch { return {}; } };
const cache = readCache();
const laneConfig = lanesFile === undefined ? undefined : JSON.parse(fs.readFileSync(lanesFile, "utf8"));
const lanes = laneConfig?.lanes;
/** 道里的一条：文件 + 额外环境变量（纯字符串条目没有额外环境变量）。 */
const entryOf = (e) => (typeof e === "string" ? { file: e } : e);
const job = (file, env = {}, executor) => ({
  file, env, executor, label: Object.keys(env).length === 0 ? file : `${file} [${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")}]`,
});
const inLane = new Set(lanes === undefined ? [] : Object.values(lanes).flat().map((e) => norm(entryOf(e).file)));
/** 分道：每道一个队列；未分道：单分片保留文件顺序，多分片共享队列先发最慢的。 */
const orderedFiles = shards === 1 ? files : [...files].sort((a, b) => (cache[b] ?? Infinity) - (cache[a] ?? Infinity) || a.localeCompare(b));
const queues = lanes === undefined
  ? [orderedFiles.map((f) => job(f))]
  : Object.entries(lanes).map(([lane, list]) => list.map(entryOf).filter((e) => files.some((f) => norm(f) === norm(e.file)))
    .map((e) => job(e.file, e.env, e.executor ?? laneConfig.laneExecutors?.[lane]))).filter((q) => q.length > 0);
const serialAfter = lanes === undefined ? [] : files.filter((f) => !inLane.has(norm(f))).map((f) => job(f));
const layout = lanes === undefined ? `${shards} 片` : `${queues.length} 道${shards === 1 ? "串行" : "并行"} + ${serialAfter.length} 个串行`;
const profileBase = process.env.ORKEST_E2E_PROFILE ?? "orkest-e2e";
const results = [];
let skippedJobs = 0;
const started = Date.now();

/** 从 node:test 的汇总行里取计数（`ℹ pass 3` / `# pass 3`）。 */
function countsOf(output) {
  const out = {};
  for (const key of ["tests", "pass", "fail", "skipped", "todo"]) {
    const m = new RegExp(`^(?:ℹ|#) ${key} (\\d+)$`, "mu").exec(output);
    out[key] = m ? Number(m[1]) : 0;
  }
  return out;
}

function runFile({ file, env: extra, label }, env) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, ["--test", ...flags, file], { env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    child.on("close", (code, signal) => resolve({ file, label, code: code ?? 1, signal, ms: Date.now() - t0, output }));
  });
}

async function worker(i, queue) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `orkest-shard-${i}-`));
  const env = { ...process.env, DSH_HOME: home, ORKEST_E2E_PROFILE: `${profileBase}-s${i}` };
  let failed = false;
  for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
    const skip = item.executor === undefined ? undefined : smokeCliSkip(item.executor);
    if (skip !== undefined) {
      skippedJobs++;
      process.stdout.write(`\n== [shard ${i}] ${item.label} · SKIP（${skip}）\n`);
      continue;
    }
    // 视觉基准会显示实际快照库字节数，不能混入同一分片先前用例的快照。
    const testEnv = needsVisualHome(item.file)
      ? { ...env, DSH_HOME: fs.mkdtempSync(path.join(home, "f056-visual-")) }
      : env;
    const r = await runFile(item, testEnv);
    const ok = r.code === 0;
    failed ||= !ok;
    results.push({ ...r, ok, counts: countsOf(r.output) });
    process.stdout.write(`\n== [shard ${i}] ${r.label} · ${(r.ms / 1000).toFixed(1)}s · ${ok ? "PASS" : `FAIL（退出码 ${r.code}${r.signal ? ` / ${r.signal}` : ""}）`}\n${r.output}`);
  }
  if (failed) process.stdout.write(`\n== [shard ${i}] 有失败，保留 DSH_HOME 供排查：${home}\n`);
  else fs.rmSync(home, { recursive: true, force: true });
}

if (lanes === undefined) await Promise.all(Array.from({ length: Math.min(shards, files.length) }, (_, i) => worker(i, queues[0])));
else {
  if (shards === 1) {
    for (const [i, queue] of queues.entries()) await worker(i, queue);
  } else await Promise.all(queues.map((q, i) => worker(i, q)));
  if (serialAfter.length > 0) await worker(queues.length, serialAfter);
}

const next = readCache();
for (const r of results) next[r.label] = r.ms;
try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, `${JSON.stringify(next, null, 2)}\n`); } catch { /* 缓存只影响排序 */ }

const total = { tests: 0, pass: 0, fail: 0, skipped: 0, todo: 0 };
for (const r of results) for (const k of Object.keys(total)) total[k] += r.counts[k];
const bad = results.filter((r) => !r.ok);
process.stdout.write(`\n== test-shards：${files.length} 个文件 · ${layout} · 墙钟 ${((Date.now() - started) / 60000).toFixed(1)} 分钟\n`);
if (skippedJobs > 0) process.stdout.write(`== 按日用开关跳过的文件或分道：${skippedJobs}\n`);
for (const k of Object.keys(total)) process.stdout.write(`ℹ ${k} ${total[k]}\n`);
if (bad.length > 0) {
  process.stdout.write(`== 失败文件（${bad.length}）：\n${bad.map((r) => `  ${r.label}`).join("\n")}\n`);
  process.exit(1);
}
