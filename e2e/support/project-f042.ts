/**
 * F042 验收轨（T901–T904）共用的页面与夹具助手。只依赖规格（spec / design）、公开 Remote（`orkestProjects/*`）
 * 与各旅程文件顶部列出的 `data-*` 锚点契约，不依赖产品实现。
 */
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import path from 'node:path'

import type { Page } from 'playwright'

import { callRemote } from './remote.ts'

/** `orkestProjects/listProjects` 里旅程要用的字段（`icon` 是 F042 DR-002 新增的 optional 字段）。 */
export interface ProjectRow {
  readonly project_id: string
  readonly title: string
  readonly icon?: string
  readonly primary?: { readonly repo_id: string; readonly resolved_path: string }
  readonly references: readonly { readonly repo_id: string; readonly resolved_path: string }[]
}

interface Rejected { readonly ok: false; readonly code: string; readonly message?: string }
const isRejected = (v: unknown): v is Rejected => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false

/** F056：项目设置按原稿展示。编辑和仓库管理在当前项目的操作菜单内。 */
export async function openProjectManagement(page: Page): Promise<void> {
  const row = page.locator('[data-project-pick][aria-current="true"]')
  await row.hover()
  const id = await row.getAttribute('data-project-pick')
  await page.locator(`[data-project-row-menu="${String(id)}"]`).click()
  await page.locator('[data-project-quick-manage]').click()
  await page.locator('[data-project-management]').waitFor()
}

export async function listProjects(page: Page): Promise<readonly ProjectRow[]> {
  return callRemote<readonly ProjectRow[]>(page, 'orkestProjects/listProjects', { input: {} })
}

/** 经 Remote 直接建项目（旅程的前置数据，不经界面）；被拒即抛错并带拒绝码。 */
export async function createProjectDirect(page: Page, title: string, dir: string): Promise<ProjectRow> {
  const out = await callRemote<ProjectRow | Rejected>(page, 'orkestProjects/createProject', { input: { title, path: dir, idempotencyKey: randomUUID() } })
  if (isRejected(out)) throw new Error(`createProject(${dir})：${out.code} ${out.message ?? ''}`)
  return out
}

/** 打开竖栏「项目」面。 */
export async function openProjects(page: Page): Promise<void> {
  await page.click('[data-rail-item="project"]')
  await page.locator('[data-project-surface]').waitFor({ timeout: 10_000 })
}

/** 在左栏选中一个项目，等页头出现它的名字。 */
export async function pickProject(page: Page, projectId: string, title: string): Promise<void> {
  await page.locator(`[data-project-pick="${projectId}"]`).click()
  await page.locator(`[data-project-name]:has-text("${title}")`).waitFor({ timeout: 10_000 })
}

/**
 * 一棵目录的文件清单：相对路径 → 内容 sha256（目录记 `dir`，符号链接记 `link:<目标>`）。
 * 用来断言 git 读取前后仓库 `.git` 不变（spec FR-006「不写用户仓库」、SC-002）。
 */
export function treeManifest(root: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = path.join(dir, name)
      const rel = path.relative(root, abs)
      const st = lstatSync(abs)
      if (st.isSymbolicLink()) out.set(rel, `link:${readlinkSync(abs)}`)
      else if (st.isDirectory()) { out.set(rel, 'dir'); walk(abs) } else out.set(rel, createHash('sha256').update(readFileSync(abs)).digest('hex'))
    }
  }
  walk(root)
  return out
}

/** 两份清单的差异（新增 / 删除 / 内容变化），用于失败信息。 */
export function manifestDiff(before: Map<string, string>, after: Map<string, string>): string[] {
  const diff: string[] = []
  for (const [k, v] of after) {
    if (!before.has(k)) diff.push(`+ ${k}`)
    else if (before.get(k) !== v) diff.push(`~ ${k}`)
  }
  for (const k of before.keys()) if (!after.has(k)) diff.push(`- ${k}`)
  return diff
}

/** 元素（或其后代）上的某个属性值；都没有返回 null。 */
export async function attrOnSelfOrDescendant(page: Page, selector: string, attr: string): Promise<string | null> {
  return page.locator(selector).first().evaluate((el, a) => el.getAttribute(a) ?? el.querySelector(`[${a}]`)?.getAttribute(a) ?? null, attr)
}
