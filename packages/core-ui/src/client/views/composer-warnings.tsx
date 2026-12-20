/**
 * 输入框上方的先兆提示（不拦发送）：
 * - F015 T017（基线 §B19 VS-38）：行为为实现且 @ 两位以上 → 同写提示。
 * - BUG-20261017014：缺省推出的冷启动行为（检视）却 @ 了已有成员 → 提示会新开一位独立成员，给「改为续做」。
 * @module @qiaozhi/orkest-core-ui/client/views/composer-warnings
 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { isFreshMode, modeLabelOf } from '../dispatch-model.ts'
import type { WorkMode } from '../dispatch-model.ts'
import { freshMemberHintOf, reviewerIsolationHintOf, writeWarningOf } from './composer-model.ts'
import { muted, T } from './styles.ts'

/** 该成员最近一次派工的行为（按时间线顺序取最后一条）。 */
function lastModeOf(view: RoomView, participantId: string): string | undefined {
  return [...view.dispatches].reverse().find(d => d.target_participant_id === participantId)?.mode
}

export function ComposerWarnings({ view, mode, modeChosen, picked, onContinue }: {
  view: RoomView; mode: WorkMode; modeChosen: boolean
  picked: readonly { readonly key: string; readonly label: string; readonly role?: 'default' | 'reviewer' | 'numbered' }[]
  onContinue: (mode: WorkMode) => void
}) {
  const write = writeWarningOf(mode, picked.map(t => t.label))
  const fresh = freshMemberHintOf({ picked, mode, modeChosen, fresh: isFreshMode(mode, view), lastModeOf: id => lastModeOf(view, id) })
  const isolation = reviewerIsolationHintOf({ picked, mode, modeChosen })
  return (
    <>
      {write !== undefined && <div data-write-warning="" role="note" style={{ ...muted, color: T.warnLabel }}>⚠ {write}　并行写同一目录可能互相覆盖；仍可发送</div>}
      {isolation !== undefined && <div data-reviewer-isolation-hint="" role="note" style={muted}>ⓘ {isolation}</div>}
      {fresh !== undefined && (
        <div data-fresh-member-hint={fresh.continueMode} role="note" style={{ ...muted, color: T.warnLabel, display: 'flex', alignItems: 'center', gap: 8 }}>
          ⚠ {fresh.text}
          <Button size="sm" variant="outline" data-fresh-member-continue="" onClick={() => { onContinue(fresh.continueMode) }}>改为续做（{modeLabelOf(fresh.continueMode, view)}）</Button>
        </div>
      )}
    </>
  )
}
