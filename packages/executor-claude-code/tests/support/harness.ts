/**
 * 测试夹具：把「适配器 + 假 runner + 事件收集」装成一次可读的会话 harness（T020–T023）。
 *
 * 每个用例都是一条**离线**链路：适配器经 runner 拿到假进程，测试逐帧推 CLI 原始输出，
 * 断言统一事件流与写回 stdin 的帧。不碰真实 CLI，不消耗额度。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ApprovalTier, ExecutorEvent, HostToolSpec, HostToolVerdict } from '@qiaozhi/orkest-contracts'
import type { CliDetection, LocalRunner, SpawnSpec } from '@qiaozhi/orkest-runner-local'

import type { ClaudeAdapter, ClaudeSession } from '../../src/index.ts'
import type { AdapterHostToolCall } from '../../src/types.ts'
import { createClaudeAdapter } from '../../src/index.ts'
import { FakeProcess, FakeRunner, onlineDetection } from './fake-runner.ts'
import { SESSION_ID, systemInit } from './frames.ts'
import type { ClaudeQuotaSource } from '../../src/quota.ts'

export { FakeProcess, FakeRunner, onlineDetection }

/** 造一个假 runner；默认已登录（`claude auth status` 的实测输出形状）。 */
export function makeRunner(overrides: Partial<CliDetection> = {}): FakeRunner {
  const runner = new FakeRunner(onlineDetection(overrides))
  runner.replies.push({
    argvHas: ['auth', 'status'],
    lines: [JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' })],
  })
  return runner
}

/** 造一个适配器（与 `apply()` 里用的是同一条装配路径）。 */
export function makeAdapter(
  runner: LocalRunner,
  options: { cliPath?: string; verifiedRange?: string; env?: Readonly<Record<string, string>>; stopEscalationMs?: number; quota?: ClaudeQuotaSource } = {},
): ClaudeAdapter {
  return createClaudeAdapter({
    runner,
    cliPath: options.cliPath ?? '/usr/local/bin/claude',
    ...(options.stopEscalationMs === undefined ? {} : { stopEscalationMs: options.stopEscalationMs }),
    ...(options.verifiedRange === undefined ? {} : { verifiedRange: options.verifiedRange }),
    ...(options.env === undefined ? {} : { env: options.env }),
    // F014：缺省不注入额度读取器——测试绝不碰真实凭据与网络。
    ...(options.quota === undefined ? {} : { quota: options.quota }),
  })
}

export interface StartOptions {
  readonly prompt?: string
  readonly model?: string
  readonly effort?: string
  readonly resumeSessionId?: string
  readonly sessionId?: string
  readonly runner?: FakeRunner
  readonly cliPath?: string
  readonly env?: Readonly<Record<string, string>>
  /** 宿主工具（F005 T006）。 */
  readonly hostTools?: readonly HostToolSpec[]
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
  /** `system:init` 帧里报的工具清单（缺省为内置四件）。 */
  readonly initTools?: readonly string[]
  /** stop 之后多久轮次仍未结束就结束进程。 */
  readonly stopEscalationMs?: number
  /** 本次交付的任务审批档（F018 IR-004）；缺省不传，按 `standard` 解读。 */
  readonly approvalTier?: ApprovalTier
}

export interface SessionHarness {
  readonly runner: FakeRunner
  readonly adapter: ClaudeAdapter
  readonly session: ClaudeSession
  readonly process: FakeProcess
  readonly events: ExecutorEvent[]
  readonly argv: readonly string[]
  readonly spawn: SpawnSpec
  /** 推一个原生帧并让出事件循环（等映射落地）。 */
  push(frame: unknown): Promise<void>
  /** 等一个满足条件的事件。 */
  waitFor(predicate: (event: ExecutorEvent) => boolean, timeoutMs?: number): Promise<ExecutorEvent>
  /** 等某个 kind 的事件。 */
  waitKind(kind: ExecutorEvent['kind'], timeoutMs?: number): Promise<ExecutorEvent>
  /** 事件流里出现过某个 kind 吗（立即返回）。 */
  hasKind(kind: ExecutorEvent['kind']): boolean
  /** 已写进 stdin 的 user 帧文本。 */
  userTexts(): string[]
  /** 已写进 stdin 的帧。 */
  stdinFrames(): Record<string, unknown>[]
}

let sequence = 0

/** 起一次会话：open → 应答 initialize → 喂 system:init。 */
export async function startSession(options: StartOptions = {}): Promise<SessionHarness> {
  const runner = options.runner ?? makeRunner()
  const adapter = makeAdapter(runner, {
    ...(options.cliPath === undefined ? {} : { cliPath: options.cliPath }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.stopEscalationMs === undefined ? {} : { stopEscalationMs: options.stopEscalationMs }),
  })
  sequence += 1
  const session = await adapter.open({
    executionId: `exec-${sequence}`,
    workspace: '/tmp/orkest-claude-work',
    prompt: options.prompt ?? '',
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.effort === undefined ? {} : { effort: options.effort }),
    ...(options.resumeSessionId === undefined ? {} : { resumeSessionId: options.resumeSessionId }),
    ...(options.hostTools === undefined ? {} : { hostTools: options.hostTools }),
    ...(options.onHostToolCall === undefined ? {} : { onHostToolCall: options.onHostToolCall }),
    ...(options.approvalTier === undefined ? {} : { approvalTier: options.approvalTier }),
  })
  const process = runner.process
  const events: ExecutorEvent[] = []
  void (async () => {
    for await (const event of session.events) events.push(event)
  })()

  const harness: SessionHarness = {
    runner,
    adapter,
    session,
    process,
    events,
    argv: runner.spawnSpecs[0]?.argv ?? [],
    spawn: runner.spawnSpecs[0] as SpawnSpec,
    async push(frame) {
      process.pushFrame(frame)
      await tick()
    },
    async waitFor(predicate, timeoutMs = 2000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const hit = events.find(predicate)
        if (hit !== undefined) return hit
        await tick(5)
      }
      throw new Error(`等待超时（${timeoutMs}ms）：已收到 ${events.map(event => event.kind).join(',') || '（无事件）'}`)
    },
    waitKind(kind, timeoutMs) {
      return harness.waitFor(event => event.kind === kind, timeoutMs)
    },
    hasKind(kind) {
      return events.some(event => event.kind === kind)
    },
    userTexts() {
      return process.userTexts
    },
    stdinFrames() {
      return process.frames
    },
  }

  // 握手：适配器先写 `control_request{initialize}`，测试回 `control_response`，再喂 `system:init`。
  const initialize = await waitForRequest(process, 'initialize')
  await harness.push({
    type: 'control_response',
    response: { subtype: 'success', request_id: String(initialize['request_id']), response: { commands: [] } },
  })
  await harness.push(systemInit(options.sessionId ?? SESSION_ID, options.initTools))

  return harness
}

/** 等进程写出某个 subtype 的 control_request。 */
export async function waitForRequest(
  process: FakeProcess,
  subtype: string,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = process.frames.find(
      frame =>
        frame['type'] === 'control_request' &&
        (frame['request'] as { subtype?: string } | undefined)?.subtype === subtype,
    )
    if (hit !== undefined) return hit
    await tick(5)
  }
  throw new Error(`等待超时（${timeoutMs}ms）：进程未写出 control_request{${subtype}}`)
}

/** 让出事件循环若干毫秒。 */
export function tick(ms = 0): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * 断言 `argv` 里按顺序出现 `sequence` 这一段（相邻、逐字）。
 *
 * 「相邻」是刻意的：`--permission-prompt-tool` 与它的值 `stdio` 被拆开（或漏传值）同样会静默
 * 失效，所以锁定必须比「argv 里含这两个字符串」更严。
 */
export function assertContainsSequence(argv: readonly string[], sequence: readonly string[]): void {
  assert.ok(
    argv.some((_, start) => sequence.every((token, offset) => argv[start + offset] === token)),
    `argv 中未找到相邻参数序列 [${sequence.join(' ')}]；实际 argv：${argv.join(' ')}`,
  )
}

/** 构造一个临时 HOME，写入 `~/.claude/settings.json` 的 permissions 段。 */
export function withTempHome(allow: readonly string[]): { home: string; restore: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'orkest-claude-home-'))
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(
    join(home, '.claude', 'settings.json'),
    `${JSON.stringify({ permissions: { allow } }, null, 2)}\n`,
    'utf8',
  )
  const previous = process.env['HOME']
  process.env['HOME'] = home
  return {
    home,
    restore() {
      if (previous === undefined) delete process.env['HOME']
      else process.env['HOME'] = previous
      rmSync(home, { recursive: true, force: true })
    },
  }
}
