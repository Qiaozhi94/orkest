/**
 * BUG-20261109002 —— 新建项目对话框的纯模型：文案、名称跟随目录、目录检查的说明、提交条件、目录选择形态、浏览列表。
 * 交互参考 Multica（名称必填在前、选中即校验、git 判断、选中卡片）与 Clowder（网页内嵌目录浏览、新建文件夹）。
 * BUG-20261201001：目录只经选择器得到（不再有粘贴框），并写明是哪台机器上的目录。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-new-model
 */
import type { ProjectDirInspection, RuntimeHost, WindowsDrive } from '@qiaozhi/orkest-core-service/types'

import { RemoteCallError } from '../../data/api.ts'
import type { DirectoryEntry } from '../../data/directory-picker-api.ts'
import { homeShortOf } from '../runtime/runtime-model.ts'

export const NEW_PROJECT_COPY = {
  dialogTitle: '新建项目',
  titleLabel: '项目名称',
  titlePlaceholder: '选好目录后默认取目录名',
  descriptionLabel: '描述',
  /** BUG-20261112004：描述改单行，「可选」写进占位文字（不再另起一行说明）。 */
  descriptionPlaceholder: '可选：这个项目是做什么的',
  dirLabel: '代码目录',
  pickNative: '选择目录…',
  pickNativeAgain: '更换目录…',
  pickNativeHint: '在 Orkest 所在机器上弹出的窗口里选择文件夹',
  /** BUG-20261201001：不再给粘贴框兜底。 */
  noPicker: 'Orkest 所在的机器没有提供目录选择，只能从最近用过的目录里选。',
  drives: 'Windows 盘',
  clear: '清除',
  clearLabel: '清除选中的目录',
  mkdir: '新建文件夹',
  mkdirPlaceholder: '文件夹名称',
  mkdirConfirm: '创建',
  showHidden: '显示隐藏文件夹',
  emptyDir: '没有子文件夹',
  truncated: '文件夹太多，只列出了前面一部分。',
  loading: '正在读取…',
  checking: '正在检查这个目录…',
  create: '创建项目',
  creating: '正在创建…',
  cancel: '取消',
  closeLabel: '关闭新建项目',
  recent: '最近目录',
  recentEmpty: '还没有用过的目录',
  /** BUG-20261112004：目录区「最近目录」与浏览器二选一，切换钮的文字是另一边的名字。 */
  browse: '浏览…',
  iconButton: '选择项目图标',
} as const

/** 名称输入框的状态：`edited` 为真后，选别的目录不再覆盖名称。 */
export interface TitleState { readonly title: string; readonly edited: boolean }

export function titleAfterInspect(state: TitleState, dirName: string): string {
  return state.edited ? state.title : dirName
}

export interface InspectionLine {
  readonly key: 'in_use' | 'git' | 'writable' | 'direct'
  /** ok：正常说明；warn：提示但不拦；block：不能创建。 */
  readonly tone: 'ok' | 'warn' | 'block'
  readonly text: string
}

/** 选中目录后的说明行（顺序即显示顺序）。F042：按入口——添加参考仓写「供参考、只读是约定」，不写「成员会直接修改」。 */
export function inspectionLinesOf(inspection: ProjectDirInspection, entry: 'create' | 'add_repo' | 'set_primary' = 'create'): readonly InspectionLine[] {
  const lines: InspectionLine[] = []
  if (entry === 'create' && inspection.in_use_by !== undefined) {
    lines.push({ key: 'in_use', tone: 'block', text: `这个目录已是项目「${inspection.in_use_by.title}」的代码目录，不能再建一个；要用它，先归档那个项目。` })
  }
  const git = inspection.git
  lines.push(git.kind === 'repo_root'
    ? { key: 'git', tone: 'ok', text: 'git 仓库' }
    : git.kind === 'inside_repo'
      ? { key: 'git', tone: 'ok', text: `在 git 仓库 ${homeShortOf(git.root)} 里面` }
      : { key: 'git', tone: 'warn', text: '不是 git 仓库：成员的改动没有版本记录，改错了不好回退。需要的话，先在终端里对这个目录执行 git init。' })
  if (entry === 'add_repo') {
    lines.push({ key: 'direct', tone: 'ok', text: '写进成员的上下文供参考；只读是约定，Orkest 不强制。' })
    return lines
  }
  if (!inspection.writable) lines.push({ key: 'writable', tone: 'warn', text: '这个目录当前不可写：成员改不了这里的文件。' })
  lines.push({ key: 'direct', tone: 'ok', text: '成员会直接修改这个目录里的文件；同一目录上的并行派工会互相影响。' })
  return lines
}

export function canCreateProject(input: { readonly title: string; readonly inspection: ProjectDirInspection | undefined; readonly busy: boolean }): boolean {
  return !input.busy && input.title.trim() !== '' && input.inspection !== undefined && input.inspection.in_use_by === undefined
}

/**
 * 目录浏览失败的去向：宿主是系统选择器形态（只有 pick）→ 改用「选择目录…」；宿主不能浏览（缺方法，或别的形态）→ 只能粘贴路径；
 * 其它失败照原因显示。F042 FR-003：native 必须同时看 code 与 `details.capability === 'native'`——`directory-picker-api.ts`
 * 在宿主缺方法时也合成同一个 code，只看 code 会把「不能浏览」误判为 native。
 */
export type ListFailure = { readonly kind: 'native' } | { readonly kind: 'none' } | { readonly kind: 'error'; readonly message: string }

export function listFailureOf(error: unknown): ListFailure {
  if (error instanceof RemoteCallError) {
    const detail = error.detail as { code?: unknown; message?: unknown; details?: { capability?: unknown } } | null
    if (detail?.code === 'directory-picker/unavailable') return detail.details?.capability === 'native' ? { kind: 'native' } : { kind: 'none' }
    if (typeof detail?.message === 'string' && detail.message !== '') return { kind: 'error', message: detail.message }
  }
  return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
}

/** 目录检查被拒的原因：`short` 给最近目录一行用，`text` 给目录选择下方的原因行（UX-001：不含内部码，写下一步怎么做）。 */
export interface DirReason { readonly short: string; readonly text: string }

/**
 * 拒绝码 → 原因（spec FR-002 码表 + 写入口的冲突码；四入口与新建对话框共用一张表）。`text` 缺省用服务端的说明——带路径、发行版名、
 * 换算建议、占用它的项目名等具体信息（`wsl_other_distro` 写出两个发行版名、`windows_drive_path` 附 `/mnt/<盘符>/…` 建议都在其中）。
 */
const DIR_REASONS: Readonly<Record<string, { readonly short: string; readonly text?: (message: string) => string }>> = {
  invalid_input: { short: '路径写法不对' },
  path_not_found: { short: '目录不存在', text: m => `${m}。检查路径有没有写错，或先建好这个目录。` },
  path_not_readable: { short: '读不到这个目录', text: () => '读不到这个目录：没有权限或无法访问。请换一个目录，或在终端里给当前用户读取权限。' },
  path_not_directory: { short: '不是目录', text: m => `${m}。请选它所在的目录。` },
  dangerous_root: { short: '范围太大', text: () => '这是系统目录或主目录本身，范围太大，不能当作项目目录。请选择具体的代码目录。' },
  unc_unsupported: { short: '不支持这种网络路径', text: () => '不支持这种网络路径：Orkest 只能读它所在机器上的目录。请粘贴 Linux 路径（以 / 开头）。' },
  wsl_other_distro: { short: '别的发行版里的目录' },
  wsl_distro_unknown: { short: '认不出所在的发行版', text: () => '认不出 Orkest 所在的 WSL 发行版名，没法换算这个路径。请粘贴 Linux 路径（以 / 开头）。' },
  windows_drive_path: { short: 'Windows 盘符路径' },
  primary_in_use: { short: '已是别的项目的主目录' },
  repo_duplicate: { short: '已是这个项目的参考仓' },
  repo_is_primary: { short: '已是这个项目的主目录' },
  repo_is_reference: { short: '已是这个项目的参考仓' },
  project_workspace_locked: { short: '主目录已锁定' },
}

/** 文案表登记的全部码（测试核对与 FR-002 一致）。 */
export const DIR_REASON_CODES: readonly string[] = Object.keys(DIR_REASONS)

export function dirReasonOf(code: string, message: string): DirReason {
  const row = DIR_REASONS[code]
  if (row === undefined) return { short: message, text: message }
  return { short: row.short, text: row.text?.(message) ?? message }
}

/** 浏览列表：隐藏目录默认不显示；按名称排序（不分大小写）。 */
export function visibleEntriesOf(entries: readonly DirectoryEntry[], showHidden: boolean): readonly DirectoryEntry[] {
  return entries.filter(e => showHidden || !e.hidden).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}

/**
 * BUG-20261201001：浏览器是不是和运行时在同一台机器上——只看网页是不是经回环地址打开的（`localhost` / `127.0.0.1` / `::1`，
 * WSL 的 localhost 转发也是这一类）。经 tailnet / 局域网地址打开的一律按别的电脑算（同机用机器名打开也按别的电脑提示，宁可多说一句）。
 */
export function sameMachineOf(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/gu, '')
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127(?:\.\d{1,3}){3}$/u.test(h)
}

/** 运行时机器的名字：主机名，WSL 再带发行版（「dev-wsl · WSL Ubuntu-26.04」；取不到发行版写「WSL」）。 */
export function hostLabelOf(host: RuntimeHost): string {
  if (host.wsl === undefined) return host.hostname
  return `${host.hostname} · WSL${host.wsl.distro === undefined ? '' : ` ${host.wsl.distro}`}`
}

/**
 * 目录选择顶部的机器说明（一行）：标题「<机器> 上的目录」；浏览器在别的电脑上时同一行接一句短提示（警示色），完整解释放悬停提示——
 * 不另起一行，矮窗口里把高度留给目录区。
 */
export interface HostNotice { readonly title: string; readonly remote?: string; readonly remoteHint?: string }

export function hostNoticeOf(host: RuntimeHost, sameMachine: boolean): HostNotice {
  const title = `${hostLabelOf(host)} 上的目录`
  if (sameMachine) return { title }
  return {
    title,
    remote: '不是你现在这台电脑的',
    remoteHint: `网页是在别的电脑上打开的：这里列的是 ${host.hostname} 上的目录，Orkest 和成员都在 ${host.hostname} 上干活。`,
  }
}

/** 「Windows 盘」快捷入口：只在运行时是 WSL、浏览器与它同机时给（别的电脑上打开时，那是运行时那台机器的盘，容易认错）。 */
export function drivesShownOf(host: RuntimeHost | undefined, sameMachine: boolean): readonly WindowsDrive[] {
  return host !== undefined && host.wsl !== undefined && sameMachine ? host.drives : []
}
