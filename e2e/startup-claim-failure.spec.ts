/**
 * F036 T006（`US-002`, `FR-002`, `AC-003`）：启动接管最终失败的成员，成员卡写明「会话未接管：<原因>；续派时会再尝试接管，
 * 取不到会换新会话」；占用解除后续派接管成功，提示消失、续接原会话。
 *
 * 造法：派一次工得到成员会话 → 停宿主 → 另起一个进程只占住该会话的写锁（实例锁不在它手里，新实例照常激活）→ 起宿主：
 * 启动 claim 撞冲突、退避重试约 60 秒用尽（门控等它结算才让 Web 监听）→ 打开页面看成员卡。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOLDER = join(REPO, 'packages/executor-shared/tests/support/hold-session-lock.ts')

// 写锁一直被占：冲突重试约 60 秒走完，门控才开。
const env = useEnv({ bootTimeoutMs: 150_000 })

async function ownedSessionIds(root: string): Promise<string[]> {
  const doc = JSON.parse(await readFile(join(root, 'storages', 'orkest_executor.json'), 'utf8')) as { tables: { owned_sessions: Record<string, unknown> } }
  return Object.keys(doc.tables.owned_sessions)
}

function holdLock(root: string, sessionId: string): Promise<ChildProcess> {
  const proc = spawn(process.execPath, [HOLDER, join(root, 'sessions'), sessionId], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] })
  return new Promise((ok, fail) => {
    let out = ''
    const timer = setTimeout(() => { proc.kill('SIGKILL'); fail(new Error(`占锁进程 10 秒内没持有：${out}`)) }, 10_000)
    const on = (c: Buffer): void => { out += c.toString(); if (out.includes('held')) { clearTimeout(timer); ok(proc) } }
    proc.stdout?.on('data', on)
    proc.stderr?.on('data', on)
    proc.once('exit', code => { clearTimeout(timer); fail(new Error(`占锁进程提前退出（${code}）：${out}`)) })
  })
}

test('启动接管失败 → 成员卡写明未接管、原因与后果；占用解除后续派续接原会话、提示消失', { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await env.current.open()
  await newTask(page, '接管失败可见')
  await send(page, '先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const firstId = await lastDispatch(page).getAttribute('data-dispatch-row') ?? ''
  await page.close()

  const { root } = env.current.dsh
  const [sessionId] = await ownedSessionIds(root)
  assert.ok(sessionId !== undefined, '前提：有一个成员会话')
  let holder: ChildProcess | undefined
  try {
    await env.current.dsh.restart(async () => { holder = await holdLock(root, sessionId) })
    const log = env.current.dsh.log()
    const boot = log.slice(log.lastIndexOf('启动门控等待启动接管结算'))
    assert.match(boot, new RegExp(`启动接管重试：${sessionId}=failed`), '冲突重试用尽仍失败')
    assert.ok(boot.indexOf('启动接管重试：') < boot.indexOf('启动门控已打开'), '门控等重试结算后才开')

    const again = await env.current.open()
    await again.click('[data-task-row]:has-text("接管失败可见")')
    await again.locator('[data-tab="room"]').click()
    const hint = again.locator(`[data-dispatch-row="${firstId}"] [data-claim-failure]`)
    await hint.waitFor({ timeout: 20_000 })
    assert.match(await hint.innerText(), /会话未接管：.*write ownership conflict.*；续派时会再尝试接管，取不到会换新会话/)

    // 占用解除 → 续派时接管取到写句柄：续接原会话，提示消失。
    holder?.kill('SIGTERM')
    await new Promise(r => { holder?.once('exit', r) })
    holder = undefined
    await pickMode(again, 'implement')
    await mention(again, 'p:')
    await again.fill('[data-orkest-composer-input]', '接着做')
    await again.click('[data-send]')
    const next = again.locator(`[data-dispatch-row]:not([data-dispatch-row="${firstId}"])`)
    await next.locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
    assert.equal(await next.locator('[data-session-rotated]').count(), 0, '续接原会话，不换新会话')
    await again.waitForFunction(() => document.querySelectorAll('[data-claim-failure]').length === 0, undefined, { timeout: 10_000 })
    await again.close()
  } finally {
    holder?.kill('SIGTERM')
  }
})
