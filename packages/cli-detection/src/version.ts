/**
 * 版本解析与范围判定（NFR-005：CLI 版本低于已验证范围时必须显式告警）。
 *
 * 只实现仓库真的用到的那点语义（`>=0.150.0 <0.200.0` 形态），不引入依赖：
 * 判定必须完全由入参推导，且**范围写错时要抛**——把 `>=x` 误读成「恒真」会让版本告警静默失效，
 * 而这正是 NFR-005 要防的那件事。
 */

import { executorFailure } from '@qiaozhi/orkest-contracts'

/** 解析出的版本号。 */
export interface ParsedVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
  /** 预发布段（如 `alpha.1`）；存在时低于同号正式版。 */
  readonly prerelease?: string
}

const VERSION_PATTERN = /(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/u

/** 从任意 CLI 输出里取出第一个版本号（`codex-cli 0.154.0`、`v24.20.0` 都能取）。 */
export function parseVersion(raw: string): ParsedVersion | undefined {
  const match = VERSION_PATTERN.exec(raw)
  if (!match) return undefined
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3] ?? 0),
    ...(match[4] === undefined ? {} : { prerelease: match[4] }),
  }
}

/** 归一化为 `x.y.z[-pre]` 文本。 */
export function formatVersion(version: ParsedVersion): string {
  const base = `${version.major}.${version.minor}.${version.patch}`
  return version.prerelease === undefined ? base : `${base}-${version.prerelease}`
}

function compare(left: ParsedVersion, right: ParsedVersion): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  }
  // 预发布版低于同号正式版（semver）；两段预发布之间按文本比较（够用且确定）。
  if (left.prerelease === undefined && right.prerelease === undefined) return 0
  if (left.prerelease === undefined) return 1
  if (right.prerelease === undefined) return -1
  return left.prerelease === right.prerelease ? 0 : left.prerelease < right.prerelease ? -1 : 1
}

const COMPARATORS = ['>=', '<=', '>', '<', '='] as const

function satisfiesComparator(version: ParsedVersion, comparator: string): boolean {
  const operator = COMPARATORS.find(candidate => comparator.startsWith(candidate))
  const rawTarget = operator === undefined ? comparator : comparator.slice(operator.length)
  const target = parseVersion(rawTarget)
  if (!target) {
    throw new Error(`无法解析版本范围里的比较项 ${JSON.stringify(comparator)}（期望形如 >=1.2.3）`)
  }
  const order = compare(version, target)
  switch (operator) {
    case '>=':
      return order >= 0
    case '<=':
      return order <= 0
    case '>':
      return order > 0
    case '<':
      return order < 0
    default:
      return order === 0
  }
}

/**
 * 判定版本是否落在范围内。
 * @param version - 已解析或原始版本文本。
 * @param range - `||` 分隔的备选，每段内以空白分隔若干比较项（全部满足才算命中）。
 * @throws 版本或范围无法解析时抛错——静默返回 true 会让版本告警消失得无声无息。
 */
export function satisfiesVersionRange(version: ParsedVersion | string, range: string): boolean {
  const parsed = typeof version === 'string' ? parseVersion(version) : version
  if (!parsed) throw new Error(`无法解析版本号 ${JSON.stringify(version)}`)

  const clauses = range.split('||').map(clause => clause.trim()).filter(clause => clause.length > 0)
  if (clauses.length === 0) throw new Error(`版本范围为空：${JSON.stringify(range)}`)

  return clauses.some(clause =>
    clause.split(/\s+/u).every(comparator => satisfiesComparator(parsed, comparator)),
  )
}

/** 版本不满足范围时的可读告警（`incompatible_version` 分类，不静默）。 */
export function versionWarningFor(version: string, range: string, subject: string): string | undefined {
  if (satisfiesVersionRange(version, range)) return undefined
  const shaped = executorFailure({
    class: 'incompatible_version',
    message: `${subject} 版本 ${version} 不在已验证范围 ${range} 内；仍按该 CLI 自身协议运行，但结论未经本仓验证`,
  })
  return `${shaped.class}：${shaped.message}`
}

/** 版本探测的预算（`--version` 不该占用 `run()` 的默认超时）；`runner-local` 的 `detectCli` 与 codex 的显式路径探测共用。 */
export const VERSION_PROBE_TIMEOUT_MS = 10_000
