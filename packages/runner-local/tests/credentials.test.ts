/**
 * T008 / DR-002 / NFR-003 / AC-011 —— 凭据纪律（仓库扫描 + 一条正例）。
 *
 * 静默失效清单第 9 条：**不复制 CLI 凭据文件**。副本会触发一次 token 刷新，服务端轮换会让
 * 用户本机原本好好的登录失效——破坏后不会立刻报错，用户第二天才发现自己被登出了。
 * 因此这里用扫描用例把「代码路径不存在」变成可回归的事实，而不是靠评审时的自觉。
 *
 * 三条断言：
 *   A 本包源码不得提及任何 CLI 凭据文件路径，也不得出现任何文件复制 API；
 *   B 全仓 `packages/<name>/src` 下由显式登记的实现接触凭据路径，并分别核查允许的文件操作；
 *   C 本包导出的 API 形状里不得有明文凭据字段；API key 只经 `env` 注入（正例实跑证明透传成立）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createLocalRunner } from '../src/index.ts'
import type { LocalRunner, ManagedProcess } from '../src/index.ts'

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const REPO_ROOT = dirname(dirname(PACKAGE_ROOT))
const SRC_ROOT = join(PACKAGE_ROOT, 'src')

/** CLI 凭据文件的落点，仅允许下方登记的两个模块使用。 */
const CREDENTIAL_PATHS = [
  /auth\.json/u, // ~/.codex/auth.json
  /\.credentials\.json/u, // ~/.claude/.credentials.json
  /credentials\.json/u,
  /\.netrc/u,
  /\.git-credentials/u,
  /keytar|libsecret/u, // 系统钥匙串读取器
]

/**
 * F014 的 Claude 额度读取器（PRD §9 Q-020 / F014 spec Q-001，用户 2026-10-31 裁决：读 CLI 凭据里的
 * access token、经 `oauth/usage` 只读读额度，过期不刷新）。它可以提及凭据路径，但必须**只读**：不得出现任何复制 / 写入 /
 * 改名 / 链接 API（见 B 的豁免分支；`executor-claude-code/tests/approval.test.ts` 另锁它只从 node:fs 导入 readFileSync）。
 */
const CREDENTIAL_READERS = new Set(['packages/executor-claude-code/src/quota.ts'])
/** F054 DR-001：Codex 隔离核验只允许读取凭据路径的元数据。 */
const CODEX_CREDENTIAL_METADATA = 'packages/executor-codex/src/private-storage.ts'
/** 豁免文件里不得出现的写入类 API（复制之外）。 */
const WRITE_APIS = [/\bwriteFile(?:Sync)?\s*\(/u, /\bappendFile(?:Sync)?\s*\(/u, /\brename(?:Sync)?\s*\(/u, /\b(?:sym)?link(?:Sync)?\s*\(/u, /createWriteStream/u]

/** 文件复制 API（本包一个都不该有；别的包不得与凭据同时出现）。 */
const COPY_APIS = [/\bcopyFileSync\s*\(/u, /\bcopyFile\s*\(/u, /\bcpSync\s*\(/u, /\bcp\s*\(/u, /\.cp\s*\(/u]

/** 明文凭据字段（出现在导出的对象 / 接口形状里即为违规）。 */
const PLAINTEXT_FIELDS = [
  /\b(apiKey|api_key)\s*\??\s*:/u,
  /\b(accessToken|access_token|refreshToken|refresh_token)\s*\??\s*:/u,
  /\b(clientSecret|client_secret|password|passwd)\s*\??\s*:/u,
]

function collectSources(root: string): string[] {
  const files: string[] = []
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.tsx?$/u.test(entry.name)) files.push(path)
    }
  }
  walk(root)
  return files
}

function matches(source: string, patterns: readonly RegExp[]): string[] {
  return patterns.filter(pattern => pattern.test(source)).map(pattern => String(pattern))
}

test('A（AC-011）：runner-local 源码不提及凭据文件，也不出现任何复制 API', () => {
  const files = collectSources(SRC_ROOT)
  assert.ok(files.length > 0, `${SRC_ROOT} 下没有源文件——扫描会假绿`)

  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    const pathHits = matches(source, CREDENTIAL_PATHS)
    assert.deepEqual(pathHits, [], `${relative(REPO_ROOT, file)} 提及了 CLI 凭据文件（命中 ${pathHits.join(', ')}）`)
    const copyHits = matches(source, COPY_APIS)
    assert.deepEqual(
      copyHits,
      [],
      `${relative(REPO_ROOT, file)} 出现文件复制 API（命中 ${copyHits.join(', ')}）：凭据副本会让用户本机登录失效`,
    )
  }
})

test('B（AC-011 / DR-002）：全仓文件操作遵守 CLI 凭据边界', () => {
  const packagesRoot = join(REPO_ROOT, 'packages')
  const scanned: string[] = []
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const src = join(packagesRoot, entry.name, 'src')
    try {
      scanned.push(...collectSources(src))
    } catch {
      // 该包没有 src/ 目录：跳过（不是静默通过——下面断言扫到的文件数不为零）。
    }
  }
  assert.ok(scanned.length > 0, '没有任何 packages/*/src 文件被扫到，扫描会假绿')
  for (const reader of [...CREDENTIAL_READERS, CODEX_CREDENTIAL_METADATA]) assert.ok(scanned.some(f => relative(REPO_ROOT, f).split('\\').join('/') === reader), `登记文件 ${reader} 不存在`)

  for (const file of scanned) {
    const source = readFileSync(file, 'utf8')
    const path = relative(REPO_ROOT, file).split('\\').join('/')
    if (path === CODEX_CREDENTIAL_METADATA) {
      const imports = source.match(/^import .+$/gmu) ?? []
      assert.deepEqual(imports, ["import { lstat, readdir, realpath } from 'node:fs/promises'", "import { isAbsolute, join, relative } from 'node:path'"])
      assert.deepEqual(matches(source, [...COPY_APIS, ...WRITE_APIS, /\b(?:require|import)\s*\(/u, /\b(?:readFile|open|createReadStream)(?:Sync)?\s*\(/u]), [])
      continue
    }
    if (CREDENTIAL_READERS.has(path)) {
      const writeHits = matches(source, [...COPY_APIS, ...WRITE_APIS])
      assert.deepEqual(writeHits, [], `${relative(REPO_ROOT, file)} 是只读凭据的豁免文件，却出现了复制 / 写入 API（命中 ${writeHits.join(', ')}）`)
      continue
    }
    const pathHits = matches(source, CREDENTIAL_PATHS)
    assert.deepEqual(pathHits, [], `${relative(REPO_ROOT, file)} 提及了 CLI 凭据文件（命中 ${pathHits.join(', ')}）`)

    if (matches(source, COPY_APIS).length > 0) {
      assert.ok(
        !/credential|credentials|凭据|登录态/iu.test(source),
        `${relative(REPO_ROOT, file)} 同时出现复制 API 与凭据字样：这是复制凭据文件的高危形态`,
      )
    }
  }
})

test('C（DR-002）：本包导出的 API 形状里没有明文凭据字段', () => {
  const files = collectSources(SRC_ROOT)
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    const hits = matches(source, PLAINTEXT_FIELDS)
    assert.deepEqual(
      hits,
      [],
      `${relative(REPO_ROOT, file)} 出现明文凭据字段（命中 ${hits.join(', ')}）：API key 只能经 env 注入，不得进对象形状`,
    )
  }
})

test('C+（NFR-003）：API key 只经 env 注入——显式 env 透传到子进程', async () => {
  const ctx = new Context()
  const runtime = new LocalSubprocessRuntime(ctx)
  const runner: LocalRunner = createLocalRunner(runtime)
  const child: ManagedProcess = runner.spawn({
    argv: [
      process.execPath,
      '-e',
      "console.log(JSON.stringify({ plain: process.env.ORKEST_TEST_ENV_VALUE, keyed: process.env.ORKEST_TEST_API_KEY }))",
    ],
    cwd: PACKAGE_ROOT,
    env: { ORKEST_TEST_ENV_VALUE: 'plain-value', ORKEST_TEST_API_KEY: 'fake-key-not-a-credential' },
  })
  try {
    const iterator = child.lines[Symbol.asyncIterator]()
    const step = await iterator.next()
    assert.equal(step.done, false, '子进程没有输出，env 透传无法验证')
    const seen = JSON.parse(step.value) as { plain?: string; keyed?: string }
    assert.equal(seen.plain, 'plain-value', '普通 env 必须透传')
    assert.equal(
      seen.keyed,
      'fake-key-not-a-credential',
      '显式传入的凭据形状 env 必须透传（seam 的 scrub 只挡隐式继承）——这是「只经环境注入」的通道',
    )
  } finally {
    await child.terminate()
  }
})
