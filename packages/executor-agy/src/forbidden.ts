/**
 * agy 的禁用工具与严格档运行期审批闸（F047 FR-005.3 / FR-005.4、design §2 `forbidden.ts`「临时目录判定」）。
 *
 * - 禁用：子代理（其审批不经 ACP 转交、在本轮之外异步运行）与定时 / 后台任务（在 Dispatch 之外起轮次），T014 实测；`kind: other` 的工具
 *   **默认禁用、只放行登记过的名单**，防 agy 自动升级改名后静默放行（F047-DOC-015）。按工具名判，不看 `kind`。调用即本轮 `protocol`。
 * - 严格档闸：命令类（`execute`）结果、或目标不在临时目录的编辑 / 删除 / 移动类（`edit` / `delete` / `move`，缺路径也判）结果到达而此前没有同一调用的审批请求 → `protocol`，
 *   防 agy 自动升级后静默改变「来问」语义。`kind` / `locations` 由 executor-acp 取 `tool_call` 首帧（T018）；首帧不带 `kind` 视为不确定、判原因。
 */

import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, sep } from 'node:path'

import type { AcpToolCallFacts } from '@qiaozhi/orkest-executor-acp'

/** 子代理类工具（T014）。 */
export const SUBAGENT_TOOLS: readonly string[] = Object.freeze(['define_subagent', 'invoke_subagent', 'manage_subagents', 'browser_subagent', 'send_message'])
/** 定时 / 后台任务类工具（T014）。 */
export const BACKGROUND_TOOLS: readonly string[] = Object.freeze(['schedule', 'manage_task', 'run_workflow'])
/**
 * `kind: other` 的放行名单。未登记 = 禁用（宁可误拒，不静默放行）。T019（2026-11-23，lab）实测正常编码任务只出现 edit / execute、
 * 没有 `other` 类工具。agy 1.5.25 的 `update_steps` 是内置进度清单工具（BUG-20261211008）。
 */
export const OTHER_TOOL_ALLOWLIST: readonly string[] = Object.freeze(['update_steps'])

/** 工具调用标题 `Run <工具名>[ 参数…]` 里的工具名；不是这个形状返回 undefined。 */
export function toolNameOf(title: string | undefined): string | undefined {
  const match = /^Run\s+([A-Za-z0-9_.-]+)/u.exec(title ?? '')
  return match?.[1]
}

/** 禁用工具判定：命中返回原因（写明类别与工具名）。 */
export function isForbiddenToolCall(call: AcpToolCallFacts): string | undefined {
  const name = toolNameOf(call.title)
  if (name !== undefined && SUBAGENT_TOOLS.includes(name)) return `agy 成员调用了子代理工具 ${name}：子代理的审批不经 ACP 转交、在本轮之外运行，Orkest 禁用子代理`
  if (name !== undefined && BACKGROUND_TOOLS.includes(name)) return `agy 成员调用了定时 / 后台任务工具 ${name}：它会在派工之外自行起轮次，Orkest 禁用定时与后台任务`
  if (call.kind === 'other' && (name === undefined || !OTHER_TOOL_ALLOWLIST.includes(name) || (call.locations?.length ?? 0) > 0)) return `agy 成员调用了未登记的工具 ${name ?? '（工具名无法识别）'}（kind other）：未登记行为或包含作用路径`
  return undefined
}

const realpathOrUndefined = (path: string): string | undefined => {
  try { return realpathSync(path) } catch { return undefined }
}

/** 临时目录根（`os.tmpdir()` 与 `/tmp` 的 realpath）。 */
function tempRoots(): string[] {
  return [...new Set([tmpdir(), '/tmp'].map(realpathOrUndefined).filter((p): p is string => p !== undefined))]
}

/** 是否在临时目录内：写入落点（{@link landingPathOf}）在 `realpath(os.tmpdir())` 或 `realpath('/tmp')` 之下才为真；落点无法确认为假。 */
export function isTempPath(path: string): boolean {
  const real = landingPathOf(path)
  if (real === undefined) return false
  return tempRoots().some(root => real === root || real.startsWith(root.endsWith(sep) ? root : `${root}${sep}`))
}

/** 符号链接展开次数上限（同 Linux 的 MAXSYMLINKS）；超过视为无法确认（链接环）。 */
const MAX_LINK_HOPS = 40

/**
 * 写入实际落点——按 POSIX 逐分量解析，与内核一致（F047-CODE-011 / 021 / 022，不变量由 `temp-landing.test.ts` 以 `realpathSync.native`
 * 差分锁住）：从根起逐级处理，`..` 作用于**已解析的真实目录**（不是按字面先折叠）；遇到符号链接即把链接文本展开到剩余分量之前
 * （绝对链接回到根）；某一级不存在时按普通目录继续（同 `mkdir -p`：其后的 `..` 回到真实目录、再遇到的链接照样展开）。展开超过
 * {@link MAX_LINK_HOPS} 次、读不出链接或空路径返回 undefined。硬链接无从分辨，接受此残余。
 */
export function landingPathOf(path: string): string | undefined {
  if (path.length === 0) return undefined
  const split = (p: string): string[] => p.split('/').filter(x => x !== '' && x !== '.')
  let parts = split(isAbsolute(path) ? path : `${process.cwd()}/${path}`)
  let current = '/'
  let hops = 0
  while (parts.length > 0) {
    const name = parts.shift() as string
    if (name === '..') { current = dirname(current); continue }
    const next = current === '/' ? `/${name}` : `${current}/${name}`
    let isLink: boolean
    // 不存在的一级按普通目录继续走（写入工具常先 mkdir -p 建出它）：其后的 .. 回到真实目录、再遇到的链接照样展开（F047-CODE-022 (C)）
    try { isLink = lstatSync(next).isSymbolicLink() } catch { current = next; continue }
    if (!isLink) { current = next; continue }
    if (++hops > MAX_LINK_HOPS) return undefined
    let target: string
    try { target = readlinkSync(next) } catch { return undefined } // lstat 与 readlink 之间被删：无法确认，按不在临时目录（失败关闭）
    if (target.startsWith('/')) current = '/'
    parts = [...split(target), ...parts]
  }
  return current
}

/** 严格档运行期闸判据：该问而未问即返回原因（executor-acp 只在结果帧、且此前没有同一调用的审批请求时调用）。 */
export function unapprovedResult(call: AcpToolCallFacts): string | undefined {
  const what = call.title ?? '（无标题）'
  if (call.kind === undefined) return `严格档逐次审批无法确认：agy 工具调用 ${what} 的首帧不带种类，结果先于审批请求到达，结束成员进程`
  if (call.kind === 'execute') return `严格档逐次审批未生效：agy 命令 ${what} 未经 request_permission 就有了结果（agy 升级后来问语义可能已变），结束成员进程`
  // F047-CODE-017：ACP 的 delete / move 与 edit 同样按路径判（move 的源与目标都在 locations 里）
  if (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move') {
    // F047-CODE-009：首帧不带 locations（或为空）与不带 kind 同属「无法确认」，不确定即判未经审批（不放行）
    if (call.locations === undefined || call.locations.length === 0) return `严格档逐次审批无法确认：agy 编辑 ${what} 的首帧不带路径，结果先于审批请求到达，结束成员进程`
    const outside = call.locations.map(l => l.path).filter(p => !isTempPath(p))
    if (outside.length > 0) return `严格档逐次审批未生效：agy 编辑 ${outside.join('、')} 未经 request_permission 就有了结果（只有临时目录内的写入不来问），结束成员进程`
  }
  return undefined
}
