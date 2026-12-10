/**
 * F013 T008（`FR-005`、`IR-003`；design §3 表、§5）—— 执行器共享层的行配置（Schemastery）。
 *
 * dsh 设置只能写 volatile 字段（`settings/src/index.ts:385-406`）：`idleRecycleMinutes`、`probeTimeoutMs` 标 volatile，在使用时现读
 * （空闲回收器每次扫描、探测注册表每次探测、运行时信息每次组装）。`runtimeId`（恒为 local）与兼容键 `takeoverOnBoot` 非 volatile，
 * 设置里不显示。未经 schema 的普通数值（测试与旧调用方）照样读得出。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

import { DEFAULT_PROBE_TIMEOUT_MS } from './adapter-registry.ts'
import { DEFAULT_IDLE_RECYCLE_MINUTES } from './idle-recycler.ts'

/** 行配置。 */
export interface Config {
  /** runtime id；v0.1 恒为 `local`。 */
  runtimeId?: string
  /**
   * **兼容键，已不再生效**（F003 T037 ⑤）：插件激活时一律对全部 OwnedSession（含 released）只 claim
   * 写所有权、不注册 agent；真正接管仍按需走 `takeover(sessionId)`。保留该键只为不让旧配置报错。
   */
  takeoverOnBoot?: boolean
  /** 等待单个执行器探测（`probe()` + `runtimeInfo()`）的上限，毫秒（F033 FR-016；缺省 20 秒）。超时只放弃等待、记未知。热生效。 */
  probeTimeoutMs?: Volatile<number | undefined> | number
  /**
   * F014 FR-014：成员进程空闲多少分钟后回收（只结束进程、保留会话，下次派给它时续接原会话）；缺省 15，`0` = 不回收。
   * 只回收能跨进程续接（`resume` 为 true）且提供回收动词的执行器。热生效（F013）。
   */
  idleRecycleMinutes?: Volatile<number | undefined> | number
}

export const Config = z.object({
  runtimeId: z.string().description('本机运行时 id（v0.1 恒为 local）'),
  takeoverOnBoot: z.boolean().description('兼容键，已不再生效'),
  probeTimeoutMs: z.natural().min(1).default(DEFAULT_PROBE_TIMEOUT_MS)
    .description('等待单个执行器探测的上限（毫秒）；超时只放弃等待、记「状态未知」。下一次探测生效')
    .volatile(),
  idleRecycleMinutes: z.natural().default(DEFAULT_IDLE_RECYCLE_MINUTES)
    .description('成员进程空闲多少分钟后回收（只结束进程、保留会话，下次派给它时续接）；0 = 不回收。下一次扫描（每分钟）生效')
    .volatile(),
}) as unknown as z<Config>

/** volatile 引用或普通值都读成值。 */
function read(v: Volatile<number | undefined> | number | undefined): number | undefined {
  return typeof v === 'object' && v !== null && typeof (v as { get?: unknown }).get === 'function' ? (v as Volatile<number | undefined>).get() : (v as number | undefined)
}

export function idleRecycleMinutesOf(config: Config): number {
  const v = read(config.idleRecycleMinutes)
  return v === undefined || !Number.isFinite(v) || v < 0 ? DEFAULT_IDLE_RECYCLE_MINUTES : v
}

export function probeTimeoutOf(config: Config): number {
  const v = read(config.probeTimeoutMs)
  return v === undefined || !Number.isFinite(v) || v <= 0 ? DEFAULT_PROBE_TIMEOUT_MS : v
}
