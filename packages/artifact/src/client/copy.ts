/**
 * F015 T024 —— 资源视图文案。逐字取自 Core 基线稿共享组件的 `COPY`（`ui-reference/orkest-baseline/assets/components.js`，
 * VS-39–VS-43）：快照状态、标注、回执标签都是组件的一部分，插件不另写一份措辞（ADR-0010 修订记录第 4 条）。
 * 按钮主文案只有「预览恢复 / 导出补丁 / 导出反向补丁 / 登记为产出 / 下载」，不出现「恢复」「回滚」（UX-002）。
 * @module @qiaozhi/orkest-artifact/client/copy
 */

const FAILURE: Readonly<Record<string, { readonly before: string; readonly after: string }>> = {
  timeout: { before: '派工前快照超时（5 秒，含排队）', after: '派工后快照超时（30 秒）' },
  git_failed: { before: '派工前快照时 git 出错', after: '派工后快照时 git 出错' },
  git_unavailable: { before: '派工前快照时找不到可用的 git', after: '派工后快照时找不到可用的 git' },
  output_too_large: { before: 'git 输出超出上限', after: 'git 输出超出上限' },
  host_restarted: { before: '宿主在派工前快照时重启', after: '宿主在派工后快照时重启' },
}

/** 交付件被拒的原因（Core 结算拒绝码 + 调用时拒绝码 + 插件侧未登记原因）。 */
const REJECTED: Readonly<Record<string, string>> = {
  not_found: '路径不存在', is_directory: '是目录，不是文件', symlink: '是符号链接，不跟随',
  outside_workspace: '在工作区外', too_large: '超过 64 MiB', unreadable: '读不出来',
  store_corrupt: '内容存储损坏', store_unavailable: '内容存储不可用', invalid_path: '路径不合法',
  no_task: '独立会话不登记产出', content_mismatch: '存出的内容与快照不符', not_readable: '派工后快照里读不到',
}

/** 未交付的原因（Dispatch 的失败码 / 状态，原样引用）。 */
const UNDELIVERED: Readonly<Record<string, string>> = {
  cancelled: '启动窗口内被撤销', start_interrupted: '启动中断', start_rejected: '执行器拒绝启动', missing_source: '上下文缺项',
  unreadable_source: '上下文读不出来', not_deliverable: '执行器不可投递', session_busy: '会话忙', not_ready: '执行器未就绪',
}

export const COPY = {
  snapshot: {
    no_repo: '工作区不是 Git 仓库，未记录派工变更',
    git_unavailable: '本机没有可用的 git（需要 2.13 或更高），未记录派工变更',
    failed: (phase: 'before' | 'after', code: string): string => `本次派工未能记录变更：${FAILURE[code]?.[phase] ?? code}`,
    not_delivered: (why: string): string => `派工没有交给执行器（${why}），没有归属于它的变更`,
    running: '执行中：结束后列出这次改了什么',
  },
  undelivered: (code: string | undefined): string => (code === undefined ? '原因未记录' : UNDELIVERED[code] ?? code),
  tag: {
    overlap: (others: readonly string[]): string => `同一时段还有 ${others.join('、')} 在写这个工作区，变更可能不全属于本次`,
    late: '后快照晚于执行结束（宿主重启）',
  },
  manualEdits: '含派工期间你手动改的文件',
  status: { added: '新增', modified: '修改', deleted: '删除', renamed: '重命名' },
  flag: { binary: '二进制', oversized: '超过 2 MiB' },
  outside: '工作区外',
  outsideNote: '成员写到了工作区外',
  diff: {
    binary: '二进制文件，不显示行级差异',
    oversized: '文件超过 2 MiB，只列不比',
    incomplete: '快照不完整：仓库历史被改写并清理过，这部分内容读不到',
  },
  patchTooLarge: (files: readonly string[]): string => `补丁超过 64 MiB，请按文件导出。最大的几个：${files.join('、')}`,
  actions: { patch: '导出补丁', reversePatch: '导出反向补丁', preview: '预览恢复', register: '登记为产出', download: '下载' },
  registerDeleted: '删除的文件不在派工后快照里，不能登记为产出',
  /** 与插件服务的 `outside_workspace` 拒绝同一句（F015-CODE-002）。 */
  registerOutside: '工作区外的文件不登记为产出',
  restore: {
    title: (path: string): string => `预览恢复 · ${path}`,
    sub: '当前工作区 → 派工前',
    modified: '派工结束后此文件又被改过，恢复会一并丢掉这些改动',
    unchanged: '当前内容与派工结束时一致',
    note: '导出反向补丁后自行应用',
    exportFile: '导出反向补丁（此文件）',
    close: '收起',
  },
  receipt: {
    fields: { execution: '执行', dispatch: '派工', path: '相对路径', sha256: 'sha256', bytes: '字节数', source: '登记来源', origin: '内容来源', quality: '快照质量' },
    source: { member_declared: '成员声明', user_registered: '用户登记' },
    origin: { snapshot: '派工后快照', capture: '未经快照，取自本轮结束时的工作区' },
    quality: {
      ok: (): string => '正常',
      late: (): string => '内容取自宿主重启后的补拍',
      overlap: (who: string): string => `同一时段还有 ${who} 在写，内容可能含其改动`,
      failed: (): string => '后快照失败，取自本轮结束时的工作区',
      none: (): string => '无快照',
    },
    sameAs: (rev: number): string => `与 r${String(rev)} 同内容`,
  },
  unreadable: {
    missing: '内容缺失：存储里找不到这份内容',
    hash_mismatch: '内容校验失败：存储里的内容与回执的 sha256 不符，不显示正文',
  },
  unreadableBadge: { missing: '内容缺失', hash_mismatch: '内容校验失败' },
  contentMetaOnly: '这种类型只显示元信息，可下载查看',
  contentTruncated: '正文超过 2 MiB，只显示开头；完整内容请下载',
  rejected: (code: string): string => `未登记：${REJECTED[code] ?? code}`,
  outputs: {
    title: '产出',
    loading: '正在读取产出…',
    empty: '还没有产出',
    errorTitle: '产出读不出来',
    errorText: '产出记录暂时读不出来',
  },
  changes: {
    title: '变更',
    loading: '正在读取派工变更…',
    empty: '这个任务还没有派工，没有可列的变更',
    errorTitle: '变更读不出来',
    errorText: '派工记录暂时读不出来',
  },
  retry: '重试',
  focusMissed: (what: '产出' | '派工'): string => `没找到要定位的${what}，已按默认态打开`,
} as const

/** 字节数的可读形式（基线稿 `bytes()` 同口径）。 */
export function bytesText(n: number): string {
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MiB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`
  return `${String(n)} B`
}
