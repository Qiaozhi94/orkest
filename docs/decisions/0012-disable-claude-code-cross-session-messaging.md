# ADR-0012：Claude 成员禁用 Claude Code 跨会话通信

日期：2026-09-26
状态：Accepted
关联规格：`docs/orkest-prd.md` §4.5、§8（约束 3、4）；ADR-0008 §4；ADR-0009；ADR-0004

## 背景

Claude Code（本机实测版本 2.1.280）内置了**本机会话之间的点对点消息**：

- 每个 `claude` 进程启动时在 `~/.claude/sessions/<pid>.json` 登记自己（会话 ID、cwd、名字、
  状态、`messagingSocketPath`），并在 `/run/user/<uid>/cc-socks/<pid>.sock` 上监听 Unix socket；
- 模型侧有两个工具：`ListAgents` 读注册表列出可达会话，`SendMessage` 按名字或 `uds:<socket>`
  地址把消息投递到对方，对方把它当作新的一轮输入处理。`SendMessage` 同时也是给本会话子 agent
  续派、追加消息的工具。

**Orkest 用的 `claude -p` stream-json 形态同样会登记并监听**（实测：`entrypoint: sdk-cli`，
`messagingSocketPath` 有值，`ss -xlp` 可见监听）。这意味着 Room 里的 Claude 成员对本机任何其他
Claude 会话都是可见、可达的，反之亦然。由此破坏三条既有约束：

1. **验证独立性**（ADR-0008 §4、PRD §4.5）：验证模式的成员可以 `ListAgents` 找到实现者会话并
   直接对话；独立性靠上下文隔离保证，这条旁路让隔离失效，且事后无从察觉。
2. **所有执行必须归属某个 Dispatch**（PRD §8 约束 3）：成员之间、或用户的交互会话与成员之间
   的消息不经 Dispatch，成员因此做的工作没有派工归属。
3. **进入 agent 上下文的内容必须有可持久来源**（PRD §8 约束 4）：外部会话投递的消息直接进入
   成员上下文，Room 里没有任何记录。

### 实测（2026-09-26，Claude Code 2.1.280，`-p` stream-json，每组带不设开关的对照组）

开关来源：CLI 内部函数 `isCrossSessionMessagingEnabled()` 先读环境变量
`CLAUDE_CODE_HARBOR_KITE`，未设置时读远程特性开关 `tengu_harbor_kite`（默认开）。

| 项目 | 默认 | `CLAUDE_CODE_HARBOR_KITE=0` |
|---|---|---|
| 入站 socket | 监听 | **不监听**（`messagingSocketPath: null`） |
| `ListAgents` 工具 | 有 | **无** |
| `SendMessage` 工具 | 有 | 有 |
| `SendMessage` 按名字发给其他会话 | 投递成功 | **失败**：`No agent named '<name>' is reachable.` |
| `SendMessage` 按 `uds:<socket>` 直接发 | 投递成功 | **失败**：`Cross-session messaging is not available in this session.` |
| `SendMessage` 给本会话子 agent 续派 | 可用 | **可用**（`success: true`，`Resuming agent …`） |
| `Agent` 派子 agent | 可用 | 可用 |

注册表条目在设了开关后仍然写入（只是不可达），不构成通道。

## 决策

### 1. 只用环境变量关闭，保留 `SendMessage`

Orkest 拉起的**每一个** Claude 会话进程（Room 成员 `open()`、封闭执行 `openSealed()`，以及
`runtimeInfo` 的模型查询——它也是一个存活期间可被投递的 `-p` 会话）都注入
`CLAUDE_CODE_HARBOR_KITE=0`。入站、发现、出站三个方向由这一个开关同时关闭，子 agent 方向的
`SendMessage` 不受影响。该环境变量在 `executor-claude-code` 里落成一个导出常量，构建器与测试
读同一处。

### 2. 隔离项最后合并，不可被覆盖

当前 `open()` 的环境合并是 `{ ...options.env, ...input.env }`。隔离环境变量必须**最后**合并，
调用方传入的 `env` 不得覆盖它。理由同 ADR-0009 检视 E-03：配置缺失时 CLI 不报错，功能静默恢复。

### 3. 运行期核验：init 帧不得出现 `ListAgents`

`ListAgents` 在开关生效时消失，是开关生效的可观测信号。init 帧到达后核验 `tools` 不含
`ListAgents`，出现即判执行失败（复用封闭执行已有的 init 工具核验路径）。这同时兜住两种失效：
环境变量没传到位，以及上游改名导致开关失效。入站 socket 是否关闭**不在产品代码里核验**：那需要
解析 `~/.claude/sessions/` 的私有格式，违反「产品代码不解析 CLI 私有会话格式」（PRD §4.4）；
改由真实 CLI 冒烟测试覆盖（见后续行动）。

### 4. 按上游未文档化接口对待

`CLAUDE_CODE_HARBOR_KITE` 是内部代号，不是公开接口，随时可能改名或失效。按 ADR-0004：精确
锁定 CLI 版本；每次升级按上表重跑实测；官方提供有文档的开关后立即替换。若某次升级后开关失效
且没有替代，退回备选方案「`--disallowedTools SendMessage ListAgents`」作为临时止血。

### 5. v0.1 不把跨会话通信当作协作通道

成员之间的协作只走 Dispatch 与 `handoff`（ADR-0011）。若将来要利用这条通道，必须先把它纳入
Dispatch（每条消息对应一次派工、落 RoomMessage），另立 ADR。

## 备选方案

- **`--disallowedTools SendMessage ListAgents`**：只关出站，入站 socket 仍在监听，外部会话照样
  能往成员上下文里注入消息；同时让成员失去子 agent 续派能力。单独使用否决；作为开关失效时的
  临时止血保留（决策 4）。
- **两者叠加**：出站已被环境变量关闭，叠加 `--disallowedTools` 没有额外隔离收益，只多付子 agent
  续派的代价。否决。
- **在 `can_use_tool` 审批里按目标拦截 `SendMessage`**：需要 Orkest 区分目标是子 agent 还是其他
  会话，只能靠猜名字或解析私有注册表；而环境变量已在 CLI 内部完成这一区分。否决。
- **`--bare`**：不读 OAuth 登录态，已在 F005 封闭执行里否决过，理由相同。
- **隔离 `CLAUDE_CONFIG_DIR`**：要复制凭据，触发 token 轮换，会让用户本机登录失效（CLAUDE.md
  已知失效模式第 9 条）。否决。
- **反过来利用这条通道做成员间协作**：消息不可审计、不经派工、破坏验证独立性，与 Orkest 的核心
  价值（可复核的协作）正面冲突。v0.1 否决，见决策 5。

## 后果

- 正面：
  - 验证独立性与派工归属的约束对 Claude 成员重新成立；外部会话无法绕过 Room 干预成员。
  - 成员内部的子 agent 能力完整保留（派活与续派都可用）。
- 负面：
  - 依赖一个未文档化的环境变量，升级时可能静默失效；由决策 3 的运行期核验与冒烟测试兜住。
  - 用户在自己的交互会话里 `ListAgents` 时，仍会看到 Orkest 成员的注册条目（不可达）。
- 后续行动：
  1. `executor-claude-code`：新增隔离环境变量常量，接入 `open()` / `openSealed()`，调整环境合并
     顺序，单测锁定。
  2. init 帧工具核验扩展到普通成员会话（不得出现 `ListAgents`）。
  3. 真实 CLI 冒烟测试：成员进程无监听 socket，且 init 帧 `tools` 不含 `ListAgents`。
  4. `CLAUDE.md` 已知失效模式表新增一行（环境变量缺失或被覆盖时通道静默恢复）。
  5. ADR-0004 升级复查清单加入本实测表。

## 待确认问题

- [ ] Q-001：Codex、OpenCode、zcode 是否有同类的跨会话机制。本 ADR 只覆盖 Claude Code，
      其余执行器未调查。**OpenCode 一栏已查清（2026-09-26，F007 门前探针 P2）**：有同类通道——每个
      `opencode acp` 进程自带本机 HTTP 服务，不设口令时本机其它进程可无凭据读会话、配置并向成员投递；
      设 `OPENCODE_SERVER_PASSWORD` 后未授权请求一律 401。由 F007 FR-010（逐进程随机口令，最后合并，
      按值脱敏）封口，CLAUDE.md 静默失效第 15 条。口令挡无凭据直连，不挡同用户刻意读取进程环境
      （F007 门前探针 P10：成员 bash 子进程也能读到），威胁模型见 F007 spec FR-010。**OpenCode 一栏已落地（2026-09-27，
      F007 `feat/F007-opencode-acp-executor` 提交 0639ce3）**：`executor-opencode` 的 `withMemberIsolation` + 协议层按值脱敏，
      真实冒烟 `tests/smoke/opencode-isolation.test.ts` 验证 401 与覆盖。
      **zcode 一栏已查清（2026-09-26，F008 门前探针 Q2 + 运行时源码）**：
      有同类通道——运行时默认给模型注册 `ReadSessionContext`，免审批、不限工作区，按 `sess_*` 读取本机
      共享会话库（`~/.zcode/cli/db/db.sqlite`）里任意会话的历史（对照组实测读出另一会话内容）；另有
      `memoryEnabled` 的跨会话记忆注入与 `ZCODE_MESSAGE_ENABLED=1` 时启用的文件信箱。由 F008 FR-012 封口
      （逐轮 `toolDenylist:["ReadSessionContext"]` + `memoryEnabled=false` + `ZCODE_MESSAGE_ENABLED=0`，
      最后合并；deny 组实测读不到），CLAUDE.md 静默失效第 16 条；成员另用私有会话库（`ZCODE_SESSION_DB_PATH`，F008 门前探针 Q14），
      用户的桌面端与 CLI 看不到、也续写不了成员会话。Codex 仍未调查。
- [ ] Q-002：设了开关后，发往云端会话 / Remote Control 会话的投递是否同样被拦截。本次只实测了
      本机会话；CLI 代码显示云端 peer 的凭据准备同样受该开关控制，但未实测。

## 修订记录

### 1. 成员进程同时关闭用户层 Claude Code mods（2026-10-05，BUG-20261005003）

Claude Code 2.1.287 起 mods（CLI 进程内的钩子模块）默认开启，`-p` 下照常运行。实测（`spikes/claude-mods-probe/`，2.1.289，成员同款参数与环境）：mod 的 `tool.check` 放行时 `can_use_tool` 不到达 Orkest、工具直接执行；`tool.call` 在审批前运行、可代答；`prompt.submit` 可改写上下文；`$.prompt.submit` 让成员在派工之外自开一轮。它们破坏的正是本 ADR「背景」列出的三条约束，外加审批转交。

- **决策**：Orkest 拉起的每个 Claude 会话进程都关掉用户层 mods——成员与封闭形态用 `--settings '{"disableAllHooks":true}'`（`executor-claude-code` 的 `MODS_ISOLATION_FLAGS`，`extraArgs` 不得再带 `--settings`），模型查询进程用既有的 `--safe-mode`。用户层只有这一个开关；只关 mods、保留 hooks 的 `allowManagedModsOnly` 仅在托管设置可用。
- **代价**：用户自己的 settings hooks 不在成员里运行（用户 2026-10-05 接受）。
- **跨会话通道对 mods 同样关闭**：mod 的 `$.session.send` 走 SendMessage 同一投递，`CLAUDE_CODE_HARBOR_KITE=0` 下出站报 `Cross-session messaging is not available in this session.`、入站报找不到会话（spike P2 / P3，对照组 P1 可投递）。
- **无运行期信号**：开关生效时 init 帧 `plugins` 仍列出 mod（spike M2），决策 3 那样的 init 核验做不了，只能靠构建器的结构断言（`tests/mods-isolation.test.ts`）——CLAUDE.md 静默失效第 20 条。
- **已知项**：内置 mods（`cc-plugin-agents-md`、`cc-plugin-telemetry`、`cc-plugin-plugin-authoring`）不受任何用户层开关影响。`agents-md` 把工作区的 `AGENTS.md` 当项目指令加载，与 `CLAUDE.md` 同类，不另处理。
- **升级复查**（决策 4 的清单追加）：2.1.289 上 `HARBOR_KITE=0`、`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`、`disableAllHooks` 三项均已复测有效（BUG-20261005003「验证」）。

### 2. 严格档的 `permissions.ask` 与 `disableAllHooks` 合进同一个 `--settings`（2026-10-07，F018）

F018 审批策略的严格档要让成员的 Bash / Edit / Write / NotebookEdit / WebFetch 调用即使命中用户本机 `permissions.allow` 也来问 Orkest，注入方式是 `permissions.ask`。`--settings` 只能出现一次（修订 1），因此由 `executor-claude-code` 的同一个构建器（`memberSettingsFlags(tier)`）产出合并后的单个 JSON：非严格档原样是 `MODS_ISOLATION_FLAGS`，严格档为 `{"disableAllHooks":true,"permissions":{"ask":[…]}}`；封闭形态不变。

- **实测**（`spikes/approval-policy-probe/claude-codex/README.md`「C7」，2.1.280）：合并写法下用户 / 项目 hook 事件为 0（正对照有 3 条）、注入的 ask 仍压过用户 allow 的 `Bash(touch:*)`，`can_use_tool` 带 `decision_reason_type: "rule"`。
- **成员进程环境追加** `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1`，与决策 2 的隔离项一起最后合并：每条 Bash 从工作区起跑，审批摘要的 cwd 因此可信（`spikes/approval-policy-probe/claude-cwd/README.md` T005）。
- **守护**：`tests/mods-isolation.test.ts`（JSON 合法、`disableAllHooks` 恒在、严格档含 ask、`--settings` 只出现一次）、`tests/isolation.test.ts`（cwd 变量最后合并）；CLAUDE.md 静默失效第 20 条同步。

### 3. dsh 原生成员的隔离口径（2026-11-10，F041）

F041 的 dsh 原生成员是 Orkest 拉起的 dsh ACP 子进程（ADR-0009「修订记录（F041）」），与本 ADR 同一威胁：不经文件的通道让成员读到其它会话、
或在派工之外自开一轮。

- **决策**：成员只以私有 profile `orkest-member-<所属 profile>` 拉起，最后一个补丁是私有数据根补丁（成员会话不进日用会话库、日用进程看不到）；
  拉起前用与拉起相同的 argv 跑 `--dump-config`，启用行集合须与入库快照 `packages/executor-dsh-native/expected-rows.json` 完全相等（关掉子 agent /
  workflow / goal / plan-mode / 插件管理 / skill / 后台作业，acp 组合没有 `session-reference` 与定时任务行），安全相关行的配置值与期望一致，补丁与
  严格档 hook 文件 sha256 拉起前后不变；`<DSH_HOME>/settings.yaml` 未导入时不拉起；严格档运行期结果帧缺审批即报 `protocol`。
- **已知例外**（用户 2026-11-10 接受）：dsh 进程内的 `read` / `grep` / `glob` 不受沙箱约束，同一所属 profile 下的成员能读到彼此私有会话的投影
  缓存——与 Codex / Claude Code 成员能读到彼此会话文件同口径；本 ADR 防的是不经文件的通道。`<DSH_HOME>/AGENTS.md` 与项目 AGENTS.md 经
  `agent-instructions` 注入（与其它成员读项目指令同口径）。
- **守护**：CLAUDE.md 静默失效 #50；`executor-dsh-native` 的 `isolation.test.ts` / `structure.test.ts` 与真实 dsh 对抗冒烟
  `tests/smoke/dsh-native-isolation.test.ts`。

