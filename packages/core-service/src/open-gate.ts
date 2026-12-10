/**
 * F038（DR-001 / Q-003；CODE-013）—— 启动末段：启动对账之后、**门开之前**逐任务迁移 `starred → pinned`，迁完复检关停再开门。
 * 从 `index.ts` 抽出，使「迁移早于开门」「迁移途中关停则不开门」的顺序可被测试锁住（顺序错位不报错，只会让用户写与迁移交错）。
 */
import type { CoreGate } from './gate.ts'
import type { CoreFacade } from './wiring.ts'

/** @returns 是否已开门（关停发生在迁移前或迁移途中时收尾并返回 false）。 */
export async function migrateThenOpen(gate: Pick<CoreGate, 'closed' | 'open'>, created: Pick<CoreFacade, 'migrateStarredToPinned' | 'close'>): Promise<boolean> {
  if (gate.closed) { await created.close(); return false }
  // 门开之前迁移：此前全部 Remote 答 not_ready，用户的置顶写不可能与迁移交错。
  await created.migrateStarredToPinned()
  // 迁移期间被关停：不开门（关停后 `open` 本身也是空操作，这里要把已建好的 facade 收掉）。
  if (gate.closed) { await created.close(); return false }
  gate.open(created as CoreFacade)
  return true
}
