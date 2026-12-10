/**
 * F011（FR-012，DQ-005）—— `orkest.threads.native` 座位的条目：在显式 SessionProvider 内渲染公开 Factory `conversation.content`
 * 的嵌入形态，视图固定为 chat，**保留输入框**（与 F009 轨迹副栏的区别）。写法照 dsh 自己的子代理侧栏聊天
 * （`ui-subagent/src/client/sidebar-chat/index.tsx` 的 `ConversationSlotPanel`）：phase / hero 由会话状态推出。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/native-conversation
 */
import type { ReactNode } from 'react'

/** Factory 本地位置 `views` 的组件：只渲染 chat 视图。 */
export function FixedChatView(props: { renderSlot: (slot: string, owner: Record<string, unknown>) => ReactNode }) {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

type RenderFactorySlot = (name: string, props: Record<string, unknown>, options: { slots: Record<string, unknown> }) => ReactNode
type Selector<S> = <R>(select: (state: S) => R) => R

interface SessionFacts { readonly blank?: boolean; readonly awaitingFirstTurn?: boolean; readonly running?: boolean; readonly promptAttempted?: boolean; readonly openState?: string }
interface ConversationFacts { readonly activeTargets?: { readonly size: number } }

/** phase / hero 的推导（与上游 ConversationSlotPanel 同口径，去掉子代理专属的父会话判断）。 */
export function nativePhaseOf(session: SessionFacts, conversation: ConversationFacts, summaryBlank: boolean | undefined): { readonly phase: 'settling' | 'hero' | 'active'; readonly hero: boolean } {
  const active = (conversation.activeTargets?.size ?? 0) > 0 || (session.blank !== true && session.awaitingFirstTurn !== true) || session.running === true
  const shellPhase = active ? 'active' : session.promptAttempted === true ? 'engaging' : 'blank'
  const settling = shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true
  const hero = shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true)
  return { phase: settling ? 'settling' : hero ? 'hero' : 'active', hero }
}

export const NO_FACTORY_NATIVE = '当前 dsh 版本不支持在会话面内嵌 dsh 会话：请用「在 dsh 会话页打开」'

export function NativeConversation(props: {
  sessionId?: string
  renderFactorySlot?: RenderFactorySlot
  useSession?: Selector<SessionFacts>
  useConversation?: Selector<ConversationFacts>
  useSessions?: Selector<{ readonly byId: Readonly<Record<string, { readonly blank?: boolean } | undefined>> }>
}) {
  const { renderFactorySlot, useSession, useConversation, useSessions, sessionId } = props
  if (renderFactorySlot === undefined || useSession === undefined || useConversation === undefined) {
    return <span data-native-state="no-factory" style={{ fontSize: 12 }}>{NO_FACTORY_NATIVE}</span>
  }
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const summaryBlank = useSessions === undefined || sessionId === undefined ? undefined : useSessions(state => state.byId[sessionId]?.blank)
  const { phase, hero } = nativePhaseOf(session, conversation, summaryBlank)
  return <>{renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }, { slots: { views: FixedChatView } })}</>
}
