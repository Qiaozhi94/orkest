/**
 * 拉起路径的辅助判定（F040 T020 起从 `profile.ts` 拆出）：离线失败映射、载体文件指纹、参数不被认的特征、2.x 的审批结论。
 */

import { readFile, realpath, stat } from 'node:fs/promises'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import { detectionFailure } from '@qiaozhi/orkest-cli-detection'
import type { CliDetection } from '@qiaozhi/orkest-cli-detection'

import type { ApprovalsSummary } from './criterion.ts'
import type { V2Isolation } from './v2/launch.ts'

/** 「参数不被认」的 stderr 特征（2.x 对 `--pure` 报 `Unrecognized flag: --pure in command opencode acp`）。 */
export const UNRECOGNIZED_ARGS = /Unrecognized flag|unknown (?:option|argument|flag)|unexpected argument/iu

/** 脚本 shim 的指纹前缀：文件本身不随底层二进制变，拉起前要另做 `--version` 核对（F040-CODE-023）。 */
export const SCRIPT_SHIM = 'script:'

/**
 * 载体文件指纹（对 realpath 后的真实文件取 mtime + size + inode）；读不到为 undefined（退回只按时长复用）。
 * 真实文件是脚本（`#!` 开头，如包管理器的 shim）时带 {@link SCRIPT_SHIM} 前缀。
 */
export async function fingerprintOf(path: string): Promise<string | undefined> {
  try {
    const real = await realpath(path)
    const info = await stat(real)
    const head = await readFile(real).then(buffer => buffer.subarray(0, 2).toString('latin1'), () => '')
    return `${head === '#!' ? SCRIPT_SHIM : ''}${String(info.mtimeMs)}:${String(info.size)}:${String(info.ino)}`
  } catch {
    return undefined
  }
}

/** 2.x 的执行器级 `approvals_active`：隔离预检通过即成立（构造保证，Q-001）；每次会话另有会话 agent 闸。 */
export function v2Approvals(v2: V2Isolation): ApprovalsSummary {
  // F014 T017（FR-012）：2.x 没有规则表，不计算本机放行项。
  const surface = { injected: ['bash = ask', 'edit = ask', 'webfetch = ask', 'orkest_* = ask', 'task = deny'], note: '成员用 Orkest 私有配置目录，用户配置里有插件即判不可用（不加载用户插件）' }
  return { surface, active: true, reason: `OpenCode 2.x：已注入 bash / edit / webfetch / orkest_* = ask、task = deny（全局与 ${String(v2.injected.length)} 个 agent：${v2.injected.join('、')}）；插件与项目配置已排除，规则来源只剩用户配置文件、markdown agent 与注入，注入按 agent 名优先；每次会话核验全部 mode 已注入（会话 agent 闸）` }
}

/** 拉起前的失败判定：离线按探测分类（不支持的版本在检测时已判离线，F040 FR-001）；超出已验证上界只告警、照常拉起。 */
export function launchFailure(detection: CliDetection): ExecutorServiceError | undefined {
  if (detection.state === 'offline') {
    const failure = detectionFailure(detection)
    return new ExecutorServiceError({ code: failure?.class ?? 'protocol', message: failure?.message ?? detection.reason ?? 'opencode 离线' })
  }
  if (detection.path === undefined) return new ExecutorServiceError({ code: 'missing_binary', message: '探测结论为在线却没有 opencode 路径，拒绝启动' })
  return undefined
}

/**
 * F040 T031（B）：交付渲染提示时选定的宿主工具通道与本次拉起计划（2.x = 文本交接块，1.x = 工具）是否一致；
 * 不一致返回拒绝原因（调用方作废检测缓存、以 incompatible_version 结束、不拉起），一致或不带期望值返回 undefined。
 */
export function channelMismatch(expected: 'tool' | 'text_block' | undefined, major: number | undefined, version: string | undefined): string | undefined {
  const actual = major === 2 ? 'text_block' : 'tool'
  if (expected === undefined || expected === actual) return undefined
  return `宿主工具通道已变化（交付按 ${expected} 给了提示，OpenCode ${version ?? '?'} 是 ${actual}），已重新识别，请重新派工`
}
