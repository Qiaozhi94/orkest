/**
 * F020 T017（FR-008）：通知插件的配置——Cordis `Config`（Schemastery），值写在当前 profile 本行的 `config:`，由 dsh 的
 * 配置编辑器按本 schema 渲染设置表单并在写入前校验（ADR-0010；与 core-service 同一承载）。
 *
 * 缺省 = `DEFAULT_SETTINGS`（两个渠道、四类全开、桌面正文最简），由 `config.test.ts` 锁定。
 * F013 T011：四个字段都是 **volatile**（dsh 设置「通知」页可改，只能写 volatile 字段）：改了不重启插件，`settingsOf` 读现值，
 * hub 与 Watcher 每次判定现算（`index.ts`）。`kinds` 整个对象 volatile，写入路径 `kinds.<类>` 在它下面。
 *
 * 说明文字里有两句必须在（测试锁定）：dsh-notifier 的分工（design §10 DQ-001）与「附标题」的锁屏风险（spec FR-007）。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { configValue } from '@qiaozhi/orkest-contracts'

import { KIND_LABELS } from './kind-map.ts'
import { DEFAULT_SETTINGS, NOTIFY_KINDS } from './types.ts'
import type { NotifyKind, NotifySettings } from './types.ts'

type Live<T> = Volatile<T | undefined> | T

export interface Config {
  inApp?: Live<boolean>
  desktop?: Live<boolean>
  kinds?: Live<Partial<Record<NotifyKind, boolean>>>
  desktopDetail?: Live<NotifySettings['desktopDetail']>
}

/** DQ-001：与生态插件 `@wingsky-1/dsh-notifier` 的分工（互补、不重复）。 */
export const DSH_NOTIFIER_NOTE = '若同时装了 dsh-notifier：dsh-notifier 只提醒 dsh 自己的会话，Orkest 成员与协调的提醒由本插件负责，两者不重复。'

/** FR-007：「附标题」的取值来源与锁屏风险。 */
export const TITLE_DETAIL_NOTE = '附带任务 / 会话标题（只取第一行）。未命名的任务 / 会话会显示首条消息的首行，可能出现在锁屏上。'

const PLUGIN_NOTE = [
  'Orkest 外部通知：成员等你审批 / 回答、推荐等你决定、验证等你验收、执行失败时提醒你。',
  '正看着该会话时不打扰；有 Orkest 页面在前台时用页内提示；窗口不在前台时发浏览器桌面通知（需在通知入口点「允许桌面通知」）。',
  '所有页面都关掉时收不到提醒，事后可在竖栏通知入口的收件箱里查看。',
  DSH_NOTIFIER_NOTE,
].join('')

const KIND_NOTES: Readonly<Record<NotifyKind, string>> = {
  approval: `${KIND_LABELS.approval}：成员请求审批工具调用，或成员在等你回答问题。`,
  decide: `${KIND_LABELS.decide}：推荐等你确认、推荐互相冲突、成员做完没给下一步、预约派工到点或顺延。`,
  verify: `${KIND_LABELS.verify}：验证没有结论或需要你判断、执行结果等你核对。`,
  problem: `${KIND_LABELS.problem}：一次执行失败或结果未知、协调调用失败。`,
}

const kinds = z.object(Object.fromEntries(NOTIFY_KINDS.map(kind => [
  kind, z.boolean().default(DEFAULT_SETTINGS.kinds[kind]).description(KIND_NOTES[kind]),
])) as Record<NotifyKind, z<boolean>>)
  .default({})
  .description('按通知类型开关；关掉的类型不提醒、也不进收件箱。')
  .volatile()

export const Config = z.object({
  inApp: z.boolean().default(DEFAULT_SETTINGS.inApp)
    .description('页内提示：有 Orkest 页面在前台时，在右下角弹出提示（最多 3 条，8 秒后淡出）。关掉后，前台页面也改用桌面通知。')
    .volatile(),
  desktop: z.boolean().default(DEFAULT_SETTINGS.desktop)
    .description('桌面通知：窗口不在前台时发浏览器桌面通知（同一会话 60 秒内合并为一条）。浏览器不支持、非安全上下文或授权被拒时不可用，原因写在通知入口里。')
    .volatile(),
  kinds,
  desktopDetail: z.union([
    z.const('minimal').description('最简：只写一句按提醒种类的说明（如「有一条审批等待你处理」）。'),
    z.const('title').description(TITLE_DETAIL_NOTE),
  ]).default(DEFAULT_SETTINGS.desktopDetail)
    .description('桌面通知正文：标题恒为「Orkest」；正文从不包含派工指令、回答、工具名与参数。')
    .volatile(),
}).description(PLUGIN_NOTE) as unknown as z<Config>

/** 插件收到的（已解析的）Config → 运行时设置；缺项按 `DEFAULT_SETTINGS`。 */
export function settingsOf(config: Config | undefined): NotifySettings {
  const k = configValue<Partial<Record<NotifyKind, boolean>>>(config?.kinds) ?? {}
  return {
    inApp: configValue<boolean>(config?.inApp) ?? DEFAULT_SETTINGS.inApp,
    desktop: configValue<boolean>(config?.desktop) ?? DEFAULT_SETTINGS.desktop,
    kinds: Object.fromEntries(NOTIFY_KINDS.map(kind => [kind, k[kind] ?? DEFAULT_SETTINGS.kinds[kind]])) as Record<NotifyKind, boolean>,
    desktopDetail: configValue<NotifySettings['desktopDetail']>(config?.desktopDetail) ?? DEFAULT_SETTINGS.desktopDetail,
  }
}
