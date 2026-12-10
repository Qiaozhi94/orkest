/**
 * F013 T022（`FR-007`、`AC-007`；design §2 / §6「通知」）——「通知」设置页的纯模型：两个渠道开关、四类开关、桌面正文详细度。
 *
 * 通知页由 notify 自己注册，不由 core-ui 代绘（插件之间不 value-import，#5）；写入分类与文案用 contracts 的 `writeSettingsField`，
 * 与 core-ui 的设置页同一套。四个字段都是 volatile（T011）：改了对之后的提醒立即生效，不重启。只算数据，不渲染。
 * 文案与插件 `Config` 的说明同文（一致性由测试锁定）；这里另写一份，免得浏览器包把服务端 schema 模块打进来。
 * @module @qiaozhi/orkest-notify/client/settings-model
 */
import { writeDepsOf } from '@qiaozhi/orkest-contracts'
import type { ConfigFormsLike, FieldWrite, SettingsMutateLike, SettingsWriteDeps } from '@qiaozhi/orkest-contracts'

import { DEFAULT_SETTINGS, NOTIFY_KINDS } from '../types.ts'
import type { NotifyKind, NotifySettings } from '../types.ts'
import { KIND_LABEL } from './copy.ts'

export const NOTIFY_NS = 'orkest-notify'
export const NOTIFY_SECTION = { id: 'orkest-notify', order: 33, label: '通知' } as const

export const NOTIFY_SETTINGS_COPY = {
  channels: '提醒方式',
  kinds: '提醒哪些事',
  detail: '桌面通知正文',
  inApp: '页内提示',
  inAppNote: '有 Orkest 页面在前台时，在右下角弹出提示（最多 3 条，8 秒后淡出）。关掉后，前台页面也改用桌面通知。',
  desktop: '桌面通知',
  desktopNote: '窗口不在前台时发浏览器桌面通知（同一会话 60 秒内合并为一条）。浏览器不支持、非安全上下文或授权被拒时不可用，原因写在通知入口里。',
  detailMinimalLabel: '最简',
  detailTitleLabel: '附带任务 / 会话标题',
  detailMinimal: '只写一句按提醒种类的说明（如「有一条审批等待你处理」）。',
  detailTitle: '附带任务 / 会话标题（只取第一行）。未命名的任务 / 会话会显示首条消息的首行，可能出现在锁屏上。',
  effect: '改了对之后的提醒立即生效；关掉的类型不提醒、也不进收件箱',
  unavailable: '通知插件没有在运行：启用后可在这里配置',
  loading: '正在读取…',
} as const

export const KIND_SETTING_NOTES: Readonly<Record<NotifyKind, string>> = {
  approval: '成员请求审批工具调用，或成员在等你回答问题。',
  decide: '推荐等你确认、推荐互相冲突、成员做完没给下一步、预约派工到点或顺延。',
  verify: '验证没有结论或需要你判断、执行结果等你核对。',
  problem: '一次执行失败或结果未知、协调调用失败。',
}

const objectOf = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? v as Record<string, unknown> : {})
const boolOr = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

/** 投影里的生效值；缺字段与坏值按缺省（两个渠道、四类全开、桌面正文最简）。 */
export function notifyValuesOf(value: unknown): NotifySettings {
  const v = objectOf(value)
  const kinds = objectOf(v['kinds'])
  return {
    inApp: boolOr(v['inApp'], DEFAULT_SETTINGS.inApp),
    desktop: boolOr(v['desktop'], DEFAULT_SETTINGS.desktop),
    kinds: Object.fromEntries(NOTIFY_KINDS.map(k => [k, boolOr(kinds[k], DEFAULT_SETTINGS.kinds[k])])) as NotifySettings['kinds'],
    desktopDetail: v['desktopDetail'] === 'title' ? 'title' : 'minimal',
  }
}

export interface SwitchRow {
  readonly id: string
  readonly label: string
  readonly note: string
  readonly path: readonly string[]
  readonly on: boolean
}

/** 两个渠道与四类开关（按显示顺序）。 */
export function switchRowsOf(values: NotifySettings): { readonly channels: readonly SwitchRow[]; readonly kinds: readonly SwitchRow[] } {
  return {
    channels: [
      { id: 'inApp', label: NOTIFY_SETTINGS_COPY.inApp, note: NOTIFY_SETTINGS_COPY.inAppNote, path: ['inApp'], on: values.inApp },
      { id: 'desktop', label: NOTIFY_SETTINGS_COPY.desktop, note: NOTIFY_SETTINGS_COPY.desktopNote, path: ['desktop'], on: values.desktop },
    ],
    kinds: NOTIFY_KINDS.map(k => ({ id: `kinds.${k}`, label: KIND_LABEL[k], note: KIND_SETTING_NOTES[k], path: ['kinds', k], on: values.kinds[k] })),
  }
}

export const switchWriteOf = (row: Pick<SwitchRow, 'path'>, on: boolean, revision: number | undefined): FieldWrite => ({ ns: NOTIFY_NS, path: row.path, value: on, revision })
export const detailWriteOf = (detail: NotifySettings['desktopDetail'], revision: number | undefined): FieldWrite => ({ ns: NOTIFY_NS, path: ['desktopDetail'], value: detail, revision })

export interface NotifySettingsScope {
  readonly slots: {
    inject(key: string, fn: () => () => void): () => void
    register(options: { readonly name: string; readonly id?: string; readonly key?: string; readonly order?: number; readonly label?: () => string }, component: unknown): () => void
  }
  readonly configForms: ConfigFormsLike
  readonly remote: { readonly settings: SettingsMutateLike }
}

/**
 * 注册「通知」页：只在 `orkest-notify` 在服务时登记 `settings.section`（插件停用、宿主不在本机时不出现），排在 Orkest 其它页之后。
 * @param section - 页面组件的工厂（组件是 .tsx，由入口传入，本模块保持可在 node 下测）。
 * @param rowConfig - 插件面板行详情配置页的包装（`settings-section.tsx` 的 `notifyRowConfigOf`）。
 */
export function installNotifySettings(scope: NotifySettingsScope, section: (deps: { readonly forms: ConfigFormsLike; readonly write: SettingsWriteDeps }) => unknown, rowConfig: (page: unknown) => unknown = page => page): () => void {
  const forms = scope.configForms
  const write = writeDepsOf(forms, scope.remote.settings)
  const offSection = forms.whileServed([NOTIFY_NS], () => scope.slots.inject('settings.section', () => scope.slots.register(
    { name: 'settings.section', id: NOTIFY_SECTION.id, order: NOTIFY_SECTION.order, label: () => NOTIFY_SECTION.label }, section({ forms, write }),
  )))
  // F013 T024（FR-010）：插件面板里通知行的详情配置页，与设置页同一组件；常驻登记（行停用时写明没在运行）。
  const offRow = scope.slots.inject('plugins.row.config', () => scope.slots.register({ name: 'plugins.row.config', key: NOTIFY_ROW_KEY }, rowConfig(section({ forms, write }))))
  return () => { offRow(); offSection() }
}

/** 插件面板行详情配置页的键：`<包名>#<行 id>`（行 id 与 bundle 补丁一致）。 */
export const NOTIFY_ROW_KEY = '@qiaozhi/orkest-notify#orkest-notify'
export const NOTIFY_ROW_SUMMARY = '外部通知：成员等你审批 / 回答、推荐等你决定、验证等你验收、执行失败时提醒你；渠道与类型在这里改'
export const NOTIFY_NOT_RUNNING = '这个插件没有在运行，启用后可在这里配置'

