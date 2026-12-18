/**
 * F042 [TEST] T902（`US-002`，`AC-006`）—— 项目面只读 git 信息（验收轨，先于 T009 / T013 立红灯）。
 *
 * 只依据 spec FR-006 / NFR-004、design §4 / §5 / §6 与公开 Remote `orkestProjects/*`，不读产品实现。
 * 真机 e2e，`ORKEST_E2E=1` 才跑；起 dsh 一律隔离（`DSH_HOME=$(mktemp -d)`、独立 `ORKEST_E2E_PROFILE`，见 e2e/README.md）。
 *
 * 夹具：仓库 A（项目根 = 仓库根，分支 `f042-branch`）含已跟踪修改、已暂存新增、删除、未跟踪，另有 split index、fsmonitor 脚本、
 * 四个 hook 与假 clean 过滤器（同字节数改写的已跟踪文件，git 不清空过滤器就会调用它）；仓库 B 的项目根是仓库里的子目录 `sub/`，
 * 上级目录 `other/` 也有改动；目录 C 不是仓库。脚本被调用即在 `markers/` 下写标记文件——断言读取后一个标记都没有，
 * 且两个仓库 `.git` 的文件集合与内容 sha256 前后一致（spec FR-006「不写用户仓库」、SC-002）。
 *
 * ## 锚点契约（给实现轨；本文件用到的全部 `data-*`）
 *
 * 沿用：`[data-project-pick="<projectId>"]` 左栏项目行；`[data-project-name]` 页头项目名；`[data-tree]` / `[data-tree-path="<相对路径>"]`
 * 文件树与树行；`[data-file-preview]` 预览；`[data-project-error]` 项目面错误。
 *
 * F042 新增：
 * - `[data-project-git-line]`：左栏项目行（`[data-project-pick]` 元素内部）的 git 副行，文本「<分支> · <N> 个改动」；仓库根在项目根之上时
 *   追加「（仓库在上级目录）」；不是仓库 / 没有 git 时**不渲染**此元素（不渲染空元素）。
 * - `[data-tree-change="<A|M|D|U|dot>"]`：树行的改动标记，放在 `[data-tree-path]` 元素自身或其后代上；文件为 `A`（新增）/ `M`（修改）/
 *   `D`（删除）/ `U`（未跟踪），有改动后代的目录为 `dot`；没有改动的行没有此属性。
 * - `[data-diff-add="<行号>"]` / `[data-diff-mod="<行号>"]`：预览源码视图里相对 `HEAD` 新增 / 修改的行（行号是当前文件的 1 起行号）。
 * - `[data-diff-del="<afterLine>"]`：删除标记，打在当前文件第 afterLine 行之后（0 = 文件开头）；`title` 属性（悬停）含被删的原文。
 * - `[data-project-refresh]`：页头刷新按钮（点击即重读 git 信息，FR-006「刷新」）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import { createProjectDirect, manifestDiff, openProjects, pickProject, treeManifest } from './support/project-f042.ts'

const env = useEnv()
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orkest-f042-git-')))
after(() => { rmSync(root, { recursive: true, force: true }) })

const markers = path.join(root, 'markers')
const repoA = path.join(root, 'repoA')
const outer = path.join(root, 'outer')
const plain = path.join(root, 'plain')

/** 夹具用的 git（测试代码自己调用；产品读取前全部跑完，之后不再碰仓库）。 */
function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'f042', GIT_AUTHOR_EMAIL: 'f042@example.invalid', GIT_COMMITTER_NAME: 'f042', GIT_COMMITTER_EMAIL: 'f042@example.invalid' } })
}

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/** 被调用即写 `markers/<name>` 的脚本；`body` 是写完标记之后的动作。 */
function markerScript(name: string, body = 'exit 0'): string {
  const file = path.join(root, 'scripts', name)
  write(file, `#!/bin/sh\ntouch '${path.join(markers, name)}'\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${String(i + 1)}`).join('\n') + '\n'

function setupRepoA(): void {
  mkdirSync(repoA, { recursive: true })
  git(repoA, 'init', '-q', '-b', 'f042-branch')
  git(repoA, 'config', 'commit.gpgsign', 'false')
  write(path.join(repoA, 'README.md'), '# repoA\n')
  write(path.join(repoA, 'src', 'keep.ts'), 'export const keep = 1\n')
  write(path.join(repoA, 'src', 'mod.ts'), lines(10))
  write(path.join(repoA, 'src', 'gone.ts'), 'export const gone = 1\n')
  write(path.join(repoA, 'data', 'filtered.dat'), 'AAAA\n')
  write(path.join(repoA, '.gitattributes'), 'data/*.dat filter=fake\n')
  git(repoA, 'add', '-A')
  git(repoA, 'commit', '-q', '-m', 'init')
  // 改动：修改第 3 行、第 5 行后插入一行、删第 8–9 行 → 新文件第 3 行修改、第 6 行新增、第 8 行之后有删除块。
  write(path.join(repoA, 'src', 'mod.ts'), ['line 1', 'line 2', 'line 3 changed', 'line 4', 'line 5', 'inserted', 'line 6', 'line 7', 'line 10'].join('\n') + '\n')
  write(path.join(repoA, 'src', 'added.ts'), 'export const added = 1\n')
  git(repoA, 'add', 'src/added.ts')
  rmSync(path.join(repoA, 'src', 'gone.ts'))
  write(path.join(repoA, 'notes', 'todo.txt'), 'todo one\ntodo two\n')
  git(repoA, 'update-index', '--split-index')
  // 以下配置之后测试自己不再跑 git：hook / fsmonitor / 过滤器只可能被产品的读取触发。
  git(repoA, 'config', 'core.fsmonitor', markerScript('fsmonitor', 'exit 1'))
  git(repoA, 'config', 'filter.fake.clean', markerScript('clean-filter', 'cat'))
  git(repoA, 'config', 'filter.fake.smudge', 'cat')
  for (const hook of ['post-index-change', 'reference-transaction', 'pre-commit', 'post-checkout']) {
    const file = path.join(repoA, '.git', 'hooks', hook)
    write(file, `#!/bin/sh\ntouch '${path.join(markers, `hook-${hook}`)}'\n`)
    chmodSync(file, 0o755)
  }
  // 同字节数改写已跟踪的过滤文件，并把 mtime 推到未来：stat 变了、大小没变，git 要跑 clean 过滤器才知道内容（design §5 第 2 步）。
  write(path.join(repoA, 'data', 'filtered.dat'), 'BBBB\n')
  const future = new Date(Date.now() + 120_000)
  utimesSync(path.join(repoA, 'data', 'filtered.dat'), future, future)
}

function setupOuter(): void {
  mkdirSync(outer, { recursive: true })
  git(outer, 'init', '-q', '-b', 'main')
  git(outer, 'config', 'commit.gpgsign', 'false')
  write(path.join(outer, 'other', 'x.txt'), 'x\n')
  write(path.join(outer, 'sub', 'y.txt'), 'y\n')
  write(path.join(outer, 'sub', 'z.txt'), 'z\n')
  git(outer, 'add', '-A')
  git(outer, 'commit', '-q', '-m', 'init')
  write(path.join(outer, 'other', 'x.txt'), 'x changed\n')
  write(path.join(outer, 'sub', 'y.txt'), 'y changed\n')
}

/** 读取之前的 `.git` 清单（夹具建完、任何产品代码碰仓库之前）。 */
let beforeA = new Map<string, string>()
let beforeOuter = new Map<string, string>()
/** 项目面确实显示过 git 副行（= 产品读过 git）；不变性断言以它为前提，避免没读就「不变」的空转。 */
let gitSeen = false
before(() => {
  if (SKIP !== undefined) return
  mkdirSync(markers, { recursive: true })
  setupRepoA()
  setupOuter()
  mkdirSync(path.join(plain, 'docs'), { recursive: true })
  writeFileSync(path.join(plain, 'docs', 'a.md'), '# a\n')
  beforeA = treeManifest(path.join(repoA, '.git'))
  beforeOuter = treeManifest(path.join(outer, '.git'))
})

/** 等某个树行带上期望的改动标记（git 信息异步到达），再返回它的标记。 */
async function waitChange(page: Page, rel: string, want: string): Promise<void> {
  await page.waitForFunction(([p, w]) => {
    const el = document.querySelector(`[data-tree] [data-tree-path="${p}"]`)
    if (el === null) return false
    return (el.getAttribute('data-tree-change') ?? el.querySelector('[data-tree-change]')?.getAttribute('data-tree-change')) === w
  }, [rel, want] as const, { timeout: 15_000 }).catch(async () => {
    assert.fail(`树行 ${rel} 应有改动标记 ${want}，实际：${await changeOf(page, rel) ?? '无'}`)
  })
}

async function changeOf(page: Page, rel: string): Promise<string | null> {
  const row = page.locator(`[data-tree] [data-tree-path="${rel}"]`)
  if (await row.count() === 0) return '（树行不存在）'
  return row.first().evaluate(el => el.getAttribute('data-tree-change') ?? el.querySelector('[data-tree-change]')?.getAttribute('data-tree-change') ?? null)
}

/** 预览里某类 diff 锚点的全部取值（按出现顺序）。 */
async function diffValues(page: Page, attr: 'data-diff-add' | 'data-diff-mod' | 'data-diff-del'): Promise<string[]> {
  return page.locator(`[data-file-preview] [${attr}]`).evaluateAll((els, a) => els.map(e => e.getAttribute(a) ?? ''), attr)
}

async function gitLineOf(page: Page, projectId: string): Promise<string> {
  const line = page.locator(`[data-project-pick="${projectId}"] [data-project-git-line]`)
  try {
    await line.waitFor({ timeout: 15_000 })
  } catch {
    assert.fail(`左栏项目行 ${projectId} 没有 git 副行 [data-project-git-line]（FR-006）`)
  }
  gitSeen = true
  return (await line.innerText()).trim()
}

async function openFile(page: Page, rel: string): Promise<void> {
  await page.locator(`[data-tree] [data-tree-path="${rel}"]`).click()
}

async function expandDir(page: Page, rel: string): Promise<void> {
  const child = page.locator(`[data-tree] [data-tree-path^="${rel}/"]`)
  if (await child.count() === 0) await page.locator(`[data-tree] [data-tree-path="${rel}"]`).click()
  await child.first().waitFor({ timeout: 10_000 })
}

let ids: { a: string; b: string; c: string } | undefined

test('左栏副行「分支 · N 个改动」：仓库根 = 项目根计 5 个；仓库在上级只计项目根内 1 个并写明；非仓库不显示（US-002 场景 1–3）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const a = await createProjectDirect(page, 'f042-git-a', repoA)
  const b = await createProjectDirect(page, 'f042-git-b', path.join(outer, 'sub'))
  const c = await createProjectDirect(page, 'f042-git-c', plain)
  ids = { a: a.project_id, b: b.project_id, c: c.project_id }
  await openProjects(page)

  const lineA = await gitLineOf(page, ids.a)
  assert.match(lineA, /f042-branch · 5 个改动/u, '修改 src/mod.ts、data/filtered.dat，新增 src/added.ts，删除 src/gone.ts，未跟踪 notes/todo.txt')
  assert.doesNotMatch(lineA, /上级目录/u)

  const lineB = await gitLineOf(page, ids.b)
  assert.match(lineB, /main · 1 个改动/u, '只计项目根 sub/ 以内的改动（other/x.txt 不算）')
  assert.match(lineB, /仓库在上级目录/u)

  await page.locator(`[data-project-pick="${ids.c}"]`).waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1_000)
  assert.equal(await page.locator(`[data-project-pick="${ids.c}"] [data-project-git-line]`).count(), 0, '非仓库不显示 git 副行')
  await pickProject(page, ids.c, 'f042-git-c')
  await page.click('[data-project-tab="files"]')
  await page.locator('[data-tree] [data-tree-path="docs"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-project-error]').count(), 0, '非仓库不报错')
  await page.close()
})

test('文件树改动标记：文件 A / M / U，祖先目录点标，未改动的行无标记；仓库在上级时只标项目根内（US-002 场景 1–2）', { skip: SKIP }, async () => {
  assert.ok(ids !== undefined, '依赖上一条用例建好的项目')
  const page = await env.current.open()
  await openProjects(page)
  await pickProject(page, ids.a, 'f042-git-a')
  await page.click('[data-project-tab="files"]')
  await page.locator('[data-tree] [data-tree-path="README.md"]').waitFor({ timeout: 10_000 })
  await waitChange(page, 'src', 'dot')
  await waitChange(page, 'notes', 'dot')
  await waitChange(page, 'data', 'dot')
  assert.equal(await changeOf(page, 'README.md'), null, '未改动的文件没有标记')
  await expandDir(page, 'src')
  await waitChange(page, 'src/mod.ts', 'M')
  await waitChange(page, 'src/added.ts', 'A')
  assert.equal(await changeOf(page, 'src/keep.ts'), null)
  await expandDir(page, 'notes')
  await waitChange(page, 'notes/todo.txt', 'U')
  await expandDir(page, 'data')
  await waitChange(page, 'data/filtered.dat', 'M')

  await pickProject(page, ids.b, 'f042-git-b')
  await page.click('[data-project-tab="files"]')
  await page.locator('[data-tree] [data-tree-path="z.txt"]').waitFor({ timeout: 10_000 })
  await waitChange(page, 'y.txt', 'M')
  assert.equal(await changeOf(page, 'z.txt'), null)
  await page.close()
})

test('预览 diff 着色：修改行、新增行、删除标记（悬停看被删内容）；未跟踪文件整文件新增（US-002 场景 1、AC-006）', { skip: SKIP }, async () => {
  assert.ok(ids !== undefined, '依赖上一条用例建好的项目')
  const page = await env.current.open()
  await openProjects(page)
  await pickProject(page, ids.a, 'f042-git-a')
  await page.click('[data-project-tab="files"]')
  await expandDir(page, 'src')
  await openFile(page, 'src/mod.ts')
  await page.locator('[data-file-preview]:has-text("line 3 changed")').waitFor({ timeout: 10_000 })
  try {
    await page.locator('[data-file-preview] [data-diff-mod="3"]').waitFor({ timeout: 15_000 })
  } catch {
    assert.fail('预览没有改动着色：缺 [data-diff-mod="3"]（FR-006 预览行级着色）')
  }
  assert.deepEqual(await diffValues(page, 'data-diff-mod'), ['3'])
  assert.deepEqual(await diffValues(page, 'data-diff-add'), ['6'])
  assert.deepEqual(await diffValues(page, 'data-diff-del'), ['8'], '第 8–9 行被删，标记打在新文件第 8 行之后')
  const deleted = await page.locator('[data-file-preview] [data-diff-del="8"]').getAttribute('title') ?? ''
  assert.match(deleted, /line 8/u)
  assert.match(deleted, /line 9/u)

  await expandDir(page, 'notes')
  await openFile(page, 'notes/todo.txt')
  await page.locator('[data-file-preview]:has-text("todo two")').waitFor({ timeout: 10_000 })
  await page.locator('[data-file-preview] [data-diff-add="2"]').waitFor({ timeout: 15_000 })
  assert.deepEqual(await diffValues(page, 'data-diff-add'), ['1', '2'], '未跟踪文件整文件按新增')
  assert.deepEqual(await diffValues(page, 'data-diff-del'), [])

  // 已跟踪、有改动、配了 clean 过滤器的文件：读 diff 也不得调用过滤器（design §5 第 4 步）。
  await expandDir(page, 'data')
  await openFile(page, 'data/filtered.dat')
  await page.locator('[data-file-preview]:has-text("BBBB")').waitFor({ timeout: 10_000 })
  await page.locator('[data-file-preview] [data-diff-mod="1"]').waitFor({ timeout: 15_000 })

  // 页头刷新：重读一次 git 信息，副行照旧。
  await page.locator('[data-project-refresh]').click()
  assert.match(await gitLineOf(page, ids.a), /f042-branch · 5 个改动/u)
  await page.close()
})

test('F042-CODE-002：预览打开后文件被改、点页头刷新，正文与着色都换成新内容（diff 不画在旧正文上）', { skip: SKIP }, async () => {
  assert.ok(ids !== undefined, '依赖第一条用例建好的项目')
  const page = await env.current.open()
  await openProjects(page)
  await pickProject(page, ids.b, 'f042-git-b')
  await page.click('[data-project-tab="files"]')
  await openFile(page, 'y.txt')
  await page.locator('[data-file-preview]:has-text("y changed")').waitFor({ timeout: 10_000 })
  await page.locator('[data-file-preview] [data-diff-mod="1"]').waitFor({ timeout: 15_000 })
  assert.deepEqual(await diffValues(page, 'data-diff-add'), [])

  // 只改工作树（不碰 .git）：第 1 行仍是修改，追加第 2 行（新增）。
  writeFileSync(path.join(outer, 'sub', 'y.txt'), 'y changed\nrefreshed line\n')
  await page.locator('[data-project-refresh]').click()
  try {
    await page.locator('[data-file-preview]:has-text("refreshed line")').waitFor({ timeout: 15_000 })
  } catch {
    assert.fail(`刷新后预览正文没有重读：仍是旧内容，新增标记 ${JSON.stringify(await diffValues(page, 'data-diff-add'))}（diff 画在旧正文上）`)
  }
  await page.locator('[data-file-preview] [data-diff-add="2"]').waitFor({ timeout: 15_000 })
  assert.deepEqual(await diffValues(page, 'data-diff-mod'), ['1'])
  assert.deepEqual(await diffValues(page, 'data-diff-add'), ['2'])
  await page.close()
})

test('读取前后仓库 .git 文件集合与内容不变，hook / fsmonitor / 过滤器一次都没被调用（FR-006、SC-002）', { skip: SKIP }, async () => {
  assert.ok(gitSeen, '项目面还没显示过 git 副行（没读过 git）：「不变」断言不成立，先让前面的用例转绿')
  const touchedA = manifestDiff(beforeA, treeManifest(path.join(repoA, '.git')))
  const touchedOuter = manifestDiff(beforeOuter, treeManifest(path.join(outer, '.git')))
  assert.deepEqual(touchedA, [], `仓库 A 的 .git 被改写：${touchedA.join('，')}`)
  assert.deepEqual(touchedOuter, [], `仓库 B 的 .git 被改写：${touchedOuter.join('，')}`)
  assert.deepEqual(readdirSync(markers), [], '仓库脚本被执行（标记文件出现）')
})
