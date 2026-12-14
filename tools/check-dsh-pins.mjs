#!/usr/bin/env node
/**
 * dsh 依赖版本门禁（F052 FR-001 / FR-002，design §4）。
 *
 * 根 `package.json` 的 `orkest.dsh` 是唯一的钉住来源：
 *
 *     "orkest": { "dsh": {
 *       "version": "<dsh 版本>", "distTag": "...", "mirrorCommit": "...",
 *       "node": "<engines.node 的期望值，与 dsh 的 engines 一致>",
 *       "pins": { "@deepseek-ai/cordis": "...", "@deepseek-ai/cordis-plugin-loader": "...",
 *                 "@deepseek-ai/schemastery": "...", "zod": "..." } } }
 *
 * 规则（任一不满足即红，报出文件、字段、包名、实际值与期望值）：
 *   1. 每个工作区清单（根、`packages/*`、`bundle`、`e2e/support/*`；不含 `spikes/` 等历史目录）的
 *      `dependencies` / `devDependencies` / `peerDependencies` / `optionalDependencies` 里的 `@deepseek-ai/*`
 *      必须写精确版本——dist-tag（`latest`、`next`…）、范围（`^`、`~`、`>=`、`*`…）、`workspace:` 一律拒绝；
 *   2. 其中 `@deepseek-ai/cordis`、`@deepseek-ai/cordis-plugin-loader`、`@deepseek-ai/schemastery` 有各自的版本线，
 *      必须等于 `orkest.dsh.pins` 里的值；dsh 系列（`@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*`）必须等于 `orkest.dsh.version`；
 *      别的 `@deepseek-ai/*`（`cosmokit`、`node-addon-system*` 等自有版本线、不钉在这里的包）只要求精确版本（F052-CODE-008）；
 *   3. 根清单必须声明 `engines.node`，且等于 `orkest.dsh.node`；其它清单声明了 `engines.node` 时同样必须相等；
 *   4. `pnpm-lock.yaml` 里 `zod` **恰好**一个版本，且等于 `orkest.dsh.pins.zod`（两份 zod 时类型检查出 47 个
 *      TS2345 / TS2589、typert 构建失败，F052 试升级 N1；一个都认不出 = lockfile 格式变了或解析坏了，同样判红，F052-CODE-007）；
 *   5. `pnpm-lock.yaml` 的 `packages:` 段（含传递依赖）里：dsh 系列只能是 `orkest.dsh.version`，钉住的三个包只能是各自的钉住值，
 *      任一 `@deepseek-ai/*` 不得解析出两个版本（清单都对、旧版 dsh 包经传递依赖进来时规则 1–2 看不到，F052-CODE-008）。
 *
 * 用法：node tools/check-dsh-pins.mjs
 * 退出码 0 = 全部合规；1 = 有违规。
 */
import fs from "node:fs";
import path from "node:path";

/** 有自己版本线、不跟 dsh 版本走的上游包（design §4）。 */
export const OWN_VERSION_LINE = ["@deepseek-ai/cordis", "@deepseek-ai/cordis-plugin-loader", "@deepseek-ai/schemastery"];
/** 跟 dsh 版本走的包：`@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*`（F052-CODE-008：不再是「其余 `@deepseek-ai/*` 一律跟 dsh」）。 */
export const DSH_LINE = /^@deepseek-ai\/dsh(?:-|$)/;
/** `orkest.dsh.pins` 必须给出的键。 */
export const REQUIRED_PINS = [...OWN_VERSION_LINE, "zod"];
export const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
/** 精确版本：`主.次.修订`，可带预发布与构建标识；其余写法都算 dist-tag 或范围。 */
export const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** 不扫的目录：依赖、历史探针与归档、设计稿、构建产物。 */
const SKIP_DIRS = new Set(["node_modules", "spikes", "docs", "conversations", "lib", "dist", "test-results"]);

/** 找出仓内全部清单（相对路径，根清单记作 `package.json`）。 */
export function findManifests(root) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(root, rel);
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const child = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) {
        if (child !== "ui" && !SKIP_DIRS.has(entry.name)) walk(child);
      } else if (entry.name === "package.json") {
        out.push(child.split(path.sep).join("/"));
      }
    }
  };
  walk("");
  return out.sort();
}

/** 从 lockfile 文本里取 zod 的全部版本（`zod@4.6.6:`、`(zod@4.6.6)` 等写法；不误认 `@x/zod`）。 */
export function zodVersionsInLock(text) {
  const versions = new Set();
  for (const m of text.matchAll(/(?<![\w/@.-])zod@(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/g)) versions.add(m[1]);
  return [...versions].sort();
}

/**
 * lockfile `packages:` 段里解析出的包与版本（键 `name@version:` 或 `'@scope/name@version':`；`snapshots:` 段带 peer 后缀的重复键不读）。
 * @returns {Map<string, string[]>} 包名 → 版本（排序去重）。
 */
export function lockPackagesOf(text) {
  const out = new Map();
  let inPackages = false;
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) { inPackages = /^packages:\s*$/.test(line); continue; }
    if (!inPackages) continue;
    const m = /^ {2}'?((?:@[^@\s'/]+\/)?[^@\s'/]+)@([^:'(\s]+)'?:\s*$/.exec(line);
    if (m === null) continue;
    const versions = out.get(m[1]) ?? new Set();
    versions.add(m[2]);
    out.set(m[1], versions);
  }
  return new Map([...out].map(([name, versions]) => [name, [...versions].sort()]));
}

/**
 * 检查一组清单与 lockfile。
 * @param {Record<string, any>} manifests 相对路径 → 解析后的 package.json；必须含根 `package.json`。
 * @param {string | null} lockText `pnpm-lock.yaml` 全文；缺失传 null。
 * @returns {string[]} 违规列表。
 */
export function checkPins(manifests, lockText) {
  const errors = [];
  const root = manifests["package.json"];
  if (!root) return ["缺少根 package.json"];
  const dsh = root.orkest?.dsh;
  if (!dsh || typeof dsh !== "object") return ["package.json: 缺少 orkest.dsh（钉住版本的唯一来源）"];

  const version = dsh.version;
  if (typeof version !== "string" || !EXACT.test(version)) {
    errors.push(`package.json: orkest.dsh.version = ${JSON.stringify(version)}，须为精确版本`);
  }
  const pins = dsh.pins && typeof dsh.pins === "object" ? dsh.pins : {};
  for (const name of REQUIRED_PINS) {
    const pin = pins[name];
    if (typeof pin !== "string" || !EXACT.test(pin)) {
      errors.push(`package.json: orkest.dsh.pins[${JSON.stringify(name)}] = ${JSON.stringify(pin)}，须为精确版本`);
    }
  }
  if (typeof dsh.node !== "string" || !dsh.node.trim()) {
    errors.push(`package.json: orkest.dsh.node = ${JSON.stringify(dsh.node)}，须写明 engines.node 的期望值`);
  }

  for (const [file, manifest] of Object.entries(manifests).sort(([a], [b]) => a.localeCompare(b))) {
    for (const field of DEP_FIELDS) {
      for (const [name, spec] of Object.entries(manifest?.[field] ?? {})) {
        if (!name.startsWith("@deepseek-ai/")) continue;
        const expected = OWN_VERSION_LINE.includes(name) ? pins[name] : DSH_LINE.test(name) ? version : undefined;
        if (typeof spec !== "string" || !EXACT.test(spec)) {
          errors.push(`${file}: ${field}.${name} = ${JSON.stringify(spec)} 是 dist-tag 或范围写法，须写精确版本${expected === undefined ? "" : ` ${expected}`}`);
        } else if (expected !== undefined && spec !== expected) {
          errors.push(`${file}: ${field}.${name} = ${spec}，期望 ${expected}`);
        }
      }
    }
    const node = manifest?.engines?.node;
    if (file === "package.json" && node === undefined) {
      errors.push(`package.json: 缺少 engines.node，期望 ${dsh.node}`);
    } else if (node !== undefined && node !== dsh.node) {
      errors.push(`${file}: engines.node = ${JSON.stringify(node)}，期望 ${JSON.stringify(dsh.node)}`);
    }
  }

  if (lockText == null) {
    errors.push("缺少 pnpm-lock.yaml，无法核对 zod 只有一份");
  } else {
    const zod = zodVersionsInLock(lockText);
    if (zod.length === 0) {
      errors.push(`pnpm-lock.yaml: 认不出任何 zod 版本（期望恰好一份 ${pins.zod}；lockfile 格式变了或 zod 不在依赖树里）`);
    } else if (zod.length > 1) {
      errors.push(`pnpm-lock.yaml: zod 有 ${zod.length} 个版本 ${zod.join(" / ")}，只能有一份（${pins.zod}；改根 zod 后跑 pnpm dedupe）`);
    } else if (zod.length === 1 && zod[0] !== pins.zod) {
      errors.push(`pnpm-lock.yaml: zod = ${zod[0]}，期望 ${pins.zod}`);
    }
    for (const [name, versions] of lockPackagesOf(lockText)) {
      if (!name.startsWith("@deepseek-ai/")) continue;
      if (versions.length > 1) errors.push(`pnpm-lock.yaml: ${name} 解析出 ${versions.length} 个版本 ${versions.join(" / ")}，只能有一份`);
      const expected = OWN_VERSION_LINE.includes(name) ? pins[name] : DSH_LINE.test(name) ? version : undefined;
      if (expected === undefined) continue;
      for (const v of versions.filter((x) => x !== expected)) errors.push(`pnpm-lock.yaml: ${name}@${v}（含传递依赖），期望 ${expected}`);
    }
  }
  return errors;
}

/** 扫一个仓库根目录。 */
export function checkRepository(root = ".") {
  const manifests = {};
  for (const rel of findManifests(root)) manifests[rel] = JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
  const lock = path.join(root, "pnpm-lock.yaml");
  const errors = checkPins(manifests, fs.existsSync(lock) ? fs.readFileSync(lock, "utf8") : null);
  return { errors, count: Object.keys(manifests).length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { errors, count } = checkRepository(".");
  if (errors.length) {
    console.error(`check-dsh-pins: 发现 ${errors.length} 处违规`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(`check-dsh-pins: 全部通过（${count} 个清单）`);
}
