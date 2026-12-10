/**
 * BUG-20261017002：执行过程改成人话——每个工具调用一行摘要、汇总计数、有副作用的命令单独标出、执行中的当前步骤。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { currentStepOf, sideEffectsOf, toolLineOf, toolSummaryOf } from '../src/client/views/tool-line-model.ts'

const j = (v: unknown): string => JSON.stringify(v)

test('命令：Claude Bash / Codex exec_command（剥掉 shell 包装）只显示首行并截断', () => {
  assert.deepEqual(toolLineOf('Bash', j({ command: 'bash scripts/slow-test.sh 2>&1', description: '运行测试' })), { kind: 'command', text: '运行 bash scripts/slow-test.sh 2>&1' })
  assert.equal(toolLineOf('exec_command', j({ command: "/bin/bash -lc 'npm test'", cwd: '/w' })).text, '运行 npm test')
  assert.equal(toolLineOf('bash', j({ command: 'echo a\necho b' })).text, '运行 echo a …')
  assert.equal(toolLineOf('Bash', j({ command: 'x'.repeat(200) })).text.length <= 3 + 80 + 2, true)
})

test('文件：读 / 写 / 改只显示路径末两段；Codex 补丁取 changes 里的路径', () => {
  assert.deepEqual(toolLineOf('Read', j({ file_path: '/tmp/ws/src/validate.js' })), { kind: 'read', text: '读取 src/validate.js' })
  assert.equal(toolLineOf('Write', j({ file_path: '/tmp/ws/test.js', content: '…' })).text, '写入 ws/test.js')
  assert.equal(toolLineOf('Edit', j({ file_path: '/a/b/c.ts', old_string: 'x', new_string: 'y' })).text, '修改 b/c.ts')
  assert.equal(toolLineOf('patch_apply', j({ changes: [{ path: '/w/src/a.ts' }, { path: '/w/src/b.ts' }] })).text, '修改 src/a.ts 等 2 个文件')
})

test('搜索、宿主工具与未知工具', () => {
  assert.equal(toolLineOf('Grep', j({ pattern: 'validate' })).text, '搜索 validate')
  assert.equal(toolLineOf('mcp__orkest__handoff', j({ action: 'done' })).text, '提交交接建议')
  assert.equal(toolLineOf('ToolSearch', j({ query: 'x' })).text, '加载工具')
  assert.equal(toolLineOf('WebFetch', j({ url: 'https://a.b/c' })).text, 'WebFetch')
  assert.equal(toolLineOf('Bash', undefined).text, '运行命令')
})

test('汇总：按类计数，失败单独写', () => {
  const lines = [toolLineOf('Bash', j({ command: 'a' })), toolLineOf('Bash', j({ command: 'b' })), toolLineOf('Read', j({ file_path: '/x' })), toolLineOf('Edit', j({ file_path: '/y' }))]
  assert.equal(toolSummaryOf(lines, 1), '运行 2 条命令 · 读取 1 个文件 · 修改 1 次 · 1 项失败')
  assert.equal(toolSummaryOf([], 0), '')
})

test('副作用：提交 / 推送 / 删除从命令里认出', () => {
  const cmds = ['git add -A && git commit -m "x"', 'git push origin main', 'rm -rf build', 'ls -la']
  assert.deepEqual(sideEffectsOf(cmds.map(c => toolLineOf('Bash', j({ command: c })))), ['提交了代码（git commit）', '推送了代码（git push）', '删除了文件（rm）'])
})

test('当前步骤：最后一个还没有结果的工具调用；都有结果时没有', () => {
  const items = [
    { kind: 'tool_use', callId: 'a', name: 'Read', detailJson: j({ file_path: '/w/x.js' }) },
    { kind: 'tool_result', callId: 'a', status: 'completed' },
    { kind: 'tool_use', callId: 'b', name: 'Bash', detailJson: j({ command: 'sleep 90 && echo done' }) },
  ]
  assert.deepEqual(currentStepOf(items), { callId: 'b', text: '运行 sleep 90 && echo done' })
  assert.equal(currentStepOf([...items, { kind: 'tool_result', callId: 'b' }]), undefined)
})
