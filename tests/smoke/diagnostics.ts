/**
 * 真实 CLI 冒烟的失败现场（F009 T031 排查）：真实 CLI 冒烟只在 ci:local 的完整套件里间歇失败，
 * 失败时 dsh 的临时存储根随 `stop()` 删除，只剩一句「等某个元素超时」——无从判断是没派出去、
 * 卡在审批、转给了协调者，还是执行器根本没有组合。这里把 Room 当时的可观测状态压成一段文字，
 * 拼进断言消息；设了 `ORKEST_SMOKE_SHOT_DIR` 时另存整页截图。
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'

const SHOT_DIR = process.env.ORKEST_SMOKE_SHOT_DIR

const PROBES: readonly [label: string, selector: string][] = [
  ['派工行', '[data-dispatch-row]'],
  ['审批卡', '[data-approval-card]'],
  ['推荐行', '[data-recommendation-row]'],
  ['Attention', '[data-attention-row]'],
  ['协调不可用', '[data-coordinator-unavailable]'],
]

/** 取一个元素的关键属性与压缩后的文字（截断，避免断言消息过长）。 */
async function describe(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluateAll(els => els.map(el => {
    const attrs = [...el.attributes].filter(a => a.name.startsWith('data-')).map(a => `${a.name}=${a.value}`).join(' ')
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 240)
    return `${attrs} :: ${text}`
  }))
}

/**
 * Room 当时的可观测状态（不抛错：诊断本身失败时如实写进结果）。
 * @param page - 当前页面。
 * @param name - 截图文件名（仅在设了 `ORKEST_SMOKE_SHOT_DIR` 时使用）。
 */
export async function roomSnapshot(page: Page, name: string): Promise<string> {
  const lines: string[] = []
  for (const [label, selector] of PROBES) {
    try {
      const items = await describe(page, selector)
      lines.push(`${label}（${items.length}）${items.length === 0 ? '' : `\n  - ${items.join('\n  - ')}`}`)
    } catch (error) {
      lines.push(`${label}：读取失败（${String(error)}）`)
    }
  }
  if (SHOT_DIR !== undefined) {
    try {
      mkdirSync(SHOT_DIR, { recursive: true })
      const path = join(SHOT_DIR, `${name}.png`)
      await page.screenshot({ path, fullPage: true })
      lines.push(`截图：${path}`)
    } catch (error) {
      lines.push(`截图失败：${String(error)}`)
    }
  }
  return lines.join('\n')
}

/**
 * 等元素出现；超时时把 Room 现场拼进错误消息后再抛。
 * @param page - 当前页面。
 * @param wait - 实际的等待。
 * @param what - 在等什么（写进消息）。
 */
export async function waitOrExplain(page: Page, wait: () => Promise<unknown>, what: string): Promise<void> {
  try {
    await wait()
  } catch (error) {
    const snapshot = await roomSnapshot(page, what.replace(/[^\w-]+/g, '_').slice(0, 60))
    throw new Error(`${what}：${error instanceof Error ? error.message.split('\n')[0] : String(error)}\n—— Room 现场 ——\n${snapshot}`, { cause: error })
  }
}
