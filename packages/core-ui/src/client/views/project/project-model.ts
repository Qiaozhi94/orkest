/**
 * F012 T017 / T018 —— 项目面的纯模型：文案、文件树的展开与过滤。文案不写内部术语（BUG-20261017008）。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-model
 */
import type { ProjectDirEntry, ProjectRepoView, ProjectView } from '@qiaozhi/orkest-core-service/types'

import { homeShortOf } from '../runtime/runtime-model.ts'

export const PROJECT_COPY = {
  title: '项目',
  loading: '正在读取项目…',
  unavailable: '项目服务不可用，读不到项目。Core 服务启动后刷新页面再试。',
  empty: '还没有项目',
  emptyHint: '新建一个项目，任务就能在它的代码目录里工作。',
  newProject: '新建项目',
  pathPlaceholder: '/home/you/code/my-repo',
  create: '创建项目',
  cancel: '取消',
  showArchived: '已归档',
  showActive: '返回',
  tabFiles: '文件',
  tabMemory: '记忆',
  tabSkills: '默认 Skills',
  tabSettings: '设置',
  later: '后续版本开放',
  repoNote: '每个项目恰好一个主目录，成员在这里工作。参考仓写进上下文供成员参考，只读是约定，Orkest 不强制。派过工后主目录不能修改；目录被移走时可以改到新路径，老成员续派会换新会话。',
  fileAccess: '成员在主目录里工作。参考仓只读是约定，Orkest 不强制；能否读到、会不会弹审批，取决于执行器与审批档。',
  fileAccessLater: '强制的读写限制将在后续版本提供。',
  roleWriter: '读写',
  roleReference: '只读（约定，不强制）',
  rolePrimary: '主目录',
  roleRef: '参考仓',
  statusOk: '可访问',
  statusMissing: '路径不存在',
  changePrimary: '改路径',
  changePrimaryConfirm: '老成员续派时会换新会话，丢失原会话的上下文。确定改到新路径？',
  changePrimaryFree: '还没有派工在这个目录里工作，可以直接改到新路径。',
  primaryLocked: '已有派工在这个目录里工作，不能修改；要换目录请新建项目。',
  relinkPrimary: '改用真实路径',
  addReference: '添加参考仓',
  remove: '移除',
  archive: '归档项目',
  archiveNote: '归档后不再接收新任务；已有任务照常派工，记录都保留。',
  restore: '恢复项目',
  save: '保存更改',
  /** 左栏头计数（基线 VS-26「项目 2 个」）。 */
  countOf: (n: number) => `${String(n)} 个`,
  showArchivedTitle: '看已归档的项目',
  showActiveTitle: '返回未归档的项目',
  noPrimary: '代码目录未绑定',
  addReferenceOpen: '＋ 添加参考仓库',
  collapseAll: '全部折叠',
  showHidden: '显示隐藏',
  copyPath: '复制路径',
  copied: '已复制',
  /** 预览头说明里认不出类型的文件。 */
  formatPlain: '文本',
  markdownFallback: '这个文件里有无法安全显示的图片或网页代码，已按源码显示。',
  colName: '名称',
  colPath: '路径',
  colRole: '用途',
  colAccess: '访问',
  colStatus: '状态',
  nameLabel: '项目名称',
  descriptionLabel: '项目说明',
  filesLoading: '正在读取目录…',
  filesEmpty: '这个目录是空的',
  filter: '过滤文件',
  truncated: '文件太多，只列出了前面一部分。',
  previewHint: '选一个文件查看',
  previewLoading: '正在读取文件…',
  linkOutside: '指向项目目录之外，不能打开',
  linkBroken: '链接已断开',
  linkDirectory: '指向目录的链接不展开',
} as const

export interface LoadedDir {
  readonly entries: readonly ProjectDirEntry[]
  readonly truncated: boolean
}

export type TreeRow =
  | { readonly type: 'entry'; readonly entry: ProjectDirEntry; readonly depth: number; readonly expanded: boolean; readonly openable: boolean; readonly hint?: string }
  | { readonly type: 'status'; readonly path: string; readonly depth: number; readonly text: string; readonly tone: 'muted' | 'error' }

/** 符号链接能不能打开、不能时为什么。 */
function linkFacts(entry: ProjectDirEntry): { readonly openable: boolean; readonly hint?: string } {
  if (entry.kind === 'directory' || entry.kind === 'file') return { openable: true }
  if (entry.kind === 'other') return { openable: false }
  if (entry.link === 'file') return { openable: true }
  const hint = entry.link === 'outside' ? PROJECT_COPY.linkOutside : entry.link === 'directory' ? PROJECT_COPY.linkDirectory : PROJECT_COPY.linkBroken
  return { openable: false, hint }
}

export interface TreeInput {
  readonly dirs: ReadonlyMap<string, LoadedDir | { readonly error: string } | 'loading'>
  readonly expanded: ReadonlySet<string>
  readonly filter: string
  /** F042 FR-008：「显示隐藏」开关（缺省关）。 */
  readonly showHidden?: boolean
}

/**
 * F042 FR-008：默认隐藏 `node_modules` 与 `.` 开头的目录（含指向目录的链接），`.env` 这类文件照常列出；`.git` 无论开关都不列（F012 FR-010）。
 * 只影响显示，不改变读取接口的边界。
 */
export function treeEntryVisible(entry: ProjectDirEntry, showHidden: boolean): boolean {
  if (entry.name === '.git') return false
  const isDir = entry.kind === 'directory' || (entry.kind === 'symlink' && entry.link === 'directory')
  return showHidden || !isDir || (entry.name !== 'node_modules' && !entry.name.startsWith('.'))
}

/**
 * 把已加载的目录摊平成行。过滤只看已加载的节点（`FR-010`：目录按需展开，不为过滤遍历整个仓库）；
 * 命中子节点时祖先目录也留着，否则看不出它在哪。
 */
export function treeRowsOf(input: TreeInput, path = '', depth = 0): readonly TreeRow[] {
  const dir = input.dirs.get(path)
  if (dir === undefined) return []
  if (dir === 'loading') return [{ type: 'status', path, depth, text: PROJECT_COPY.filesLoading, tone: 'muted' }]
  if ('error' in dir) return [{ type: 'status', path, depth, text: dir.error, tone: 'error' }]
  const needle = input.filter.trim().toLowerCase()
  const out: TreeRow[] = []
  const visible = dir.entries.filter(e => treeEntryVisible(e, input.showHidden === true))
  for (const entry of visible) {
    const expanded = entry.kind === 'directory' && input.expanded.has(entry.path)
    const children = expanded ? treeRowsOf(input, entry.path, depth + 1) : []
    const hit = needle === '' || entry.name.toLowerCase().includes(needle) || children.some(c => c.type === 'entry')
    if (!hit) continue
    out.push({ type: 'entry', entry, depth, expanded, ...linkFacts(entry) })
    out.push(...children)
  }
  if (dir.truncated && needle === '') out.push({ type: 'status', path, depth, text: PROJECT_COPY.truncated, tone: 'muted' })
  if (visible.length === 0 && depth === 0) out.push({ type: 'status', path, depth, text: PROJECT_COPY.filesEmpty, tone: 'muted' })
  return out
}

/**
 * F012-CODE-005：只认最新一次请求的结果。`next()` 开新一轮并返回它的判定器；旧轮的判定器从此返回 false，结果丢弃。
 * 文件 tab 切根目录时开新一轮（同一根下并发展开的各目录同属一轮），每次打开预览也开新一轮。
 */
export function createLatest(): { next(): () => boolean; current(): () => boolean } {
  let round = 0
  const checker = (mine: number) => (): boolean => mine === round
  return { next: () => checker(++round), current: () => checker(round) }
}

/** F012-CODE-007：Markdown 预览复用回答的渲染（design §0）；其它文本按等宽块。 */
export function previewFormatOf(path: string): 'markdown' | 'text' {
  return /\.(md|markdown|mdx)$/iu.test(path) ? 'markdown' : 'text'
}

const FILE_TYPES: Readonly<Record<string, string>> = {
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript',
  js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  md: 'Markdown', markdown: 'Markdown', mdx: 'Markdown',
  json: 'JSON', jsonc: 'JSON', yml: 'YAML', yaml: 'YAML', toml: 'TOML', xml: 'XML',
  html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'SCSS', less: 'Less', svg: 'SVG',
  py: 'Python', go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin', swift: 'Swift', rb: 'Ruby', php: 'PHP',
  c: 'C', h: 'C', cc: 'C++', cpp: 'C++', cxx: 'C++', hpp: 'C++', cs: 'C#', lua: 'Lua', sql: 'SQL',
  sh: 'Shell', bash: 'Shell', zsh: 'Shell', ps1: 'PowerShell', txt: '纯文本', csv: 'CSV',
}

/**
 * F042 FR-010 返修 6a：预览头说明的「语言或类型」（基线 VS-26「TypeScript · 未提交：…」）。按扩展名取，大小写不敏感；
 * `Dockerfile` / `Makefile` 按文件名；认不出写「文本」。
 */
export function fileTypeOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (/^dockerfile$/iu.test(name)) return 'Dockerfile'
  if (/^makefile$/iu.test(name)) return 'Makefile'
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return PROJECT_COPY.formatPlain
  return FILE_TYPES[name.slice(dot + 1).toLowerCase()] ?? PROJECT_COPY.formatPlain
}

/** 预览头说明：「<语言或类型> · <git 状态>」，没有改动只写类型（基线 VS-26 `[data-file-preview-format]`）。 */
export function previewCaptionOf(path: string, gitSummary: string | undefined): string {
  const type = fileTypeOf(path)
  return gitSummary === undefined ? type : `${type} · ${gitSummary}`
}

/**
 * F012-CODE-001：主目录行的「改路径」三态（FR-003、US-002 场景 5）。锁定由服务端同一谓词算出（`primary_locked`），这里只分支呈现：
 * - `free`：项目下没有锁定的任务，可直接改；
 * - `after_missing`：已锁定但原目录不存在（用户 2026-11-05），可改，先提示老成员会换新会话；
 * - `locked`：已锁定且目录还在，不给入口，写明原因；
 * - `relinked`（BUG-20261202002）：已锁定、记录的路径还在但经链接指到别的真实路径（profile 换机后），只给「改用真实路径」。
 * 参考仓行返回 `undefined`。
 */
export type PrimaryChange = 'free' | 'after_missing' | 'locked' | 'relinked'
export function primaryChangeOf(repo: Pick<ProjectRepoView, 'role' | 'status' | 'primary_locked' | 'relinked_to'>): PrimaryChange | undefined {
  if (repo.role !== 'primary') return undefined
  if (repo.primary_locked !== true) return 'free'
  if (repo.status === 'missing') return 'after_missing'
  return repo.relinked_to === undefined ? 'locked' : 'relinked'
}

/** BUG-20261202002：代码仓经链接指到别的真实路径时的说明；没换过返回 undefined。锁定的主目录写明会换一次会话（用户 2026-12-02 接受）。 */
export function relinkedHintOf(repo: Pick<ProjectRepoView, 'role' | 'display_name' | 'primary_locked' | 'relinked_to'>): string | undefined {
  if (repo.relinked_to === undefined) return undefined
  const head = `「${repo.display_name}」记录的路径现在经符号链接指向 ${repo.relinked_to}。`
  if (repo.role === 'reference') return `${head}确认是同一个目录后，移除它再按真实路径加回来。`
  return repo.primary_locked === true
    ? `${head}确认是同一个目录后点「${PROJECT_COPY.relinkPrimary}」；已有成员续派时会换一次新会话。`
    : `${head}确认是同一个目录后点「${PROJECT_COPY.relinkPrimary}」。`
}

/**
 * BUG-20261110003：左栏与 pane-bar 的项目符号（基线 `.scope-symbol`「AT」「MG」）：多词取前两个词的首字母，单词取前两个字母，
 * 中文取第一个字；都大写。空标题写「?」。
 */
export function scopeSymbolOf(title: string): string {
  const words = title.trim().split(/[\s\-_./]+/u).filter(w => w.length > 0)
  if (words.length === 0) return '?'
  const first = [...words[0]!]
  if (/\p{Script=Han}/u.test(first[0]!)) return first[0]!
  const letters = words.length >= 2 ? [first[0]!, [...words[1]!][0]!] : first.slice(0, 2)
  return letters.join('').toUpperCase()
}

/** 左栏副标题（基线「~/projects/orkest · main · 3 个改动」：v0.1 只有主目录，家目录写成 ~；没有主目录写明）。 */
export function projectSubtitleOf(project: ProjectView): string {
  const path = project.primary?.resolved_path
  return path === undefined || path === '' ? PROJECT_COPY.noPrimary : homeShortOf(path)
}

/** 代码预览按行编号（基线 `.cl` / `.ln` / `.ct`）：末尾换行不多出一行空行。 */
export function codeLinesOf(content: string): readonly { readonly n: number; readonly text: string }[] {
  const lines = content.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((text, i) => ({ n: i + 1, text }))
}
