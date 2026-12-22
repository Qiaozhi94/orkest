/**
 * F055（FR-004 / IR-001 / §4 动作权限矩阵；F055-DOC-010 / 011 / 012）：
 * 唯一动作权限真值表——前端展示与服务端副作用前校验共用同一份判定。
 */

import type { CliLifecycleState, RuntimeActionMatrix, RuntimeActionName, RuntimeActionPermission, RuntimePermissionCode } from '@qiaozhi/orkest-contracts'

export type RuntimeAccessMode = 'full' | 'config_locked' | 'readonly'

const ACCESS_RANK: Readonly<Record<RuntimeAccessMode, number>> = { readonly: 0, config_locked: 1, full: 2 }

/** F055-CODE-001：服务端权限上限不可被请求方抬升（readonly < config_locked < full）。 */
export function restrictAccessMode(serverMode: RuntimeAccessMode, requested?: RuntimeAccessMode): RuntimeAccessMode {
  if (requested === undefined) return serverMode
  return ACCESS_RANK[requested] < ACCESS_RANK[serverMode] ? requested : serverMode
}

const ALLOW: RuntimeActionPermission = Object.freeze({ allowed: true })
const deny = (code: RuntimePermissionCode, reason: string): RuntimeActionPermission => Object.freeze({ allowed: false, code, reason })

export interface ActionMatrixInput {
  readonly familyId: string
  readonly state: CliLifecycleState
  readonly accessMode: RuntimeAccessMode
  readonly manifestCorrupted: boolean
  /** F055-CODE-009：cleaning_credentials 阶段若发生 target_changed，允许重新预览并重确认。 */
  readonly hasTargetChanged?: boolean
}

export function buildActionMatrix(input: ActionMatrixInput): RuntimeActionMatrix {
  const { familyId, state, accessMode, manifestCorrupted } = input
  const isNative = familyId === 'dsh-native'
  const result = {} as Record<RuntimeActionName, RuntimeActionPermission>

  const setAll = (perm: RuntimeActionPermission): void => {
    for (const k of ['view', 'recheck', 'add_cli', 'edit_path', 'toggle_family', 'remove_family', 'cancel_remove', 'retry_remove', 'manage_accounts', 'login_account', 'override_tier', 'set_model_recommend', 'stop_execution'] as const) {
      result[k] = perm
    }
  }

  setAll(ALLOW)

  if (manifestCorrupted) {
    setAll(deny('corrupted_state', 'CLI 管理记录损坏或缺失，当前仅开放诊断与恢复'))
    result.view = ALLOW
    result.recheck = ALLOW
    return result
  }

  if (accessMode === 'readonly') {
    setAll(deny('readonly', '当前为只读连接或缺少主机写权限，仅支持查看与重新检查'))
    result.view = ALLOW
    result.recheck = ALLOW
    return result
  }

  // DeepSeek Harness 原生家族绝不允许移除或改路径/账号清单（F055-DOC-010）
  if (isNative) {
    const nativeDeny = deny('native_unsupported', 'DeepSeek Harness 属于宿主内建协调服务，不支持清除宿主凭据或移除，仅支持停用/启用原生成员')
    result.remove_family = nativeDeny
    result.cancel_remove = nativeDeny
    result.retry_remove = nativeDeny
    result.edit_path = deny('native_unsupported', 'DeepSeek Harness 路径由宿主运行时决定，请在宿主设置中管理')
    result.manage_accounts = deny('native_unsupported', 'DeepSeek Harness 认证由宿主原生设置管理')
    result.login_account = deny('native_unsupported', '请在 DeepSeek Harness 设置中管理宿主凭据')
  }

  // 阶段约束（F055-DOC-011）
  if (state === 'draining') {
    const d = deny('phase_blocked', '正在等待在途执行结算，暂不可修改配置或状态')
    result.add_cli = d
    result.edit_path = d
    result.toggle_family = d
    result.remove_family = d
    result.retry_remove = d
    result.manage_accounts = d
    result.login_account = d
    result.cancel_remove = isNative ? result.cancel_remove : ALLOW
    result.stop_execution = ALLOW
  } else if (state === 'cleaning_credentials') {
    const c = deny('phase_blocked', '正在清除凭据或等待人工续办，清除完成前禁止变更配置、取消退役或重新登录')
    result.add_cli = c
    result.edit_path = c
    result.toggle_family = c
    result.remove_family = input.hasTargetChanged === true && !isNative ? ALLOW : c
    result.cancel_remove = c
    result.manage_accounts = c
    result.login_account = c
    result.stop_execution = c
    result.retry_remove = isNative
      ? result.retry_remove
      : (input.hasTargetChanged === true
        ? deny('phase_blocked', '目标范围或登录态已变化，原确认已失效，请重新预览并确认移除')
        : ALLOW)
  } else if (state === 'removed') {
    const r = deny('phase_blocked', '该 CLI 已从运行时移除，请先通过「添加 CLI」重新接入')
    result.edit_path = r
    result.toggle_family = r
    result.remove_family = r
    result.cancel_remove = r
    result.retry_remove = r
    result.manage_accounts = r
    result.login_account = r
    result.override_tier = r
    result.set_model_recommend = r
    result.stop_execution = r
    result.add_cli = ALLOW
  } else {
    result.cancel_remove = deny('phase_blocked', '当前不在退役等待阶段')
    result.retry_remove = deny('phase_blocked', '当前没有待续办的清除任务')
  }

  // 设置命名空间只读锁定：仅拦截需写设置命名空间的动作，不封死独立登录或 Core 管理（F055-DOC-012）
  if (accessMode === 'config_locked') {
    const locked = deny('config_locked', '宿主设置命名空间已锁定（只读覆盖层），无法修改路径或账号清单')
    if (result.add_cli.allowed) result.add_cli = locked
    if (result.edit_path.allowed) result.edit_path = locked
    if (result.manage_accounts.allowed) result.manage_accounts = locked
  }

  return result
}
