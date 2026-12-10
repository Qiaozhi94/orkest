/**
 * F042（`FR-009`、`IR-004`）—— 项目图标的合法值判定，前后端共用（core-service 写入前校验、core-ui 输入时提示）。
 *
 * 合法值：恰好一个字素（`Intl.Segmenter` 的 grapheme），且整体匹配 Unicode RGI emoji（`/^\p{RGI_Emoji}$/v`）。
 * 只在**写入时**判：存储 schema 只要求非空字符串——各引擎的 RGI 集合随 Unicode 版本变，读旧记录时再判一次会把
 * 换了引擎后不认的图标当坏记录（静默失效 #2 同族）。
 */

// `v` 标志要求 ES2024 目标；仓库的类型检查 lib 是 ES2023，所以用构造器（Node 22 与现代浏览器都支持）。
const RGI_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v')
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function isProjectIcon(value: unknown): value is string {
  if (typeof value !== 'string' || value === '') return false
  let count = 0
  for (const _ of graphemes.segment(value)) if (++count > 1) return false
  return RGI_EMOJI.test(value)
}
