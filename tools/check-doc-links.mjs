#!/usr/bin/env node
/**
 * Markdown 链接存在性检查（骨架版）。
 *
 * 扫描仓库内所有 .md 文件（跳过 gitignored 目录），校验相对链接的目标存在：
 *   - 跳过 http(s)://、mailto:、#anchor、空链接
 *   - 跳过 fenced code block 内的链接
 *   - 目标为目录时要求存在；目标为文件时要求存在
 *   - 校验 .md 链接是否指向真实文件（含 docs/ 内互链）
 *
 * 基线实现：只证明「链接目标存在」，不校验锚点、所有权与语义。
 * 用法：node tools/check-doc-links.mjs
 * 退出码 0 = 全部通过；1 = 存在坏链接。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd();
// 这些目录下的 .md 不属于人工维护的项目文档，不检查。conversations 是原始会话
// 证据归档，其中会忠实保留历史消息里的绝对路径、示例链接与已删除临时文件。
const SKIP_DIRS = new Set([
  "node_modules", ".git", ".local", ".history", ".claude", ".agents",
  "dist", "build", "coverage", ".pytest_cache", ".ruff_cache", "__pycache__",
  ".playwright-mcp", ".sisyphus", "e2e/.tmp", "e2e/test-results",
  "e2e/playwright-report", "e2e/blob-report", "conversations", "oss-overlay",
]);

function walkMdFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") && entry.name !== ".github") continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkMdFiles(p));
    else if (entry.name.endsWith(".md")) out.push(p);
  }
  return out;
}

function stripCodeBlocks(text) {
  return text.replace(/```[\s\S]*?```/g, "\n```\n");
}

/** 提取 markdown 链接目标（跳过图片、行内代码与 fenced code block）。 */
function linkTargets(text) {
  // 先剥行内代码（`...`），其中的 [x](y) 不是链接；再剥 fenced code block。
  const clean = stripCodeBlocks(text).replace(/`[^`]*`/g, "");
  const targets = [];
  for (const m of clean.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    let t = m[1].trim();
    t = t.replace(/^<(.+)>$/, "$1"); // 尖括号包裹
    t = t.split(/\s+/)[0];            // 去掉 title
    t = t.split("#")[0];              // 去掉锚点
    if (!t || t.startsWith("http:") || t.startsWith("https:") ||
        t.startsWith("mailto:") || t.startsWith("//")) continue;
    targets.push(t);
  }
  return targets;
}

export function verifyLinks(root = ROOT) {
  const errors = [];
  const files = walkMdFiles(root);
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(root, file).split(path.sep).join("/");
    for (const t of linkTargets(text)) {
      const target = path.resolve(path.dirname(file), t);
      if (!target.startsWith(path.resolve(root) + path.sep) && target !== path.resolve(root)) {
        errors.push(`${rel}: 链接逃逸仓库根: ${t}`);
        continue;
      }
      if (!fs.existsSync(target)) {
        errors.push(`${rel}: 链接目标不存在: ${t}`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function main() {
  const { ok, errors } = verifyLinks();
  if (ok) {
    console.log("check-doc-links: 全部通过");
    process.exit(0);
  }
  console.error("check-doc-links: 失败");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

const isCli = process.argv[1] &&
  path.basename(process.argv[1]) === path.basename(fileURLToPath(import.meta.url));
if (isCli) {
  main();
}
