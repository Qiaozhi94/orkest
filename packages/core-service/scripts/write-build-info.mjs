#!/usr/bin/env node
/**
 * F013 T015（`FR-008`；design §4）—— 构建时在 `lib/` 写 `build-info.json`，供 `coreFacts()` 与设置「Orkest」行显示。
 *
 * - `version` 取 `bundle/package.json`（Orkest Core bundle 的版本）；
 * - `commit` 取 `git rev-parse --short=8 HEAD`（构建所在检出）；
 * 任何一项取不到写 `unknown`，不让构建失败（脱离 git 的打包、没有 bundle 目录的安装都照常）。
 * 这是构建脚本、不是插件运行时，所以直接用 child_process（静默失效 #1 / #30 管的是 `src/` 的运行时代码）。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = join(PACKAGE_ROOT, '..', '..')

/** @param {string} repoRoot @returns {{ version: string, commit: string }} */
export function buildInfoOf(repoRoot) {
  let version = 'unknown'
  try {
    const v = JSON.parse(readFileSync(join(repoRoot, 'bundle', 'package.json'), 'utf8')).version
    if (typeof v === 'string' && v.trim() !== '') version = v
  } catch { /* unknown */ }
  let commit = 'unknown'
  try {
    const out = execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim()
    if (/^[0-9a-f]{4,40}$/u.test(out)) commit = out
  } catch { /* unknown */ }
  return { version, commit }
}

/** @param {string} out @param {string} repoRoot */
export function writeBuildInfo(out, repoRoot) {
  const info = buildInfoOf(repoRoot)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, `${JSON.stringify(info, null, 2)}\n`)
  return info
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const info = writeBuildInfo(process.argv[2] ?? join(PACKAGE_ROOT, 'lib', 'build-info.json'), process.argv[3] ?? REPO_ROOT)
  process.stdout.write(`build-info: ${info.version} (${info.commit})\n`)
}
