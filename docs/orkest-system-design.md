# Orkest 系统设计

> 本文件拥有 Core 对象字段、关系、状态与持久化边界。当前是实现前的目标模型，最终字段以对应 Feature design 为准；不得把目标模型描述为已经交付。

## 1. 设计原则

1. Task、Project、Room、Dispatch 是 Orkest Core 的 canonical objects；Coordinator 是 Room 的协调功能，不是独立实体。
2. 执行器会话是执行事实；Core 只保存 typed reference 与业务快照。
3. 插件 facet 独立存储，不向 Task/Room 主记录无限加字段。
4. 一个状态只有一个写 owner；Projection 只读。
5. 跨 storage domain 与执行器的副作用使用幂等 operation + reconciliation，不假设全局事务。
6. 历史引用不依赖当前插件仍安装、当前配置仍存在或当前执行器会话仍可访问。
7. v0.1 不建 Space；只有一个隐式工作区，字段不预留。

## 2. 对象关系

```text
Project 0..N ── RepoRef 0..N（1 个可写主目录 + 0..N 只读参考仓库）
Task 0..N ── Project 0..1
         ├─ Room 1..N
         ├─ Dispatch 0..N
         ├─ OutputRef 0..N
         └─ AttentionItem 0..N（派生视图，不存储，§3.6）

Room ── Task 0..1（独立 Room 可转成任务）
     ├─ RoomParticipant 1..N（user、agent；Coordinator 不是参与者，ADR-0011）
     ├─ RoomMessage 0..N
     ├─ RoomRoutingPreference 0..N
     └─ Dispatch 0..N

Dispatch ── Dispatch 0..1（父派工）
         └─ ExecutionRef 0..N ── ExecutorSession（执行事实）

Runtime 1..N（v0.1：本机 1 个）── AdapterInstance 0..N ── AdapterSettings

Capability ── FacetEnvelope / Availability
```

创建 Task 时默认创建一个主 Room。独立 Room 转成任务只增加关系，不复制消息与执行历史。

## 3. Core 记录

### 3.1 Project 与代码仓

```text
Project
  id
  title
  description?
  state: active | archived
  created_at
  updated_at

RepoRef
  id
  project_id
  role: primary | reference     // 每个项目恰好一个 primary
  resolved_path                 // 解析软链、junction、worktree 后的真实路径
  display_name
  created_at
  updated_at
  removed_at?                   // 软删；历史派工仍能显示
```

提交身份读取执行机器的 git 配置，不另存。v0.1 不存读写范围：成员在主目录工作，参考仓只读是约定、不强制（用户 2026-11-05，F012）；`RepoAccess` 与派工级收紧随 F022 再定。

### 3.2 Task

```text
Task
  id
  key                     // 任务前缀 + 序号；改前缀时旧编号保留别名
  project_id?
  title?
  goal
  lifecycle: open | closed | archived
  work_state: idle | queued | active | waiting | blocked | failed
  priority
  pinned
  starred
  created_at
  updated_at
  closed_at?
  goal_revision?          // F011：当前目标版本，缺省 1；各版正文在 TaskGoal
  archived_from?          // F011：归档前的 lifecycle（open | closed），恢复时回到它
  archived_at?

TaskGoal                  // F011：目标版本，写入后不改；第 1 版缺省由 Task.goal 解读
  id                      // goalRevisionIdOf(task_id, revision)
  task_id
  revision
  goal
  set_at

Tag
  id
  name

TaskTag
  task_id
  tag_id
```

`lifecycle` 与 `work_state` 正交。插件不得向枚举追加值，而应贡献 facet，由 Projection 组合出“验证未收敛”等用户可见状态。标签只用于分类和筛选，不参与派工判断。

F011：改目标写新的 TaskGoal 版本；派工在交付开始时定版，装配引用 `kind = task` 带 `revision`，目标正文一律按版本读（「这次给了它什么」与 prompt 同一版）。关闭 / 归档 / 重新打开 / 恢复由 `lifecycle` 操作（`operations.kind = lifecycle`，阶段化、可续做）驱动；关闭与从 open 归档时作用域内在飞执行先停（先停再关），下属活跃 Room 一并结束（`end_reason = task_lifecycle`），回到 open 时只恢复这些 Room。关闭是 F004 采纳判定的决定性事件（只作用于尚无决定性事件的派工）。

### 3.3 Room

```text
Room
  id
  task_id?
  project_id?               // F053：只对新建的独立会话写（所选项目，写后不改）；只在没有有效任务时读（#58 `projectIdOfScope`）。
                            // 任务会话不写不读（F012 之前可能留有旧值）；转成任务时写进新任务的 project_id
  title
  state: active | ended
  coordinator_combo_ref?    // 为空时取全局默认
  created_at
  ended_at?
  end_reason?               // F011：user（用户结束，不可恢复）| task_lifecycle（随任务关闭 / 归档结束，任务回到 open 时恢复）
  linked_at?                // F011：独立 Room 转成任务的时刻（task_id 一经写入不再改变）
  archived_at?              // BUG-20261012008：归档时刻。只有 end_reason = user 的已结束 Room 可归档（随任务结束的跟任务走）；
                            // 只影响会话面默认列表，不改 state、不删任何记录；恢复即去掉。归档不是第三种 state

RoomParticipant
  id
  room_id
  kind: user | agent            // Coordinator 不再是参与者（ADR-0011）
  combo_ref?                // agent 的执行组合
  state: active | left
  joined_at
  left_at?

RoomMessage
  id
  room_id
  seq                       // Room 内单调递增
  author_participant_id
  body
  mentions[]                // 被 @ 的 participant id
  body_digest               // 用于指标与去重
  created_at

RoomRoutingPreference
  id
  room_id
  prefer_combo_refs[]
  avoid_combo_refs[]
  reason?
  expires_at?
```

- Room 不再有 `coordinator` 参与者（ADR-0011）：协调是 Core 的按需能力，不占成员位，界面上不出现在成员列表里。
- RoomMessage 是用户消息的正本；每次投递都对应一个 Dispatch，由 `Dispatch.source_message_id` 指回该消息。
- agent 回复的正本在执行器会话中；Room 只持久化摘要与 ExecutionRef，但时间线按引用只读投影完整 agent 输出。用户无需离开 Room 即可阅读全文、继续回复并比较成员结果；工具轨迹与底层协议细节可折叠或跳转。
- 路由偏好是 Coordinator 推荐的输入，不直接改变 @ 的语义。
- F011：Room 可以不属于任务（独立会话，经 `startRoom` 在首条消息时创建）；「转成任务」只写 Room 的 `task_id` 与 `linked_at`，**不回写**独立期派工、协调调用、工作区快照上的 `task_id` 快照。一切按任务取数与判范围都经 `effectiveTaskOf`（Room 现属任务）解析（静默失效清单 #38）。生命周期动作进行中，pending 的 `lifecycle` 操作即作用域闸（#40）。
- 生命周期事件（目标修改、关闭、重新打开、归档、恢复、会话结束 / 恢复、转成任务）写 `lifecycle_events`，按时间与消息、派工交错成时间线系统行。

### 3.4 Dispatch

```text
Dispatch
  id
  room_id
  task_id?
  parent_dispatch_id?
  origin: user | member_recommended | coordinator_recommended | coordinator_auto | automation
        | system_recommended | capability_recommended
                            // member_recommended：成员经 handoff 工具给出的建议（ADR-0011）
                            // F016 只追加：system_recommended =「验证」组合系统出边 / recordOutcome 落的推荐；
                            //   capability_recommended = 插件经 proposeForCapability 落的推荐。两者都不计入先手推荐率
  source_message_id?
  target_participant_id
  combo_snapshot            // adapter + 配置 + 模型 + 深度（派工时的不可变快照）
  mode?: discuss | plan | implement | verify | rework | research | execute
                            // execute：F016，只在「验证」组合的执行节点使用（冷启动锁定，不进采纳判定）
                            // F004 起：提交时写入；F003 历史派工缺省（显示「过渡规则」，不回填）
  mode_source?: default | user      // 默认规则（首派规划、其余实现）还是用户选的；改模式不算覆盖
  context_policy?           // 提交时写入：{ mode, mode_source, overridden, override?: { removed[], expanded }, direction? }
                            // overridden 只描述范围覆盖（收窄 / 扩大）；只有扩大让验证降为 degraded
  subject_dispatch_id?      // 仅验证：提交时指定的被验证派工（派工弹窗总是显式传入）
  paste_marks?              // 触发消息正文里经粘贴进入的区间 { start, end }[]（UTF-16 偏移），不存正文
  context_refs?             // 交付时写入：装配出的来源 { kind, id, role, delivery }[]；
                            // delivery ∈ rendered | in_session | omitted；只存 ref 不存正文
  context_sources           // F003 起的必填字段：本次下发（rendered）的来源 id，与 context_refs 同一次装配产出
  independence?             // 仅验证，交付时写入：{ verdict: independent | correlated | degraded, newSession,
                            //   newParticipant, sameCombo, expanded, subjectDispatchId }
  instruction
  recommendation?           // 成员建议或协调推荐的来源、理由、候选与排除原因（F005）：
                            //   { source: member | coordinator, suggestion_id? | coordinator_call_id?, action,
                            //     rule: member_handoff | arbitration_merge | coordinator, reason, candidates?, excluded?,
                            //     modified_from? }（modified_from = 修改后确认时原推荐的 { combo_ref, mode, instruction }）
  recommendation_outcome?: accepted_as_is | accepted_modified | rejected | expired
  confirmed_at?             // F005：推荐被确认（proposed → pending_start）的时刻；时间线的启动事实取它
  collab_meta_snapshot_id?  // F005：交付时挂给成员的协作元信息快照（内容寻址）；先进 handing_off intent 再落盘
  schedule_check?           // F005：排期到点检查的结果 { at, result: recovered | unreadable | postponed }
  postponed_from?           // F005：顺延前的 not_before（派生 schedule_postponed 的 source_key 用它）
  context_manual?: boolean  // **F004 起新增的可选辅助观察字段**，不参与北极星判定；
                            // 交付时按「粘贴标记 × 指纹命中本次渲染的来源」判定写入（F004 FR-007），不做事后推断；
                            // F003 历史记录缺省时显示「未采集」，不得回填或猜测
  adoption: pending | adopted | reworked | redirected   // 结果是否被采纳（派工采纳与自动化覆盖诊断）；
                            // 判定口径见 F004 FR-009（首个决定性事件，写回视为缓存，启动时补跑）；
                            // F016：验收通过上报（acceptance_reports）覆盖的派工判 adopted，粘滞（之后的不通过不撤销）
  track?: impl | test       // F016：由行为组合节点派生冻结（同一「实现」在「开发」是实现轨、在「验证」是测试轨）
  behavior_bound_instance_id?   // F016：「验证」实例绑定的开发实例
  cross_track_same_combo?   // F016：绑定开发实例里与本派工同执行组合的实现派工 id（只标注，不阻断）
  finding_brief?            // F016：随派工下发的 Finding 摘要 { ids, text }；交付时渲染为独立段（装配角色 finding_brief，不计入必需）
  node_outcome?             // F016：执行节点的具名结果 { outcome, source: evidence_check, check_ref, recorded_at }，只经 recordOutcome 写
  target_defaulted?: true   // F016：推荐目标由系统缺省选取
  state: proposed | pending_start | submitted | settled | failed | cancelled
  idempotency_key
  not_before?               // 排期到该时刻（额度恢复，取真实重置时间）。v0.1 = L0 到点提醒：
                            // 到点仍是 proposed，产生 Attention，用户确认后才 pending_start。
                            // 唯一状态转移表见 ADR-0011 修订记录第 1 条
  created_at
  submitted_at?
  settled_at?
  failure_code?             // F004 追加 Core 自有码 missing_source | unreadable_source | verify_session_reuse
                            // （交付前装配失败，经 assembly_failed 事件落盘）
                            // F037 追加 Core 自有码 delivery_unknown：交付窗口内崩溃、重启时读不出会话日志——可能已交给执行器。
                            // 按「可能已执行」对待：界面不称未交付、编号成员不离开、来源消息再给同一成员时带提醒；仍不算「上一次已交付」
                            // F016 追加 Core 自有码 track_violation（测试轨装配到实现轨来源）、policy_denied（插件 dispatch.policy 拒绝，
                            //   子码在 failure_detail）；均经 assembly_failed 以返回值结算（静默失效清单 #13 / #36）
```

**写入时点（F004）**：`mode` / `mode_source` / `context_policy` / `subject_dispatch_id` / `paste_marks` 在 `send`
随 `pending_start` 写入；`context_refs` / `independence` / `context_manual` 在交付时算出，先写进 `handing_off`
operation intent，再随 `submitted` 落盘，重启对账补写 `submitted` 时原样落这三项（CLAUDE.md 静默失效清单 #12）。
全部新增字段 optional，domain 不升版本号（静默失效清单 #2）。

**写入时点（F016，2026-10-09 回写）**：`track` / `behavior_bound_instance_id` 随实例归属在提交时冻结，`cross_track_same_combo`
与命令清单引用（`context_refs` 里 kind = `command_plan`）在交付时算出，都先写 `handing_off` intent 再随 `submitted` 落盘（#12 / #23）；
`finding_brief` 在 `pending_start` 之前已落（推荐时由插件经 `proposeForCapability` / `amendProposed` 写入，确认时可整条移除），交付只读它
渲染；`node_outcome` 只经 `recordOutcome` 写，先写结果再按「验证」组合出边落推荐，推荐未落时启动补发扫描按它补落。字段填法全表见
F016 `design.md` §3–§5。

**写入时点（F005，2026-09-25 回写）**：推荐派工经 `orkestDispatch` 的包内入口 `propose` 落 `proposed`（id 由
`H(origin, suggestion_id | coordinator_call_id)` 确定性派生，命中已有记录原样返回），`startProposed` 整条重写为
`pending_start` 并写 `recommendation_outcome` / `confirmed_at`，之后复用 F003 的启动窗口与交付；拒绝 / 过期整条重写为
`cancelled` + outcome + `settled_at`。`collab_meta_snapshot_id` 与本次预计可用的宿主工具在交付第 2 步（队列外）算出，
先写 `handing_off` intent，随 `submitted` 落盘（静默失效清单 #12）。字段填法全表见 F005 `design.md` §4。

- `proposed`：成员建议或协调推荐、等待用户确认（L0）；不改变任务列表状态、不算在飞。
- `pending_start`：可撤销的启动窗口；在此窗口内撤销不产生执行记录。
  **它同时是产品层首响的承载物**：`pending_start` 一旦写入就立即作为一行进入 Room 时间线（乐观 UI），
  因此产品层首响的目标是 p50 ≤ 1.5s，与执行器层首响（claude 冷启动实测 p50 3.3s）解耦——用户看到的
  第一个事实是「已受理、正在拉起」，而不是空白等待。这不是假进度：`pending_start` 是有撤销语义的真实状态。
- `submitted`：已交给执行器；此后才显示“已指派”。
- 确认时重新校验成员、执行组合与 policy；前提已变则拒绝并要求重新推荐。
- `combo_ref`、`executor_session_id` 与 `cold_start` 的**只读视图属于公开契约**，放在
  `orkest-contracts`：`dispatch.policy` 贡献点（Evidence 判定验证独立性）必须经该契约读取，
  不得 value-import `orkest-executor-shared`（架构纪律三）。
- 验证模式的约束是**换上下文**：`cold_start = true` + 新执行器会话 + 新 `RoomParticipant`；`combo_snapshot` 允许与实现派工相同，校验只拒绝复用同一个执行器会话（ADR-0008 §4）。
- 规划中的免接管交付率以委托为单位，见 [PRD §3.4](orkest-prd.md)。现有 Dispatch 采纳记录不足以还原委托。F065–F069 须提供可去重的委托标识、确认时的目标和验收约定、统计截止、派工关联、验收时间和对象版本、接管原因、取消与退回依据。证据无法核对时记未知，F017 不从消息数或任务关闭倒推成功。具体存储随立项设计。
- `recommendation_outcome`、`adoption` 与推荐的创建时间是指标的数据来源（PRD §3.4）：F005 的推荐诊断指标「先手推荐率」取「推荐创建时间早于用户就该 Task 的下一条消息」且 `recommendation_outcome = accepted_as_is` 的推荐占已处理推荐的比例——先手判定把推荐的 `created_at` 与该 Task 的 RoomMessage 时间线对照，两者都已持久化，无需新增字段；`context_manual` 降为辅助观察字段，不再参与北极星判定；自主推进占比取 `origin ∈ {coordinator_auto, automation}` 且 `adoption = adopted` 的派工占全部 `adopted` 派工的比例；分子分母都排除 `mode = discuss` 的派工（讨论不产生可采纳的结果，`adoption` 固定为 `pending`）——ADR-0011 后 Coordinator 不再是参与者，原先按「目标为 Coordinator」排除的口径改按模式排除。`adoption` 默认在结果未被改派或重做、任务继续推进时置为 `adopted`；安装 Evidence/Acceptance 时以验收结论为准。
- 因额度或登录失败未执行的派工以 `failure_code` 标记，不计入指标。

### 3.5 ExecutionRef

```text
ExecutionRef
  dispatch_id
  sequence
  executor_id               // 执行器插件
  runtime_id
  executor_session_id       // CLI 会话 / thread id，或 dsh session id
  observed_state: starting | running | waiting_approval | completed | failed | stopped | interrupted | unknown
  started_at?               // W2：调用执行器 start / continue 的时刻（执行器层首响的起点，3 秒启动窗口不计入）
  ended_at?
  last_observed_at
  first_visible_event_at?   // 执行器层首响（口径见 PRD §3.4：首个完整内容块）
  answer_digest?            // 最终回答的摘要指纹（不含正文），轮次完成时写入；PRD §3.4 必记数据
  cold_start: boolean
  context_provenance?: complete | incomplete   // 轮次结束时写入；v0.1 四个 CLI 执行器恒为 incomplete（F003 T039）
  rotated_from_session_id?  // 原会话不可续用、换新会话续派时记下旧会话 id（F003）
  host_tools_available?     // F005：本次执行可用的宿主工具（如 handoff）。交付时按期望值写入（新建会话 = 服务级登记；
                            //   续用 = 进程的 hostToolsOf，Codex resume 为空时继承创建该会话的执行），之后由事件
                            //   raw{orkest/host-tools} 改写为实际值；F005 之前的执行缺省（= 未知，不回填）
  host_tools_unavailable_reason?: session_predates | cli_rejected | stub_unavailable   # stub_unavailable：2026-09-26 F007 IR-005 追加
```

**F003 定下的取舍（2026-09-24 回写）**：

- 一个 ExecutionRef = 一次派工的**一轮**，轮次结束即落终态。**不用 `idle`**：「会话空闲」是会话层概念，由「该成员没有非终态 Dispatch」表达；**不用 `turn_ref`**：轮次只按 `user/message.source.rpcId = execution_id` 定位（静默失效清单 #10），再存一份轮次引用等于第二份真相。
- 新增 `interrupted`：重启后接管、锚点轮次被补闭合或没有 `turn/end`（重启不会让在飞轮次继续跑下去）；与执行器失败分类是不同的码。
- **在飞** = 成员存在以它为目标的非终态 Dispatch（`pending_start` / `submitted`），不看 ExecutionRef 观测值——放弃 `unknown` 后成员立即可被重新派工。

**终态映射表**（ExecutionRef → Dispatch 的唯一映射，staleness 与停止结算共用；原文见 F003 spec §5）：

| ExecutionRef | Dispatch `state` | `failure_code` | Room 呈现 |
|---|---|---|---|
| `completed` | `settled` | — | 完整回答 |
| `stopped`（用户主动停止） | `settled` | — | 已停止 + 已产出部分 |
| `failed` | `failed` | 执行器失败分类 | typed failure |
| `interrupted` | `failed` | `interrupted` | 本轮中断，未留下完整回答 |
| 被补闭合 / 无 `turn/end`，但已有 `stop` operation | `settled`（ExecutionRef 记 `stopped`） | — | 已停止：主动停止的意图优先于重启造成的中断 |
| `unknown` | 保持 `submitted`（非终态） | — | 状态未知 + 重新探测 / 放弃 |
| `unknown` + 用户放弃 | `failed` | `unreachable` | 已放弃；ExecutionRef 保持 `unknown`，不伪造结论 |

`adoption` 在以上各行都保持 `pending`（自动判定归 F004）。

`observed_state` 是 Core 的只读观测缓存，不是执行真相。停止、追加消息、审批等动作必须回到执行器，并根据返回与事件更新观测值。每个 agent 成员首次被派工时创建执行器会话，之后续派复用。

**staleness 规则（必须实现，否则会留下幽灵状态）**：执行事实在 CLI 自己的会话里，而
`domain/changed` 只在进程内；dsh 关闭而 CLI 仍在跑（或反之）时，未经处理的 `running` 会一直挂着。
规则：`last_observed_at` 超过阈值且该执行器会话不可达时，`observed_state` 进入 **`unknown`**
（不是 `failed`——两者的恢复动作与证据含义不同），UI 显示「状态未知」并给「重新探测」入口；只有探测
得到明确结论才落到终态。**阈值 60 秒**（F003 DQ-002），可达性由执行器服务的 `sessionAlive(sessionId)`
回答（只读、无副作用，不拿会抢所有权的 `takeover()` 失败来推断）；与停止结算共用上面的终态映射表。

**会话所有权不变量**：Orkest 通过持有写句柄 + 注册 agent 接管执行器会话（ADR-0009 修订记录
D-02 / D-06）。**Orkest 未就绪时（插件降级、加载失败、能力 blocked），该会话一律只读**——不 claim
写句柄、不允许发消息，并在 UI 说明原因。禁止让 dsh 原生 `ReactLoopAgent` 在 Orkest 缺位时接管并继续
驱动：那会产生不归属任何 Dispatch 的执行事实，直接违反「所有执行都必须归属某个 Dispatch」。F041 的 dsh 原生成员不属于本条禁止的情形：它是 Orkest 经 `ctx.subprocess` 拉起的私有 profile ACP 子进程，驱动的是它自己私有数据根里的会话，Orkest 的镜像会话照常归 `executor-shared` 所有（ADR-0009「修订记录（F041）」）。

**当前覆盖边界（F003 文档检视，2026-09-23 用户裁决；F036 T011 回写，2026-10-08）**：让 stock resume 明确失败的唯一机制是写所有权。执行器插件**已加载**时，它对全部 OwnedSession（含 `released` 的历史会话）只 claim 写所有权、不注册 agent（F003 T037，F003 文档检视 Round 2 裁决记录 #1）；F036 起 dsh 的 `webserver` 行经启动门控 `orkestStartupGate` 等这轮启动 claim **结算**（首轮加冲突重试）之后才监听（`packages/executor-shared/startup-gate.patch.yml`，F036 `design.md` §5），所以 stock resume 被拒的起点是**门控打开之后、Web 监听之前**：开着的页面重连只能落在 claim 之后，查询成员会话时自带恢复得到 `session/writer-held`，本不变量成立（能力降级或 blocked 时亦然）。F036 之前 Web 先于 claim 监听，页面重连可在 claim 循环中抢走写句柄（BUG-20261007007）。门控的**放行路径**（均留日志，此时回到 F036 之前的竞态，失败由成员卡的「会话未接管」提示呈现，F036 FR-002）：① 执行器共享层的行不存在或停用——门控**直接放行**，没有写句柄持有者，本不变量**不成立**（原「执行器插件未加载」的情形，仍是 F003 残余风险，F003 `design.md` §9 第 4 条），另立 Feature 前不得对外宣称该情形只读；② 实例锁服务的行不存在或停用——直接放行（无锁服务时 claim 要等 `appReady`，而 `appReady` 要等 Web，等即死锁）；③ 读不到 loader 配置树——放行；④ 启动 claim 150 秒内未结算——超时放行；⑤ 执行器共享层在本进程内重启后的那一轮 claim 不再门控（门一经打开保持打开）。执行器插件**激活失败**（`apply` 抛错）时门控随之结算放行，同 ①。

**上下文压缩的事实记录**（PRD §4.4.7）：压缩发生在承载会话的执行器内部，可观测性按执行器分档——
dsh 原生承载时订阅上游 `compaction/start` / `compaction/end` 事件（session 事件 kind 为 `compacted`）
落「压缩发生过」；Codex / Claude Code 等 CLI 承载时若 adapter 无法映射，则记录
`context_provenance = incomplete`。不变量因此定为**「必须能区分『已记录压缩』与『无法观测』」**，
而不是「必须记录压缩」——后者在 CLI 侧不可执行。

### 3.6 Activity、Attention 与 Output

```text
TaskActivity（投影，不单独存储）
  task_id
  source_key
  kind
  occurred_at
  summary
  source_ref

AttentionItem（派生视图，不存储——F005 回写，DOC-038）
  code                      // F003：waiting_approval | unknown | failed；F005：recommendation_pending | schedule_due |
                            //   schedule_postponed | member_done_no_suggestion | member_done_nothing_next |
                            //   suggestions_conflict | coordinator_failed | coordinator_nothing_next
  source_key                // 稳定去重键（如 rec:<dispatch>、done:<dispatch | group>、due:<dispatch>:<not_before>）
  at                        // 事实时间
  room_id
  task_id?
  ref: { kind: dispatch | coordinator_call, id }   // 可跳转的对象
  summary

OutputRef
  id                        // H(target_ref)：同一引用重复创建即同一条（F015）
  task_id
  room_id?
  dispatch_id?
  execution_id?             // F015
  kind                      // 登记过该 output.kind 的能力才能创建
  target_ref                // 持久引用，必须带 @<rev>（纪律四）
  title
  owner_capability          // F015：Core 判定的写入能力
  created_at
```

**Attention 是派生的**（F005 回写）：F003 从未实现 AttentionItem 表与 AttentionService，它的「需要介入」由投影从派工 /
执行事实现算；F005 沿用同一做法，由 `core-domain` 的 `attentionItems` 按 F005 `design.md` §4 派生规则表从持久字段现算——
重启前后一致、同一 `(对象, source_key)` 至多一条、不补发；v0.1 不提供单条忽略，提醒在作用域推进（同范围有更晚的提交、
Task 不再 open、Room 结束）或事实改变时自然消失。排序：F003 三类在前，再按 schedule_due > recommendation_pending >
suggestions_conflict > coordinator_failed > member_done_no_suggestion > member_done_nothing_next > coordinator_nothing_next >
schedule_postponed。`member_done_*` 只对 F005 起交付的派工（执行带 `host_tools_available`）派生，历史派工不回填。

**F005 的四张新表**（`orkest-core` domain，均为新表，不需要迁移）：`handoff_suggestions`（每次 `handoff` 调用一条，
id = `H(execution_id, call_seq)`，verdict ∈ accepted | rejected | superseded | lapsed，原始入参原样留下）、`combo_tiers`
（键 = `H(combo_ref)`，source ∈ auto | import | user）、`collab_meta_snapshots`（内容寻址、不可变，封闭字段集合）、
`coordinator_calls`（每次协调调用一条，id = `H(room_id, trigger_key)`，先写 `pending`，重启残留落 `failed(interrupted)`）。
字段全表见 F005 `design.md` §3。

`source_key` 必须稳定且唯一，用于重复事件、重连与插件重放去重。TaskActivity 由 RoomMessage、Dispatch、ExecutionRef 与插件 projector 推导。OutputRef 只是引用；Artifact 插件可以为它增加 immutable revision。

**F015 的三张新表**（`orkest-core` domain，均为新表）：`workspace_snapshots`（主键 `execution_id`，派工前后的只读快照行：状态
pending_before | before_ok | ok | late | failed | not_delivered | skipped_not_git、前后树 id、窗口起点、交付件结算结果）、`outputs`
（OutputRef，见上）、`facets`（FacetEnvelope，见 §5.2）；`handoff_suggestions` 追加可选 `declared_outputs`（该次调用声明的交付件）。
字段全表见 F015 `design.md` §3。快照对象不在 storage domain，在 `<DSH_HOME>/orkest/workspace-snapshots/<repo_key>/objects`（经 alternates
借读用户仓库对象，用户 `.git` 不多任何文件或 ref）。

**活动事实的推导来源**（F003 `TR-001`，2026-09-24 回写）——Core 自己的活动事实都从一条 canonical 记录推导，不单独存储：

| 活动 | 推导来源 | `source_key` |
|---|---|---|
| 用户消息 | `messages` | `msg:<message_id>` |
| 派工进入 `pending_start` / `submitted` / 终态 | `dispatches` 的 `state` 与 `created_at` / `submitted_at` / `settled_at` | `dispatch:<dispatch_id>:<state>` |
| 执行落到终态或 `unknown` | `executions` 的 `observed_state` 与 `ended_at` / `last_observed_at` | `exec:<execution_id>:<state>` |
| 审批决定、引导（每个目标一条）、停止请求、对账结论 | `operations`（`approval` / `steer` / `stop` / `reconcile`）的 settlement | `op:<operation_id>` |
| 已送达的引导事后被执行器拒收（F007-CODE-020，2026-09-27） | `steer` operation 的 optional `delivery_revoked_at` / `delivery_revoked_reason`（`outcome` 不改写；续派上下文不再把该消息算作会话已看过） | `op:<operation_id>:revoked` |
| 推荐（F005）：落下 / 取消；确认后的启动事实取 `confirmed_at` | 推荐派工的 `created_at` / `settled_at` / `confirmed_at`；`proposed` 与从 `proposed` 取消的不做成员缺失判定 | `dispatch:<dispatch_id>:proposed` 等 |

执行中间态（`running` ↔ `waiting_approval` 的往返）不产生持久活动事实。按此推导的事实足以重建任务列表与 Room 时间线（`TR-003`），不依赖插件；来源缺失时事实带 `missing[]`（悬挂引用），界面照实标出。

**完整回答是只读投影**：Room 展示的最终回答由 `orkestProjection.executionAnswer(execution_id)` 从执行器会话日志按锚点轮次读出（`complete` / `stopped` + 部分 / `failed` + 部分 / `interrupted` / `in_progress` / `unavailable`），正文**不复制进 Core storage**，Core 只存 `answer_digest`；日志不可达时返回 typed `unavailable`，不拿摘要冒充正文。

## 4. 执行器与运行时

### 4.1 执行器注册

```text
ExecutorDescriptor
  id
  owner_package
  protocol_family: codex_app_server | claude_stream_json | dsh_native | acp | zcode_app_server
                            // v0.1 五个执行器：codex / claude-code / opencode(acp) /
                            // zcode(zcode_app_server)，R-001 实测确认；dsh-native(dsh_native，
                            // F041：Core 内置，dsh ACP 子进程、协议层复用 executor-acp)
  capabilities: {
    resume, stream_events, approvals, approvals_active, per_turn_model, per_turn_effort,
    structured_output, queue_followup, steer_followup, stop, rate_limits
  }
```

能力声明是候选；Core 在运行时实际探测到的能力为准，不一致时以探测结果为准并在运行时页标出。

`approvals` 与 `approvals_active` 必须**分开两位**（R-001 §6.5）：前者是「协议支持审批转交」，
后者是**运行时探测到的「本机当前是否真的会产生审批请求」**。三个执行器各有一条让审批静默失效的路径
——claude 缺 `--permission-prompt-tool stdio`、opencode 本机没有 permission 配置、zcode 的低风险工具
直接放行——只声明 `approvals` 会让「审批已转交」成为假阳性。`approvals_active` 为 false 时，运行时 ·
adapter 页必须显式说明原因与生效中的放行规则。

### 4.2 运行时与 adapter

```text
Runtime
  id
  hostname
  kind: local | remote       // v0.1 只有 local
  state: online | offline
  last_seen_at

AdapterInstance
  id
  runtime_id
  executor_id
  cli_path
  cli_version
  auth: { mode: cli_login | api_key, state: signed_in | signed_out | unknown }
  rate_limits?              // 例如 5h 41% · 周 62%
  available_models[]
  observed_at

AdapterSettings
  adapter_instance_id
  followup_steer_enabled         // v0.1 只有“引导”；“排队”两个 CLI 都无原生支持，置灰
  api_key_ref?              // 指向凭据存储，不在记录中保存明文
  extra_env?
```

执行组合 = adapter + 配置 + 模型 + 思考深度；执行位置记在 `runtime_id`，不进组合名。配置改动从下一次派工起生效；删除配置后，历史执行记录保留当时的组合名。

运行中追加消息**没有 queue / steer 二选一开关**：`ExecutorDescriptor.capabilities` 的 `queue_followup` 与 `steer_followup` 分别置位，v0.1 四个 adapter 的 `queue_followup` 全是 false（UI 置灰并说明）；排队语义将来落在 Dispatch 层，不在 adapter 层（ADR-0009 §5）。

v0.1 四个执行器的实测能力位差异（R-001 §6.1 / §6.2、F001 实测）：codex / claude / opencode 的
`steer_followup` 与 `stop` 成立；**zcode 的 `steer_followup`、`queue_followup`、`stop` 三位全是 false**
——`session/stop` 不生效、运行中追加被静默丢弃，缺口在上游运行时内部。因此 `AdapterSettings` 的
`followup_steer_enabled` 对 zcode 实例不可用，运行时 · adapter 页与派工界面都要置灰并说明。

## 5. Capability 与 Facet

### 5.1 注册

```text
CapabilityDescriptor
  id
  version
  owner_package
  contract_version
  requires[]
  optional[]
  contributions[]
```

Core 根据插件注册上下文确定 owner；插件不能通过 payload 自报或扩大 owner identity。

落地（F009）：代码类型名为 `PluginCapabilityDescriptor`（`@qiaozhi/orkest-contracts`，与执行器能力位 `CapabilityId` 区分）；
`contributions[]` 逐项为 `{ name, kind, required }`。owner 判定：`orkestCapabilities.register` 用 Core 持有的 loader
实例 `locate(调用方 fiber)` 取条目 id、再按 id 取条目比对 `options.name` 与 `owner_package`，不符返回 `owner_mismatch`；
id 与 owner 绑定：目录内的 id 只收目录项 `package` 的登记（否则 `owner_mismatch`），已由另一个 owner 登记的 id 返回
`already_registered`（不覆盖），同一 owner 重复登记为替换、旧句柄失效（F009 代码检视 CODE-003）；
登记写在调用方 ctx 的 `effect` 里，插件 dispose 时自动撤销；插件经登记句柄 `reportContribution(name, result)` 上报自己某项贡献的注册结果。

### 5.2 Facet envelope

```text
FacetEnvelope
  id                        // H(owner_capability, subject_kind, subject_id, facet_kind)（F015）
  owner_capability          // Core 判定，不信任自报
  subject_kind: task | room | dispatch | output
  subject_id
  facet_kind                // 须是该能力声明过的 task.facet 贡献名
  schema_version
  state_ref
  summary?                  // F015：能力不可用时 Core 仍能显示的短文案（如「产出 3」）
  updated_at
```

Facet 正文存于 capability 自己的 storage domain。Core 只保存或投影 envelope/ref，不理解插件内部结构。

第二个使用方（F016）：Evidence 写任务级 facet `evidence.progress`（`subject_kind: task`），`summary` 为「验收 N/M 已独立验证[ · K 项待确认]」，按任务防抖重算；
能力不可用时概览照常显示该 summary 并标「能力当前不可用」。

### 5.3 Availability

```text
CapabilityAvailability
  capability_id
  state: absent | available | degraded | blocked | failed | incompatible
  reason_code?
  observed_at
```

历史 FacetEnvelope 在能力 absent/failed 时仍保留。UI 显示“能力当前不可用”，而不是空白或删除数据。

唯一写 owner 是 `orkestCapabilities`，判定来源如下：

| 状态 | 判定来源 |
|---|---|
| `absent` | 未安装，或已卸载 |
| `incompatible` | 注册时 `contract_version` 与 Core 不兼容；不进入后续状态 |
| `blocked` | 必需依赖缺失，或必需贡献注册失败 |
| `degraded` | 必需贡献正常，但有可选贡献注册失败或运行中报错 |
| `failed` | 运行中出现使能力整体不可用的错误（例如插件 fiber 崩溃） |
| `available` | 必需与可选贡献全部正常 |

```text
absent ──安装──▶ incompatible（终止，需升级）
absent ──安装──▶ blocked ⇄ available ⇄ degraded
available / degraded ──运行错误──▶ failed ──重启或重载──▶ 重新判定
任一状态 ──卸载──▶ absent（历史 facet 保留）
```

落地（F009）：`orkestCapabilities` 以「插件登记 × loader 宿主事实」现算，不落盘（F009 design §4）。判定顺序（第一条命中即返回，**只有显式条件给出 `available`，兜底为 `blocked`**）：

| # | 条件 | 结果（`reason_code`） |
|---|---|---|
| 1 | 没有包名精确匹配的 loader 条目 | `absent`（`not_installed`） |
| 2 | 精确匹配多于一条 | `blocked`（`duplicate_entry`） |
| 3 | 条目停用 | `blocked`（`disabled`） |
| 4 / 5 | 启用、没有 fiber：import 在途或上游正在 dispose（`update` 重启插件）/ 都不是 | `blocked`（`transitioning`）/ `failed`（`load_failed`） |
| 6 | fiber FAILED | `failed`（`load_failed`） |
| 7 | fiber PENDING | `blocked`（`waiting_dependency`，detail = 缺失服务名） |
| 8 | fiber LOADING / UNLOADING / DISPOSED | `blocked`（`transitioning`） |
| 9 | ACTIVE、未登记 | `blocked`（`not_registered`） |
| 10 | 已登记、契约版本不符 | `incompatible`（`contract_mismatch`） |
| 11 | 已登记、必需贡献失败 | `blocked`（`required_contribution_failed`） |
| 12 | 已登记、契约一致、无必需贡献失败 | 可选贡献失败 → `degraded`（`optional_contribution_failed`）；否则 `available` |
| 13 | 其余（未映射的宿主状态） | `blocked`（`transitioning`） |

页面内另叠两条规则（Core UI，不回写服务端）：`available` / `degraded` 但 `task.view` 里没有该视图 key → `blocked`（`view_missing`）；
插件组件渲染抛错 → `failed`（`render_failed`）——以上游对该 keyed 条目的**退位**为准（`entries` 有、`entriesOfSlot` 无，
不可撤销），「恢复」= 重新加载页面（F009 代码检视 CODE-001）。服务接口：`register(descriptor)`、`availability(id)`、`list()`；浏览器侧经 Remote
`orkestCapabilities/list` 只读取数。原因码闭集合见 `@qiaozhi/orkest-contracts` 的 `PLUGIN_CAPABILITY_REASONS`。

## 6. 状态与投影

### 6.1 Canonical writes

- `TaskService` 唯一写 Task、Tag 关系；
- `ProjectService` 唯一写 Project、RepoRef（`Task.project_id` 仍由 `TaskService` 写；例外：独立会话转成任务时，新任务连同 `project_id` 由 `room-lifecycle.ts` 的转换阶段写入，与 F043 的 `scratch_path` 随迁同一次写，F053 FR-003）；
- `RoomService` 唯一写 Room、RoomParticipant、RoomMessage、RoomRoutingPreference；
- `DispatchService`（`orkestDispatch`）唯一写 Dispatch（含 `proposed` 推荐派工）、ExecutionRef；
- `orkestCoordinator`（F005）唯一写 HandoffSuggestion、ComboTier、CollabMetaSnapshot、CoordinatorCall；它决定「要不要落一条推荐、
  落什么」，经 `orkestDispatch` 的包内入口 `propose` / `startProposed` 写 Dispatch，不直接写；Room 的协调载体覆盖经 RoomService 的
  RoomWriter 写；
- `orkestWorkspace`（F015）唯一写 WorkspaceSnapshot（快照行与交付件结算结果）；声明本身（`HandoffSuggestion.declared_outputs`）随 `handoff`
  受理由 `orkestCoordinator` 写，不写 ExecutionRef；
- `orkestOutputs` / `orkestFacets`（F015）唯一写 OutputRef / FacetEnvelope，写入者为登记了对应贡献的能力，由 Core 经 `orkestCapabilities` 判定；
- AttentionItem **没有写 owner**：它是派生视图（§3.6）；
- `RuntimeService` 唯一写 Runtime、AdapterInstance、AdapterSettings；
- capability 只能写自己的 domain，并通过注册的 projector/action 与 Core 协作。

### 6.2 Projection

```text
Core facts
+ 执行器会话观测
+ 可用的 capability envelopes
= 用户可见投影
```

任务状态至少能区分：刚创建、排队、执行中、等待指派、等待权限、验证未收敛、执行失败、已中断、已取消、已完成、已归档。所有可执行动作必须携带 canonical owner，不由 Projection 直接写状态。

## 7. 关键流程

### 7.1 发送消息

```text
1. 写 RoomMessage（幂等键：客户端消息 id）
2. 有 @：为每个被 @ 的成员创建 Dispatch（origin = user，mode 由用户选择或取默认）；
         该成员首次被派工时启动其执行器会话
   无 @：v0.1 显式拒绝并说明（ADR-0011 §7；没有常驻协调者兜底，不猜测目标）
3. 成员完成一轮时若调用了 `handoff` 工具 → 校验 → 新 Dispatch(origin = member_recommended,
   parent = 第 2 步的 Dispatch, state = proposed) → Attention“等待确认派工”；
   未调用 → Attention“<成员> 已完成，等你决定下一步”
4. 建议冲突 / 用户询问下一步 / 额度不足 → 按需调用协调者 → 其推荐同样经校验后落
   Dispatch(origin = coordinator_recommended, state = proposed)
5. 用户确认 → pending_start → submitted；带 `not_before` 的派工**到点仍是 `proposed`**，
   只产生 Attention 提示确认，用户点「提交」才进 pending_start（L0；ADR-0011 修订记录第 1 条
   给出取消 / 顺延 / 过期 / 重启四种分支的唯一状态转移表）
```

### 7.2 派工执行

```text
1. 写 Dispatch(submitted) + operation id
2. 按 mode 组装上下文（全部来源有 typed ref）
3. 成员已有执行器会话 → 续派；否则创建会话（验证模式强制新会话）
4. 写 ExecutionRef，订阅消息流，更新 observed_state 与 Room 摘要
5. 审批请求 → AttentionItem“等待权限”
6. 重启时按 executor_session_id 对账 pending Dispatch 与运行中的 ExecutionRef
```

### 7.3 运行中追加消息与停止

- 追加消息：v0.1 只有引导（`steer_followup`）；`queue_followup` 两个 adapter 都为 false，UI 置灰并说明（ADR-0009 §5）。
- 停止：调用执行器停止当前轮，ExecutionRef 进入 `stopped`，Dispatch 结算。

### 7.4 删除与缺失

- Room/Task 归档不删除执行器会话；
- 执行器会话缺失时，ExecutionRef/Room 显示 unavailable，不删除历史引用；
- capability 卸载不删除 FacetEnvelope；
- Core 卸载后的数据保留/清理策略由单独 Feature 定义。

## 8. 存储边界

```text
orkest-core        Project / Task / Room / RoomMessage / Dispatch / ExecutionRef / Operation / Idempotency
                    + F005：HandoffSuggestion / ComboTier / CollabMetaSnapshot / CoordinatorCall（Attention 派生，不存储）
                    + F015：WorkspaceSnapshot / OutputRef / FacetEnvelope
                    + F016：AcceptanceReport（插件经 reportAcceptance 上报的验收结论，只追加；采纳判定的输入）
orkest-runtime     Runtime / AdapterInstance / AdapterSettings（由 orkest-core-service 的 RuntimeService 拥有）
orkest-executor-*  执行器会话记录（取决于 ADR-0009 §3 的呈现路径）
orkest-artifact    Artifact / Revision（F015；revision 内容存 dsh attachments）；Consumption 随首个消费者 F016 / F021 落地
orkest-evidence    Claim / ClaimRevision / Argument / Evidence links / ClaimProposal / Finding / FindingEvent / CommandCheck / Acceptance / SeenMark
                    （F016；字段见 F016 design §3「插件 domain `orkest-evidence`」，domain 进 check:storage-optional 快照）
```

插件的**用户配置**不进上述 storage domain，而是写在插件自己的 Cordis `Config` 里，由 profile 承载（当前 profile 的
`cordis.patch.yml` 本行 `config:`，经上游配置编辑器写入前校验；需要热生效的字段标 `.volatile()`，运行中经
`loader/volatile-update` 生效、每次操作开始时 `.get()`）。dsh 0.1.6 的 settings 用户层（namespace `orkest-core`）随 F035
升级到 0.2.1 废止，见 ADR-0010 修订记录第 13 条。配置与 storage domain 是两套体系：前者是用户可编辑的配置，后者是插件自有数据，
不得互相写入（ADR-0010 决策 7）。

跨 domain 引用使用 branded string ref，不使用跨插件内部对象引用。每个 ref resolver 必须区分：不存在、能力未安装、越权、版本不兼容和数据损坏。API key 等凭据不写入以上 domain 的明文字段。

## 9. Migration 与兼容

项目尚未发布持久数据（初始化空壳包已删除，见 C-02），首个实现不需要兼容既有 package。首个 schema 一旦发布：

0. **新增字段一律 optional**——这是上游语义决定的硬约束，不是风格偏好：`storage-domain` 的
   `compatibleVersions` **只筛选版本戳、不做迁移**（`storage-json/src/format.ts:parseRecord`），
   旧戳记录按原样读回后仍要过**当前**的 Zod schema，校验失败则被 `invalidRecords: 'backup-and-skip'`
   跳过，等于历史数据静默消失。因此升版本号保证不了可读性，字段 optional 才能。
1. 已发布 migration 不修改，只新增；
2. Core ID、执行引用、时间和 source ref 不重写；
3. 无法无损迁移时保留 typed legacy/unknown，不按当前配置猜历史；
4. Capability 与执行器升级必须声明 schema/contract version；
5. `@qiaozhi/orkest-full` 的包版本不等于各插件的 schema version。

## 10. 待实现验证

- 执行过程呈现路径（ADR-0009 §3 已定稿为路径①）与重启后的会话接管（ADR-0009 修订记录 D-02 / D-06，由 F001 T037 实测）；
- 真实 CLI：启动、流式、续接、停止、引导（排队不适用）、审批、恢复；
- Task + 主 Room 的幂等创建与对账；
- Dispatch 重复提交幂等与启动窗口撤销；
- Coordinator 决策校验与“前提已变”拒绝；
- 验证模式的冷启动、新会话与新参与者约束（组合可相同）；
- capability absent/degraded/failed 的 UI 与历史读取；
- 重启后 Projection 可从 Core storage + 执行器会话重建；
- 首响时间分段计量，以及产品层首响的乐观 UI 目标（p50 ≤ 1.5s）；
- `ExecutionRef` 的 staleness 判定与 `unknown` 态恢复（§3.5）；
- Orkest 未就绪时执行器会话保持只读、stock resume 不接管（§3.5 会话所有权不变量）；
- 压缩事实的分档记录：dsh 原生订阅 `compaction/*`，CLI 侧落 `context_provenance = incomplete`；
- `task.view` 子 slot 的四种不可用态渲染（未安装 / blocked / 降级 / 崩溃），以及 keyed 未命中时
  **不依赖 slot fallback**（ADR-0010 决策 4）；
- 停用 `ui-settings-general` 并重新声明六个 `settings.*` 座位后，上游注册者全部正常渲染。
