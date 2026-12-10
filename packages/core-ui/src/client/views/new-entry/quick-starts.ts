/**
 * F038 T021（`FR-008` / Q-004 / `AC-008`；design §6）—— 新建页的快捷起手（任务页 / 会话页各 4 条，v0.1 固定、后续可能调整）。
 * 点一下：把模板填入输入框（已有内容时先确认替换）、按该起手设好行为，**不自动发送**。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/quick-starts
 */

/** 起手可设的行为（对应 work mode：实现 / 讨论 / 检视）。 */
export type QuickBehavior = 'implement' | 'discuss' | 'verify'

/** 起手按钮前的线框图标（dsh Outline 图标集；名字到组件的映射在 `new-entry-card.tsx`，本模块保持纯数据）。BUG-20261025002。 */
export type QuickIcon = 'gauge' | 'globe' | 'think' | 'inspect' | 'warning' | 'plus' | 'checklist' | 'code'

export interface QuickStart {
  readonly id: string
  readonly label: string
  readonly icon: QuickIcon
  readonly behavior: QuickBehavior
  readonly template: string
}

export type QuickStartKind = 'task' | 'room'

/** 任务页与会话页各 4 条（design §6 表格原文）。 */
export const QUICK_STARTS: Readonly<Record<QuickStartKind, readonly QuickStart[]>> = {
  room: [
    { id: 'progress', label: '项目进展总结', icon: 'gauge', behavior: 'discuss', template: '总结这个项目最近的进展：完成了什么、进行中的事、卡住的地方和下一步建议。依据 git 提交记录、BACKLOG 与最近的会话。' },
    { id: 'research', label: '调研一下', icon: 'globe', behavior: 'discuss', template: '调研：<主题>。给出可选方案、各自的取舍与推荐，附出处。' },
    { id: 'design', label: '讨论方案', icon: 'think', behavior: 'discuss', template: '我想做 <要做的事>，先一起把方案想清楚：约束、风险、拆分步骤；先不要改代码。' },
    { id: 'review', label: '检视改动', icon: 'inspect', behavior: 'verify', template: '检视当前工作区未提交的改动：找出缺陷、遗漏的测试和与项目约定不一致的地方，按严重度列出。' },
  ],
  task: [
    { id: 'bug', label: '修个 bug', icon: 'warning', behavior: 'implement', template: '修复：<现象>。复现步骤：<步骤>。先写能复现的回归测试，再修，最后跑项目门禁。' },
    { id: 'feature', label: '加个功能', icon: 'plus', behavior: 'implement', template: '实现：<功能>。验收标准：<怎样算做完>。补齐测试并跑项目门禁。' },
    { id: 'tests', label: '补测试', icon: 'checklist', behavior: 'implement', template: '为 <模块 / 文件> 补测试：覆盖主要分支与边界，先列缺口再补，不改业务代码。' },
    { id: 'refactor', label: '重构一块', icon: 'code', behavior: 'implement', template: '重构 <模块>：目标是 <更清晰 / 去重复 / 拆文件>，行为不变，现有测试全绿。' },
  ],
}

export const quickStartsOf = (kind: QuickStartKind): readonly QuickStart[] => QUICK_STARTS[kind]

/** 已有内容时的确认文案。 */
export const REPLACE_CONFIRM = '输入框里已有内容，要用这个起手替换吗？'

export interface QuickStartFill {
  readonly template: string
  readonly behavior: QuickBehavior
}

/**
 * 填入：输入框为空直接给模板与行为；**已有内容且未确认**时返回 `needsConfirm`（点确认后以 `confirmed=true` 再调）。
 * 「不发送」由调用方保证——本函数只给要填入的内容与行为。
 */
export function fillQuickStart(current: string, quick: QuickStart, confirmed = false): QuickStartFill | { readonly needsConfirm: true } {
  if (current.trim() !== '' && !confirmed) return { needsConfirm: true }
  return { template: quick.template, behavior: quick.behavior }
}
