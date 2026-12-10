/**
 * F041 T014 [TEST] / FR-006 / AC-006 / #50 —— 结构断言（源码层面锁住的隔离约束，design §7 FR-006 表 (f)、#43）。
 *
 * - 拉起入口唯一：进程只经 runner（底层 `ctx.subprocess`，#1）——`src` 里 `.spawn(` 只在适配器装配（`index.ts`，argv 来自档案的
 *   拉起计划）与只读探测（`profile.ts`）各一处；`--profile` 只在 `member-profile.ts` 拼，成员 argv 只由 `memberArgvOf` 给出
 *   （私有 profile、数据根补丁在最后）；
 * - 档案缺省用真实的拉起前核验（`createIsolationGate`），不是放行；
 * - 不复制凭据、不读写 `.credentials.yaml`：源码里没有这个文件名的路径、没有复制 / 链接文件的调用（#9）；
 * - dump 输出不落日志：`src` 不调 `console.*`，核验模块不写文件；
 * - 宿主工具通道恒为 MCP（#43）：源码从不给拉起计划写 `hostToolChannel`，`text_block` 只出现在拒绝分支。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const SRC = new URL('../src/', import.meta.url)
const files = readdirSync(SRC).filter(f => f.endsWith('.ts'))
const source = (file: string): string => readFileSync(new URL(file, SRC), 'utf8')
/** 去掉注释（行注释与块注释），只看代码。 */
const code = (file: string): string => source(file).replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`])\/\/.*$/gmu, '$1')
const hits = (pattern: RegExp): string[] => files.flatMap(f => [...code(f).matchAll(pattern)].map(() => f))

test('拉起入口唯一：.spawn( 只在 index.ts（适配器装配）与 profile.ts（只读探测）各一处；不 import child_process', () => {
  assert.deepEqual(hits(/\.spawn\(/gu).sort(), ['index.ts', 'profile.ts'])
  assert.deepEqual(hits(/child_process/gu), [])
  assert.match(code('profile.ts'), /const argv = memberArgvOf\(entry, paths, await writeLaunchFiles\(paths, 'standard'\)\)[\s\S]*?this\.#o\.runner\.spawn\(\{ argv,/u, '只读探测的 argv 来自 memberArgvOf')
})

test('argv 带私有 profile：--profile 只在 member-profile.ts 拼；成员拉起计划的 argv 只由 memberArgvOf 给出，数据根补丁恒在最后', () => {
  assert.deepEqual([...new Set(hits(/'--profile'/gu))], ['member-profile.ts'])
  assert.match(code('member-profile.ts'), /return \[entry\.node, entry\.bin, '--profile', paths\.name, \.\.\.extraPatches\.flatMap\(p => \['--patch', p\]\), '--patch', paths\.rootsPatch\]/u)
  assert.match(code('profile.ts'), /const argv = memberArgvOf\(entry, paths, patches\)[\s\S]*?return \{\s*argv,/u)
})

test('档案缺省用真实的拉起前核验（createIsolationGate），不是放行', () => {
  assert.match(code('profile.ts'), /this\.#o\.gate \?\? createIsolationGate\(/u)
  assert.doesNotMatch(code('profile.ts'), /UNVERIFIED_GATE/u)
})

test('不复制凭据、不读写 .credentials.yaml；不复制 / 链接任何文件（#9）', () => {
  assert.deepEqual(hits(/['"`]\.credentials\.ya?ml['"`]/gu), [], '源码里没有凭据文件名的路径')
  assert.deepEqual(hits(/\b(?:copyFile|cp|symlink|link)(?:Sync)?\(/gu), [])
  assert.deepEqual(hits(/process\.env\[?['".]?\w*(?:KEY|TOKEN|SECRET)/gu), [], '不从环境里取密钥注入')
  // T015 开发中补充（2026-11-10）：判 key 的生效层只用凭据服务不带值的 describe，从不取值（resolve / readRecord 一类）。
  assert.deepEqual(hits(/\.(?:resolve|readRecord|describeRecord|listRecords|modifyRecord|unset)\(/gu), [], '没有任何 .resolve( / 读记录调用（node:path 的 resolve 以裸函数导入）')
  assert.deepEqual(hits(/credentials\??\.(?!describe\()\w+\(/gu), [], '凭据服务上只调 describe')
  assert.match(code('provider-sync.ts'), /export interface CredentialDescriber \{\s*describe\(ref: string\): Promise<\{ readonly configured: boolean; readonly source\?: string \}>\s*\}/u, '描述面结构上没有值的位置')
})

test('dump 输出不落日志：src 不调 console.*；核验模块与 dump 解析不写文件', () => {
  assert.deepEqual(hits(/\bconsole\./gu), [])
  for (const file of ['isolation-gate.ts', 'dump-config.ts', 'provider-sync.ts']) assert.doesNotMatch(code(file), /writeFile|appendFile|createWriteStream/u, file)
})

test('宿主工具通道恒为 MCP（#43）：源码不给拉起计划写 hostToolChannel；text_block 只出现在拒绝分支', () => {
  assert.deepEqual(hits(/hostToolChannel\s*:/gu), [])
  const textBlock = files.flatMap(f => code(f).split('\n').filter(l => l.includes("'text_block'")).map(l => `${f}: ${l.trim()}`))
  assert.equal(textBlock.length, 1)
  assert.match(textBlock[0] ?? '', /^profile\.ts: if \(input\.expectedHostToolChannel === 'text_block'\) throw new ExecutorServiceError\(\{ code: 'incompatible_version'/u)
})
