/**
 * OpenCode 版本判定（F040 FR-001 / design §4「版本范围」）：已验证范围按主版本分开，拉起方式随主版本走。
 *
 * - 1.x：`>=1.18.34 <2.0.0`（Q-002：下限出自 ADR-0004 兼容矩阵与 F018 实测；F007 的 `--pure` 拉起方式）；
 * - 2.x：`>=2.0.32 <2.3.0`（F040-CODE-012：只覆盖实测过的小版本——2.0.32、2.1.1 与 2.2.5 跑过 T013 全套（2.2.5 见 BUG-20261110002）；新小版本实测后再放宽；`acp` 自带私有子服务，隔离见 `v2/`）。
 * 低于所属主版本下限、主版本不是 1 / 2、读不出版本 → 不可用（fail closed）；同主版本内超出上界只告警。
 * 插件配置 `verifiedRange` 形状不变，只覆盖与其下界同主版本的那一档。
 */

import { parseVersion, satisfiesVersionRange } from '@qiaozhi/orkest-cli-detection'

/** 支持的主版本。 */
export type OpencodeMajor = 1 | 2

/** 每个主版本的已验证范围（缺省）。 */
export const VERIFIED_RANGES: Readonly<Record<OpencodeMajor, string>> = Object.freeze({ 1: '>=1.18.34 <2.0.0', 2: '>=2.0.32 <2.3.0' })

/** 版本判定结论。 */
export type VersionVerdict =
  | { readonly ok: true; readonly major: OpencodeMajor; readonly warning?: string }
  | { readonly ok: false; readonly reason: string }

/** 范围的下界（第一个 `>=x.y.z`）；没有即 undefined。 */
function lowerBound(range: string): string | undefined {
  return /(?:^|\s)>=\s*(\d+\.\d+\.\d+)/u.exec(range)?.[1]
}

/** 范围写得出来（`satisfiesVersionRange` 对写错的范围抛错；用下界本身去试，保证每个比较项都被读到）。 */
function wellFormed(range: string, probe: string): boolean {
  try {
    satisfiesVersionRange(probe, range)
    return true
  } catch {
    return false
  }
}

/** 支持的主版本：1 / 2 以外为 undefined。 */
function majorOf(version: string): OpencodeMajor | undefined {
  const major = parseVersion(version)?.major
  return major === 1 || major === 2 ? major : undefined
}

/**
 * 生效的范围：插件配置的 `verifiedRange` 只覆盖与其下界同主版本的那一档；写不出下界或主版本不支持即忽略并告警。
 * @param override - 插件配置的 `verifiedRange`（可缺省）。
 */
export function effectiveRanges(override: string | undefined): { readonly ranges: Readonly<Record<OpencodeMajor, string>>; readonly warning?: string } {
  if (override === undefined || override.trim() === '') return { ranges: VERIFIED_RANGES }
  const bound = lowerBound(override)
  const major = bound === undefined || !wellFormed(override, bound) ? undefined : majorOf(bound)
  if (major === undefined) return { ranges: VERIFIED_RANGES, warning: `插件配置 verifiedRange「${override}」写不出 1.x / 2.x 的下界（>=x.y.z），已忽略、按缺省范围判定` }
  return { ranges: { ...VERIFIED_RANGES, [major]: override } }
}

/**
 * 判定一个版本：属于哪个主版本、能不能用、要不要告警。
 * @param version - `opencode --version` 解析出的版本（可缺省）。
 * @param override - 插件配置的 `verifiedRange`。
 */
export function judgeVersion(version: string | undefined, override?: string): VersionVerdict {
  if (version === undefined || parseVersion(version) === undefined) return { ok: false, reason: '读不出 OpenCode 版本：不支持的 OpenCode 版本（未知），拒绝启动' }
  const major = majorOf(version)
  if (major === undefined) return { ok: false, reason: `不支持的 OpenCode 版本 ${version}：只支持 1.x（${VERIFIED_RANGES[1]}）与 2.x（${VERIFIED_RANGES[2]}）` }
  const { ranges, warning: configWarning } = effectiveRanges(override)
  const range = ranges[major]
  const floor = lowerBound(range)
  if (floor !== undefined && !satisfiesVersionRange(version, `>=${floor}`)) {
    return { ok: false, reason: `不支持的 OpenCode 版本 ${version}：低于 ${String(major)}.x 的已验证下限 ${floor}（隔离前提未在该版本验证），拒绝启动` }
  }
  const above = satisfiesVersionRange(version, range) ? undefined : `opencode 版本 ${version} 超出已验证范围 ${range}；按 ${String(major)}.x 拉起方式运行，但结论未经本仓验证`
  const warning = [configWarning, above].filter((w): w is string => w !== undefined).join('；')
  return warning === '' ? { ok: true, major } : { ok: true, major, warning }
}
