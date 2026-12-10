/**
 * F016 T031（`NFR-003`, `AC-018`；design §7）——结构断言：
 * - 插件不 value-import Core 或其它插件的实现（只认 contracts、库包 session-log-reader 与本包；`check:plugin-imports` 另守全仓）；
 * - 不导入 `child_process`、不用写文件的 API（数据只经自有 storage domain 写，进程一律不由插件起）；
 * - Finding 正文、命令原文与输出摘要按纯文本渲染：浏览器半边不出现 `dangerouslySetInnerHTML` / `innerHTML` / `insertAdjacentHTML`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = new URL('../src/', import.meta.url).pathname

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/u.test(name) ? [p] : []
  })
}

const sources = files(SRC).map(path => ({ path: path.slice(SRC.length), text: readFileSync(path, 'utf8') }))
const imports = (text: string): string[] => [...text.matchAll(/^\s*import\s+(?!type\b)[^'"]*from\s+['"]([^'"]+)['"]/gmu)].map(m => m[1] as string)

test('只 value-import contracts / session-log-reader / 本包 / 宿主与第三方运行时，不 import Core 与别的插件', () => {
  const allowed = /^(\.|@qiaozhi\/orkest-contracts|@qiaozhi\/orkest-session-log-reader|@qiaozhi\/orkest-evidence\/remote|@deepseek-ai\/|react$|zod$|node:crypto$|node:path$)/u
  const bad = sources.flatMap(s => imports(s.text).filter(i => !allowed.test(i)).map(i => `${s.path}: ${i}`))
  assert.deepEqual(bad, [])
})

test('不导入 child_process，不用写文件的 API', () => {
  const bad = sources.filter(s => /child_process|node:fs|writeFile|createWriteStream|appendFile/u.test(s.text)).map(s => s.path)
  assert.deepEqual(bad, [])
})

test('浏览器半边按纯文本渲染：不出现 innerHTML 类写法', () => {
  const bad = sources.filter(s => s.path.startsWith('client/') && /dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|outerHTML/u.test(s.text)).map(s => s.path)
  assert.deepEqual(bad, [])
  assert.ok(sources.some(s => s.path === 'client/findings-part.tsx'), '断言覆盖到 Finding 列表')
})
