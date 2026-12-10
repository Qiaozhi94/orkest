/**
 * F046 FR-006 / F046-CODE-008——Core 的 `profileDir` 读回之前，会话面与全局搜索按成员清单未知处理（一个 dsh 会话都不列），
 * 免得专用工作区（主机终端）的会话在读回前闪现。`null` = 已读回但 Core 没报（旧 Core / 读取失败）：无从排除，原样放行。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/member-gate
 */
import type { MemberIds } from './native-model.ts'

const PENDING: MemberIds = { state: 'unknown', reason: 'profile 目录读取中' }

export function gateMemberByProfileDir(member: MemberIds, profileDir: string | null | undefined): MemberIds {
  return profileDir === undefined && member.state === 'ready' ? PENDING : member
}
