#!/usr/bin/env node
/**
 * 密钥与私人信息泄露扫描门禁（Fail-Closed）。
 *
 * 两种模式：
 *   - `--mode=public`（默认）：同时扫描真密钥、个人路径/邮箱、私有机群名、Tailscale 域名、
 *     禁止公开的私有目录（conversations / spikes / docs/features 等）以及公开仓 workflow 的 `self-hosted`。
 *     用于开源导出脚本（tools/export-oss.mjs）与公开仓 `npm run verify`。
 *   - `--mode=secrets-only`：只扫真实密钥与私钥块，允许私有研发文档里的路径/主机名。
 *
 * 用法：
 *   node tools/check-secrets.mjs [--mode=public|secrets-only] [--root=<dir>]
 * 退出码 0 = 零命中；1 = 发现违规。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "lib",
  "coverage",
  ".local",
  ".claude",
  ".omo",
  ".sdd",
  ".history",
  ".playwright-mcp",
  ".sisyphus",
  "e2e/.tmp",
  "e2e/test-results",
  "e2e/playwright-report",
  "e2e/blob-report",
  "tools/tests/.tmp-",
]);

const BINARY_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2",
  ".ttf", ".eot", ".pdf", ".zip", ".gz", ".tar", ".wasm", ".db", ".sqlite",
  ".mp4", ".mov", ".mp3", ".wav", ".otf",
]);

/** 明确标记为测试假串 / 脱敏占位符的行不判为真密钥。 */
const SAFE_PLACEHOLDER_HINT = /(?:SECRET-TOKEN|invalid-probe-token|deliberately-wrong-key|REDACTED|placeholder|example|dummy|fake[_-]|mock[_-]|test[_-]token|0123456789|xxxxxx)/i;

/** 真实密钥规则（两模式均生效）。 */
export const SECRET_RULES = [
  { id: "secret-api-key", desc: "疑似 API Key（sk-*）", re: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { id: "secret-gh-token", desc: "疑似 GitHub Token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { id: "secret-google-key", desc: "疑似 Google API Key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: "secret-aws-key", desc: "疑似 AWS Access Key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: "secret-private-key", desc: "疑似私钥块", re: /-----BEGIN (?:RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY-----/g },
  { id: "secret-bearer", desc: "疑似真实 Bearer Token", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{32,}\b/g },
];

/** 公开仓禁止出现的私人/内网信息规则（仅 public 模式生效）。 */
export const PRIVATE_RULES = [
  { id: "private-home-path", desc: "包含个人主目录路径", re: /(?:\/home\/georg\b|-home-georg-)/g },
  { id: "private-host", desc: "包含私有机群主机名", re: /\b(?:qiaozhi-(?:gp|svc|lt|ws|lab|vs)|tx_4c4g|cn_2c2g|us_2c2g|de_2c4g)\b/gi },
  { id: "private-tailnet", desc: "包含真实 Tailscale 域名", re: /\b[a-z0-9-]+\.tail[0-9a-f]{5,}\.ts\.net\b/gi },
  { id: "private-lan-ip", desc: "包含私有集群内网 IP", re: /\b(?:10\.31\.\d{1,3}\.\d{1,3}|100\.72\.250\.\d{1,3})\b/g },
  { id: "private-email", desc: "包含个人邮箱", re: /\bqiaozhi_li@126\.com\b/gi },
];

/** 公开仓严禁残留的私有顶层路径（仅 public 模式生效）。 */
export const FORBIDDEN_PUBLIC_PATHS = [
  "conversations",
  "spikes",
  "docs/features",
  "docs/bugs",
  "docs/reviews",
  "docs/research",
  "ui-reference",
  "BACKLOG.md",
  "t3.json",
  ".sdd.json",
];

/** 扫描单段文本，返回违规列表。 */
export function scanText(relPath, text, { mode = "public" } = {}) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  const rules = mode === "public" ? [...SECRET_RULES, ...PRIVATE_RULES] : SECRET_RULES;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes("check-secrets:ignore")) continue;
    for (const rule of rules) {
      rule.re.lastIndex = 0;
      let match;
      while ((match = rule.re.exec(line)) !== null) {
        if (rule.id.startsWith("secret-") && SAFE_PLACEHOLDER_HINT.test(line)) continue;
        findings.push({
          file: relPath,
          line: i + 1,
          rule: rule.id,
          desc: rule.desc,
          sample: match[0].slice(0, 16) + (match[0].length > 16 ? "..." : ""),
        });
      }
    }
  }

  if (mode === "public" && /^\.github\/workflows\/.+\.ya?ml$/u.test(relPath)) {
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*runs-on:.*self-hosted/i.test(lines[i]) || /^\s*-\s*self-hosted\b/i.test(lines[i])) {
        findings.push({
          file: relPath,
          line: i + 1,
          rule: "public-self-hosted-runner",
          desc: "公开仓 workflow 不得使用 self-hosted runner",
          sample: lines[i].trim(),
        });
      }
    }
  }

  return findings;
}

function shouldSkipDir(rel) {
  const base = path.basename(rel);
  if (SKIP_DIRS.has(base) || SKIP_DIRS.has(rel)) return true;
  if (rel.startsWith("tools/tests/.tmp-")) return true;
  if (rel.startsWith("packages/") && rel.endsWith("/lib")) return true;
  return false;
}

function walkFiles(root, dir = root, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (shouldSkipDir(rel)) continue;
      walkFiles(root, full, out);
    } else if (entry.isFile()) {
      if (BINARY_EXT.has(path.extname(entry.name).toLowerCase())) continue;
      out.push({ full, rel });
    }
  }
  return out;
}

/** 扫描整个目录树，返回违规列表。 */
export function scanRepository(root = process.cwd(), { mode = "public" } = {}) {
  const findings = [];
  if (mode === "public") {
    for (const forbidden of FORBIDDEN_PUBLIC_PATHS) {
      if (fs.existsSync(path.join(root, forbidden))) {
        findings.push({
          file: forbidden,
          line: 0,
          rule: "forbidden-public-path",
          desc: "公开仓不得包含该私有路径",
          sample: forbidden,
        });
      }
    }
  }

  for (const { full, rel } of walkFiles(root)) {
    if (rel === "tools/check-secrets.mjs") continue;
    const stat = fs.statSync(full);
    if (stat.size > 4 * 1024 * 1024) continue;
    const buf = fs.readFileSync(full);
    if (buf.subarray(0, 512).includes(0)) continue; // 二进制跳过
    findings.push(...scanText(rel, buf.toString("utf8"), { mode }));
  }

  return findings;
}

function parseArgs(argv) {
  let mode = "public";
  let root = process.cwd();
  for (const arg of argv) {
    if (arg.startsWith("--mode=")) mode = arg.slice("--mode=".length);
    else if (arg.startsWith("--root=")) root = path.resolve(arg.slice("--root=".length));
  }
  if (mode !== "public" && mode !== "secrets-only") {
    throw new Error(`未知模式：${mode}（支持 public | secrets-only）`);
  }
  return { mode, root };
}

const isCli = process.argv[1] &&
  path.basename(process.argv[1]) === path.basename(fileURLToPath(import.meta.url));
if (isCli) {
  const { mode, root } = parseArgs(process.argv.slice(2));
  const findings = scanRepository(root, { mode });
  if (findings.length === 0) {
    console.log(`check-secrets: 零命中（mode=${mode}）`);
    process.exit(0);
  }
  console.error(`check-secrets: 发现 ${findings.length} 处违规（mode=${mode}）`);
  for (const f of findings.slice(0, 50)) {
    const loc = f.line > 0 ? `${f.file}:${f.line}` : f.file;
    console.error(`  - ${loc} [${f.rule}] ${f.desc} (${f.sample})`);
  }
  if (findings.length > 50) {
    console.error(`  ... 另有 ${findings.length - 50} 处已省略`);
  }
  process.exit(1);
}
