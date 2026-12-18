/**
 * F009 T006 — `@qiaozhi/orkest-contracts/client`：Core UI 声明的子座位的 SlotMap 条目（ADR-0010 决策 3，类型三层分离）。
 *
 * **纯类型，没有运行时值**：core-ui 在 `main` 条目的 `children` 里声明这两个座位，插件（F015 / F016）按 key 向
 * `task.view` 注册组件，两边都只做 type-only import（静默失效清单 #5）。形状照 `sidebar.right.pane.tab` 抄。
 * @module @qiaozhi/orkest-contracts/client
 */

/** `task.view` 的 owner props：至少带 `taskId`；最小集合在 F015 / F016 首个立项时关闭（ADR-0010 Q-001），这里不提前扩充。 */
/** F015（关闭 ADR-0010 Q-001）：打开插件视图时的定位目标。 */
export type TaskViewFocus =
  | { readonly kind: 'verdict' }
  | { readonly kind: 'output'; readonly outputRefId: string }
  | { readonly kind: 'dispatch'; readonly dispatchId: string }
  // F016 T009（只追加）：验收视图里的主张 / Finding。
  | { readonly kind: 'claim'; readonly claimId: string }
  | { readonly kind: 'finding'; readonly findingId: string }
  // F056-CODE-025（只追加）：资源视图里的版本对差异定位。
  | { readonly kind: 'revision_diff'; readonly artifactId: string; readonly baseRev: number; readonly targetRev: number }

/**
 * F016 T009：能力登记的任务头动作（`orkestActions`，`task.action`）：只做导航——切到 `viewKey` 所在的插件 tab 并带 `focus`。
 * 登记只在进程内，能力停用 / 卸载即消失（DOC-009）。
 */
export interface TaskActionDescriptor {
  readonly id: string
  readonly title: string
  readonly iconKey: string
  readonly viewKey: string
  readonly focus?: TaskViewFocus
}

/** 浏览器读到的动作（带登记它的能力 id）。 */
export interface TaskActionView extends TaskActionDescriptor {
  readonly capabilityId: string
}

/**
 * F016-CODE-027（只追加）：插件视图请 Core 导航到别处——只做导航，不带状态。
 * - `room`：切到会话页签、聚焦该派工（时间线滚到派工行，轨迹副栏打开该派工的执行；给了 `executionId` 取那次执行），
 *   `callId` 是要回看的工具调用（轨迹副栏写明定位的调用标识）；
 * - `view`：切到 `viewKey` 所在的插件页签并带 `focus`（与任务头动作同一机制）。
 */
export interface TaskRequestTarget {
  readonly kind: 'approval' | 'input'
  readonly executionId: string
  readonly requestId: string
}

export interface TaskPendingRequest {
  readonly dispatchId: string
  readonly text: string
  readonly question: boolean
  readonly request?: TaskRequestTarget
  readonly member?: string
  readonly at?: string
}

export type TaskViewNavigation =
  | { readonly kind: 'room'; readonly dispatchId: string; readonly roomId?: string; readonly executionId?: string; readonly callId?: string; readonly inspectDispatch?: boolean; readonly returnFocus?: TaskViewFocus; readonly request?: TaskRequestTarget }
  | { readonly kind: 'view'; readonly viewKey: string; readonly focus?: TaskViewFocus }

export interface TaskViewOwnerProps {
  readonly taskId: string
  /** 验证页的当前会话待处理请求及可选的精确定位信息。 */
  readonly pendingRequests?: readonly TaskPendingRequest[]
  /** 打开时定位；不带则为默认态。插件不得把它当作状态来源，只在挂载 / 变化时滚动定位（F015 design §4）。 */
  readonly focus?: TaskViewFocus
  /** F016-CODE-027（只追加、可选）：请 Core 导航；宿主不提供时插件把跳转入口渲染为纯文本。 */
  readonly navigate?: (to: TaskViewNavigation) => void
}

/**
 * F020 IR-002：Core 浏览器端客户端服务 `orkestWorkbench`（core-ui 提供，插件 `inject: ['orkestWorkbench']`）——给不挂
 * `task.view` 的插件（通知）用：一个只读值 + 一个导航动作。
 */
export interface OrkestWorkbenchCurrent {
  /** `main` 面板当前是否是 Orkest 工作面（`orkest-workbench`）；为 false 时不带选中项。 */
  readonly active: boolean
  /** 正在看的任务（独立会话没有）。 */
  readonly taskId?: string
  /** 正显示的 Orkest 会话（任务面：会话 tab 上显示的 Room——停在概览 / 验收 / 资源、开着「＋ 新会话」草稿或新建任务页都不算；会话面：右侧打开的 Orkest 会话；原生会话不算）。 */
  readonly roomId?: string
}

/** 打开目标：Room 必给；任务归属以 Room 记录为准（`taskId` 只作提示）；`ref` 是要定位的派工或协调调用。 */
export interface OrkestWorkbenchTarget {
  readonly roomId: string
  /** 按任务列表的当前待处理项定位。显式通知引用和请求仍按原契约处理。 */
  readonly focusTaskAttention?: boolean
  readonly taskId?: string
  readonly ref?: { readonly kind: 'dispatch' | 'coordinator_call'; readonly id: string }
  /** F056 T031（FR-012）：请求级定位（可选，兼容旧派工级通知）。 */
  readonly requestId?: string
  readonly executionId?: string
  readonly requestKind?: 'approval' | 'input'
}

/** `opened` 正常打开；`readonly` 已打开但任务已关闭 / 归档、会话已结束（或正在关闭）；`not_found` 没找到目标，未做任何导航。 */
export type OrkestWorkbenchOpenResult = 'opened' | 'readonly' | 'not_found'

/**
 * 只读可观察值：结构上即 dsh 客户端的 `HostObservable<T>`（= `ObservableSnapshot<T>`，`dsh-client-store`）。contracts 是纯契约包、
 * 源码不引外部包（core-service `policy-contract.test.ts`），所以按结构写出；core-ui 提供的实现照样可赋给它。
 */
export interface ObservableValue<T> {
  getSnapshot(): T
  subscribe(fn: () => void): () => void
}

export interface OrkestWorkbench {
  /** 只读可观察值（内容不变时快照是同一对象）。 */
  readonly current: ObservableValue<OrkestWorkbenchCurrent>
  open(target: OrkestWorkbenchTarget): Promise<OrkestWorkbenchOpenResult>
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** 任务工作面的插件视图（验收 / 资源），按已知能力目录的 `viewKey` 分派；缺失态由 Core 渲染，不调用本座位。 */
    'task.view': { kind: 'keyed'; scope: 'root'; owner: TaskViewOwnerProps }
    /** 轨迹副栏下段：在显式 `SessionProvider` 内渲染 `conversation.content`，视图固定为 `trajectory`。 */
    'orkest.run.trajectory': { kind: 'single'; scope: 'session' }
    /** F011：会话面 dsh 分类右侧：在显式 `SessionProvider` 内渲染 `conversation.content` 的嵌入形态，视图固定 chat、保留输入框。 */
    'orkest.threads.native': { kind: 'single'; scope: 'session' }
  }
}
