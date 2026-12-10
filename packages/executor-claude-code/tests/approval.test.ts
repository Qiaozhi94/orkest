/**
 * T022 / FR-008 / NFR-003 / AC-007 —— 反向 `can_use_tool` 审批转交与应答、启动参数锁定、
 * 本机 `permissions.allow` 的影响可读。
 *
 * NFR-003 的两条边界在这里落成断言：
 * 1. 缺 `--permission-prompt-tool stdio` 必须被判红——用**启动参数断言**直接锁，而不是靠运行时行为；
 * 2. 只读 `~/.claude/settings.json` 的权限段，源码里不得出现任何凭据文件名。
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { REQUIRED_PERMISSION_FLAGS } from '../src/index.ts'
import { assertContainsSequence, startSession, withTempHome } from './support/harness.ts'
import { abortedResultFrame, canUseToolRequest } from './support/frames.ts'

test('反向 can_use_tool 请求 → approval_request 事件 + awaiting_approval 状态', async () => {
  const h = await startSession({ prompt: '写一个文件' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  await h.push(canUseToolRequest('req-approval-1'))

  const approval = await h.waitFor(event => event.kind === 'approval_request')
  assert.equal(approval.kind === 'approval_request' ? approval.requestId : undefined, 'req-approval-1')
  assert.equal(approval.kind === 'approval_request' ? approval.approvalKind : undefined, 'file_write')
  assert.deepEqual(
    approval.kind === 'approval_request' ? (approval.detail as { tool_name?: string }).tool_name : undefined,
    'Write',
  )

  const waiting = await h.waitFor(event => event.kind === 'status' && event.state === 'awaiting_approval')
  assert.equal(waiting.kind === 'status' ? waiting.state : undefined, 'awaiting_approval')
})

test('allow 应答：回送 behavior=allow 且 updatedInput 原样带回；deny 回送 message', async () => {
  const h = await startSession({ prompt: '写一个文件' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')
  await h.push(canUseToolRequest('req-allow', { file_path: '/tmp/proof.txt', content: 'HELLO' }))
  await h.waitFor(event => event.kind === 'approval_request')

  await h.session.approve({ requestId: 'req-allow', decision: 'allow' })
  await new Promise(resolve => setTimeout(resolve, 0))

  const allowResponse = h
    .stdinFrames()
    .filter(frame => frame['type'] === 'control_response')
    .at(-1) as { response?: { subtype?: string; request_id?: string; response?: Record<string, unknown> } }
  assert.equal(allowResponse.response?.subtype, 'success')
  assert.equal(allowResponse.response?.request_id, 'req-allow')
  assert.equal(allowResponse.response?.response?.['behavior'], 'allow')
  assert.deepEqual(allowResponse.response?.response?.['updatedInput'], { file_path: '/tmp/proof.txt', content: 'HELLO' })

  // 应答后回到 running（不是 idle：这一轮还在跑）。
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  await h.push(canUseToolRequest('req-deny'))
  await h.waitFor(event => event.kind === 'approval_request' && event.requestId === 'req-deny')
  await h.session.approve({ requestId: 'req-deny', decision: 'deny', reason: '不批准写文件' })
  await new Promise(resolve => setTimeout(resolve, 0))

  const denyResponse = h
    .stdinFrames()
    .filter(frame => frame['type'] === 'control_response')
    .at(-1) as { response?: { request_id?: string; response?: Record<string, unknown> } }
  assert.equal(denyResponse.response?.request_id, 'req-deny')
  assert.equal(denyResponse.response?.response?.['behavior'], 'deny')
  assert.equal(denyResponse.response?.response?.['message'], '不批准写文件')
})

test('对未知 requestId 应答 → 结构化拒绝 not_deliverable', async () => {
  const h = await startSession({ prompt: 'x' })
  await assert.rejects(
    h.session.approve({ requestId: 'req-never-seen', decision: 'allow' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'not_deliverable')
      return true
    },
  )
})

test('审批参数的启用路径由启动参数断言锁定（缺 --permission-prompt-tool stdio 必须被判红）', async () => {
  const h = await startSession({ prompt: 'x' })
  assertContainsSequence(h.argv, REQUIRED_PERMISSION_FLAGS)

  const index = h.argv.indexOf('--permission-prompt-tool')
  const withoutTool = [...h.argv.slice(0, index), ...h.argv.slice(index + 2)]
  assert.throws(
    () => assertContainsSequence(withoutTool, REQUIRED_PERMISSION_FLAGS),
    /未找到相邻参数序列/,
    '这条断言必须真的能抓到「缺 --permission-prompt-tool stdio」的缺陷（E-03 的静默自动拒绝）',
  )
})

test('本机 allow 面只覆盖部分工具时 approvals_active=true，且原因点名配置', async () => {
  const home = withTempHome(['Write'])
  try {
    const h = await startSession({ prompt: 'x' })
    const probe = await h.adapter.probe()
    assert.equal(probe.capabilities.approvals, true, '协议支持审批')
    // 实测（2026-09-21 真实 CLI）：default 模式 + --permission-prompt-tool stdio 下，
    // allow 名单外的命令（rm -f <临时文件>）确实会发 can_use_tool；只要没全覆盖就是活的。
    assert.equal(probe.capabilities.approvals_active, true, '有未覆盖的工具 ⇒ 本机会产生审批请求')
    const reason = probe.reasons.approvals_active ?? ''
    assert.match(reason, /settings\.json/, '原因必须指出是哪条本机配置造成的')
    assert.match(reason, /Write/, '原因必须点名被放行的工具')
    assert.match(reason, /can_use_tool/, '原因必须说明实测判据')
  } finally {
    home.restore()
  }
})

test('本机 allow 面为空时同样判 approvals_active=true', async () => {
  const home = withTempHome([])
  try {
    const h = await startSession({ prompt: 'x' })
    const probe = await h.adapter.probe()
    assert.equal(probe.capabilities.approvals, true)
    assert.equal(probe.capabilities.approvals_active, true, '一条 allow 规则都没有 ⇒ 工具会请求审批')
    assert.match(probe.reasons.approvals_active ?? '', /为空|仍会请求审批|can_use_tool/)
  } finally {
    home.restore()
  }
})

test('本机 permissions.allow 全量覆盖可审批工具时 approvals_active=false，且原因可读', async () => {
  const home = withTempHome([
    'Bash',
    'Write',
    'Edit',
    'MultiEdit',
    'NotebookEdit',
    'WebFetch',
    'WebSearch',
  ])
  try {
    const h = await startSession({ prompt: 'x' })
    const probe = await h.adapter.probe()
    assert.equal(probe.capabilities.approvals, true)
    assert.equal(probe.capabilities.approvals_active, false, '本机不会产生审批请求时必须置 false')
    const reason = probe.reasons.approvals_active ?? ''
    assert.match(reason, /settings\.json/)
    assert.match(reason, /不经审批|不会产生审批|放行/)
  } finally {
    home.restore()
  }
})

test('NFR-003：源码不出现凭据文件名，也不导入 child_process（进程一律经 runner）', () => {
  const sourceDir = fileURLToPath(new URL('../src/', import.meta.url))
  const files = readdirSync(sourceDir).filter(name => name.endsWith('.ts'))
  assert.ok(files.length > 0, '源码目录不能是空的')
  // 凭据文件名：出现即违规（登录态只能走 CLI 自身命令）。
  // 唯一例外是 F014 的额度读取器 `quota.ts`（PRD §9 Q-020 / F014 spec Q-001，用户 2026-10-31 裁决：经 oauth/usage 只读读额度）：
  // 它只许以 `readFileSync` 读、不许任何写 / 复制 / 改名 / 链接，也不许碰刷新端点——见下一条用例。
  const CREDENTIAL_READER = 'quota.ts'
  const forbiddenFiles = ['.credentials', 'credentials.json', 'auth.json', 'keychain']
  // 进程通道：只挡真正的导入（注释里提到 `child_process` 是可读的约束说明，不是违反）。
  const childProcessImport = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]node:child_process['"]/
  for (const file of files) {
    const text = readFileSync(`${sourceDir}${file}`, 'utf8')
    for (const token of forbiddenFiles) {
      if (file === CREDENTIAL_READER && token !== 'auth.json' && token !== 'keychain') continue
      assert.ok(
        !text.includes(token),
        `${file} 出现了 ${token}：登录态只能走 CLI 自身命令（NFR-003 / DR-002）`,
      )
    }
    assert.ok(
      !childProcessImport.test(text),
      `${file} 导入了 node:child_process：进程一律经 ctx.subprocess / runner（design §2 职责表）`,
    )
  }
})

test('F014：唯一读凭据的 quota.ts 只读——node:fs 只导入 readFileSync，没有任何写 / 复制 / 改名 / 链接，不碰刷新端点（静默失效 #9）', () => {
  const text = readFileSync(fileURLToPath(new URL('../src/quota.ts', import.meta.url)), 'utf8')
  const fsImports = [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]node:fs(?:\/promises)?['"]/g)].flatMap(m => (m[1] ?? '').split(',').map(x => x.trim()).filter(Boolean))
  assert.deepEqual(fsImports, ['readFileSync'], 'quota.ts 只能从 node:fs 导入 readFileSync')
  for (const banned of ['writeFile', 'copyFile', 'rename', 'symlink', 'link(', 'cpSync', 'appendFile', 'createWriteStream', 'oauth/token', 'refresh_token', 'refreshToken']) {
    assert.ok(!text.includes(banned), `quota.ts 不得出现 ${banned}`)
  }
})

test('F018-CODE-004：两条审批并行待答——答掉一条仍是 awaiting_approval，不报 running；全部答完才回到 running', async () => {
  const h = await startSession({ prompt: '写两个文件' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')
  await h.push(canUseToolRequest('req-a'))
  await h.push(canUseToolRequest('req-b'))
  await h.waitFor(event => event.kind === 'approval_request' && event.requestId === 'req-b')
  const before = h.events.length
  await h.session.approve({ requestId: 'req-a', decision: 'allow' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(h.events.slice(before).some(e => e.kind === 'status' && e.state === 'running'), false, 'req-b 仍在等：不得报 running')
  await h.session.approve({ requestId: 'req-b', decision: 'deny' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(h.events.slice(before).some(e => e.kind === 'status' && e.state === 'running'), true, '全部答完：回到 running')
})

test('F018-CODE-008：停在审批中的一轮结束后，旧请求退出待答；下一轮答完唯一的新请求即回到 running', async () => {
  const h = await startSession({ prompt: '第一轮' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')
  await h.push(canUseToolRequest('req-old'))
  await h.waitFor(event => event.kind === 'approval_request' && event.requestId === 'req-old')
  await h.session.stop()
  await h.push(abortedResultFrame())
  await h.waitFor(event => event.kind === 'status' && event.state === 'stopped')
  await h.session.continue('第二轮')
  await h.push(canUseToolRequest('req-new'))
  await h.waitFor(event => event.kind === 'approval_request' && event.requestId === 'req-new')
  const before = h.events.length
  await h.session.approve({ requestId: 'req-new', decision: 'allow' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(h.events.slice(before).some(e => e.kind === 'status' && e.state === 'running'), true, '新轮唯一的请求答完：回到 running')
  await assert.rejects(() => h.session.approve({ requestId: 'req-old', decision: 'allow' }), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'not_deliverable')
})
