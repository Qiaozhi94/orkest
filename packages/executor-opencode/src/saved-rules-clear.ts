/**
 * 已保存「总是允许」的清除命令（BUG-20261023002）：只拼给用户复制执行的字符串，**本模块不碰 OpenCode 库**
 * （库只在 `saved-rules.ts` 里只读打开，那里的结构断言要求 SQL 只有 SELECT）。
 */

import type { SavedAllowRule } from '@qiaozhi/orkest-contracts'

/** 规则 id 只放行 OpenCode 生成的形状（`psv_` + 字母数字），才拼进给用户复制的命令。 */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/u

/**
 * 清除命令（BUG-20261023002，2026-10-23 在临时 HOME 里对 2.1.3 / 1.18.35 各实测一次：列得出、删得掉）：2.x 用
 * `opencode api --standalone`（私有进程内服务，不连用户的后台服务）；1.x 没有 `api`，用它自带的 `opencode db`。主版本未知时两种都给。
 * Orkest 只给命令、不代为执行（不写用户库，#15）。
 */
export function clearCommandsOf(rules: readonly SavedAllowRule[], major: number | undefined): string[] {
  const ids = [...new Set(rules.flatMap(r => r.ids ?? []))].filter(id => SAFE_ID.test(id))
  const v2 = ids.map(id => `opencode api --standalone permission.saved.remove --param id=${id}`)
  const v1 = ids.map(id => `opencode db "DELETE FROM permission WHERE id = '${id}'"`)
  return major === 2 ? v2 : major === 1 ? v1 : [...v2.map(c => `${c}（2.x）`), ...v1.map(c => `${c}（1.x）`)]
}
