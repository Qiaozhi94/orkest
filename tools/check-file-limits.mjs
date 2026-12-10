#!/usr/bin/env node
/**
 * 生产源文件的行数硬上限门禁（SOP「Code Quality」：200 行建议拆分 / 350 行硬上限）。
 *
 * 为什么要有门禁：这条规则此前只写在文档里，靠人守。检视 Round 1 的
 * F002-CODE-013 就是它失效的后果——`registry.ts` 长到 468 行，多条生命周期缺陷聚在
 * 同一个文件里，而没有任何一步流程会因此变红。
 *
 * 范围：`packages/*&#47;src/**` 下的**全部生产源文件扩展名**（ts/tsx/js/jsx/mjs/cjs）。
 * 只扫 `.ts` 会留一个静默缺口：第一个 `.tsx`（Core UI 的面板迟早要写）可以随便长到上千行
 * 而门禁不响（检视 F002-CODE-018）。测试、验收探针、门禁脚本本身不在此列——它们的长度
 * 问题靠评审，不靠这条线。
 * 用法：node tools/check-file-limits.mjs
 * 退出码 0 = 全部通过；1 = 存在超限文件。
 */
import fs from "node:fs";
import path from "node:path";

/** 硬上限（SOP §Code Quality）。 */
export const HARD_LIMIT = 350;

/** 生产源文件扩展名：新增一种语言 / 形态时在这里加，别再让门禁漏扫。 */
export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

/** 递归列出一个目录下的生产源文件。 */
function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) out.push(p);
  }
  return out;
}

/** 收集所有产品源文件（相对仓库根的路径）。 */
export function productionSources(root) {
  const packages = path.join(root, "packages");
  if (!fs.existsSync(packages)) return [];
  const out = [];
  for (const pkg of fs.readdirSync(packages, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    out.push(...walk(path.join(packages, pkg.name, "src")).map((p) => path.relative(root, p)));
  }
  return out.sort();
}

/**
 * 校验一个仓库：返回超限文件列表（空数组 = 通过）。
 * @param {string} root 仓库根目录
 */
export function verifyFileLimits(root) {
  const violations = [];
  for (const rel of productionSources(root)) {
    const lines = countLines(fs.readFileSync(path.join(root, rel), "utf8"));
    if (lines > HARD_LIMIT) violations.push({ file: rel, lines });
  }
  return violations;
}

/**
 * 真实行数：末尾换行是正常写法，不该让文件凭空多一行。
 *
 * `split("\n").length` 会把「350 行 + 末尾换行」数成 351 —— 门禁比 SOP 严一行，
 * 恰好写到 350 行的文件会被冤枉判红（检视 F002-CODE-022）。
 * @param {string} content 文件内容
 */
export function countLines(content) {
  if (content.length === 0) return 0;
  const withoutTrailingNewline = content.endsWith("\n") ? content.slice(0, -1) : content;
  return withoutTrailingNewline.split("\n").length;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const violations = verifyFileLimits(process.cwd());
  if (violations.length === 0) {
    console.log("check-file-limits: 全部通过");
    process.exit(0);
  }
  console.error("check-file-limits: 失败");
  for (const v of violations) {
    console.error(`  - ${v.file}: ${v.lines} 行 > 硬上限 ${HARD_LIMIT}（SOP §Code Quality：拆分它）`);
  }
  process.exit(1);
}
