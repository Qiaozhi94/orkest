import { setTimeout as delay } from 'node:timers/promises'
import { errors, type Locator, type Page } from 'playwright'

/** Wait for each acknowledgement to settle before retrying a rejected save. */
export async function dismissPreviewNotice(page: Page, timeoutMs = 30_000): Promise<void> {
  const notice = page.getByRole('button', { name: /^(Continue|继续)$/u })
  try {
    await notice.waitFor({ state: 'visible', timeout: 8_000 })
  } catch (error) {
    if (error instanceof errors.TimeoutError) return
    throw error
  }
  const dialog = page.getByRole('dialog').filter({ has: notice })
  const saveError = dialog.getByRole('alert')
  const deadline = Date.now() + timeoutMs
  let attempts = 0

  while (Date.now() < deadline) {
    if (!(await notice.isVisible())) return
    const canTry = attempts === 0 || await saveError.isVisible()
    if (canTry && await notice.isEnabled()) {
      if (attempts === 3) break
      attempts++
      await clickWhileVisible(notice, Math.max(1, deadline - Date.now()))
    }
    await delay(50)
  }

  if (await notice.isVisible()) {
    const feedback = (await saveError.allInnerTexts()).join(' | ').replace(/\s+/gu, ' ').slice(0, 120)
    throw new Error(`预览版说明未确认（已提交 ${attempts} 次${feedback === '' ? '' : `，${feedback}`}）`)
  }
}

async function clickWhileVisible(notice: Locator, timeout: number): Promise<void> {
  try {
    await notice.click({ timeout })
  } catch (error) {
    if (await notice.isVisible()) throw error
  }
}
