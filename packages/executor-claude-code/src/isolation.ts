/**
 * 跨会话通信隔离（ADR-0012）。
 *
 * Claude Code 的 `-p` 进程默认登记到本机会话注册表并监听 Unix socket，本机任何其他 Claude 会话都能经
 * `SendMessage` 往成员上下文里投消息，成员也能 `ListAgents` 找到别的会话——验证独立性与派工归属由此被绕过。
 *
 * 实测（2.1.280）：`CLAUDE_CODE_HARBOR_KITE=0` 一个开关同时关掉入站 socket、发现与出站，子 agent 方向的
 * `SendMessage` 不受影响，故**只用环境变量、不禁用任何工具**。该变量是上游内部代号：开关生效时 `ListAgents`
 * 从 init 帧消失，据此在运行期核验，传漏、被覆盖或上游改名都会被当场发现，而不是静默恢复通道。
 */

/** 关闭跨会话通信的环境变量（上游未文档化，升级时按 ADR-0012 实测表复查）。 */
export const CROSS_SESSION_ISOLATION_ENV: Readonly<Record<string, string>> = Object.freeze({ CLAUDE_CODE_HARBOR_KITE: '0' })

/**
 * 禁用后台任务（BUG-20260929004 止血）：成员派后台子代理（Agent 工具 `run_in_background`）或把长命令转后台后会先交一个
 * `result`，Orkest 据此结算派工，之后 CLI 自开的轮次与子代理的审批都落不进 Room（审批挂起无人应答）。2.1.280 实测该开关
 * 让 Bash 与 Agent 工具的参数表都去掉 `run_in_background`（同步子代理不受影响）。上游开关名，升级时复查。
 * 「后台任务未回报时怎么算终态」的正式方案待定（见 BUG-20260929004）。
 */
export const NO_BACKGROUND_TASKS_ENV: Readonly<Record<string, string>> = Object.freeze({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' })

/**
 * 每条 Bash 从工作区起跑（F018 T005 实测，`spikes/approval-policy-probe/claude-cwd/README.md`）：设了它，上一条命令里的 `cd`
 * 不再带到下一条，审批摘要的 cwd 才能定为「工作区」（`cwd_source: 'per_command'`）。被顶掉时 CLI 不报错，cwd 静默跨调用保持，
 * 红线与规则按错误的目录解析路径——所以与 #14 的隔离项一起最后合并。同一条命令内部的 `cd` 不受影响（design §5.7）。
 */
export const MAINTAIN_WORKING_DIR_ENV: Readonly<Record<string, string>> = Object.freeze({ CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1' })

/** 每个 claude 进程强制带上、最后合并的环境（调用方 env 不得顶掉）。 */
export const MEMBER_PROCESS_ENV: Readonly<Record<string, string>> = Object.freeze({ ...CROSS_SESSION_ISOLATION_ENV, ...NO_BACKGROUND_TASKS_ENV, ...MAINTAIN_WORKING_DIR_ENV })

/** 开关生效的可观测信号：它出现在 init 帧里 = 隔离没有生效。 */
export const CROSS_SESSION_PROBE_TOOL = 'ListAgents'

/**
 * 合并 spawn 环境：隔离项**最后**合并，调用方给的任何 env 都不能把它顶掉（缺失时 CLI 不报错，通道静默恢复）。
 * @param layers - 依优先级从低到高的调用方环境。
 */
export function withCrossSessionIsolation(...layers: ReadonlyArray<Readonly<Record<string, string>> | undefined>): Record<string, string> {
  return Object.assign({}, ...layers, MEMBER_PROCESS_ENV) as Record<string, string>
}

/**
 * 核验 init 帧的工具清单：出现 {@link CROSS_SESSION_PROBE_TOOL}，或清单缺失 / 形状不符，返回违规说明；否则 undefined。
 * 缺清单按违规处理（fail closed）：实测的 init 帧总带 `tools`（ADR-0012 实测表、封闭形态 L7），缺了就核验不了，
 * 放行等于把「隔离是否生效」押在一个看不见的信号上。
 */
export function crossSessionBreach(reportedTools: unknown): string | undefined {
  if (!Array.isArray(reportedTools)) {
    return 'claude 跨会话通信隔离无法核验：init 帧没有工具清单（tools），按未隔离处理（见 ADR-0012）'
  }
  if (!reportedTools.some(t => String(t) === CROSS_SESSION_PROBE_TOOL)) return undefined
  return `claude 跨会话通信隔离未生效：init 帧出现 ${CROSS_SESSION_PROBE_TOOL}（环境变量缺失、被覆盖或上游开关已改名，见 ADR-0012）`
}
