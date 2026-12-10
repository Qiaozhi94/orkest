/** F038: independent public commands and explicit native ownership/modal guards. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { commandOf, shortcutHintOf } from '../src/client/views/shortcuts.ts'

const inside = {} as Element, outside = {} as Element, body = {} as HTMLElement
let active = true
const scope = { active: () => active, contains: (target: EventTarget | null) => target === inside }
const doc = { body, documentElement: {} as HTMLElement }
const context = { target: inside, region: 'editable' as const, modal: null }

test('独立 commandId、六 profile 默认值；原生命令不被登记/修改', () => {
  const command = commandOf('new', () => {}, scope, doc)
  assert.equal(command.id, 'orkest.new')
  assert.equal(commandOf('search', () => {}, scope, doc).id, 'orkest.search')
  assert.deepEqual(Object.keys(command.defaults).sort(), ['desktop:linux', 'desktop:macos', 'desktop:windows', 'web:linux', 'web:macos', 'web:windows'])
  for (const binding of Object.values(command.defaults)) assert.deepEqual(binding, { code: 'Comma', modifiers: ['primary', 'shift'] })
  for (const binding of Object.values(commandOf('search', () => {}, scope, doc).defaults)) assert.deepEqual(binding, { code: 'Period', modifiers: ['primary', 'shift'] })
})

test('native resolve 显式判激活面板、原始焦点、模态和终端；body 无控件焦点按激活面板', () => {
  let ran = 0
  active = true
  const command = commandOf('new', () => { ran++ }, scope, doc)
  const resolve = command.resolve(context)
  assert.equal(resolve.status, 'handled')
  if (resolve.status === 'handled') resolve.run()
  assert.equal(ran, 1)
  assert.equal(command.resolve({ ...context, target: outside }).status, 'pass')
  assert.equal(command.resolve({ ...context, target: body }).status, 'handled')
  assert.equal(command.resolve({ ...context, modal: 'other' }).status, 'blocked')
  assert.equal(command.resolve({ ...context, modal: 'search' }).status, 'blocked')
  assert.equal(command.resolve({ ...context, region: 'terminal' }).status, 'blocked')
  active = false
  assert.equal(command.resolve(context).status, 'pass')
  assert.equal(command.resolve({ ...context, target: outside, modal: 'other' }).status, 'pass')
  active = true
})

test('提示取实际 catalog；空/冲突/不可用不宣称可执行键，鼠标动作不依赖提示', () => {
  const row = { id: 'orkest.new', binding: { code: 'Comma', modifiers: ['control', 'shift'] }, keys: ['Ctrl', '+', 'Shift', '+', ','], aria: 'Control+Shift+,', conflicts: [], issue: null }
  assert.deepEqual(shortcutHintOf(row, 'ready'), { text: 'Ctrl+Shift+,', title: 'Ctrl+Shift+,', keys: row.keys, 'aria-keyshortcuts': 'Control+Shift+,' })
  assert.equal(shortcutHintOf({ ...row, keys: ['⇧', '⌘', '.'], aria: 'Shift+Meta+.' }, 'ready').text, '⇧⌘.')
  // BUG-20261017009：Linux 上 dsh 给的键不带「+」（它自己画成分开的键帽），拼字符串时要补上，不能变成「CtrlShift,」。
  const linux = shortcutHintOf({ ...row, keys: ['Ctrl', 'Shift', ','] }, 'ready')
  assert.deepEqual([linux.keys, linux.title], [['Ctrl', 'Shift', ','], 'Ctrl+Shift+,'], '可见部分交给键帽组件分开画，悬停提示补「+」')
  assert.equal(shortcutHintOf({ ...row, binding: null, keys: [] }, 'ready').text, '未绑定')
  assert.equal(shortcutHintOf({ ...row, conflicts: ['session.new'] }, 'ready').text, '快捷键冲突')
  assert.equal(shortcutHintOf({ ...row, conflicts: ['session.new'] }, 'ready')['aria-keyshortcuts'], undefined)
  assert.equal(shortcutHintOf({ ...row, issue: 'reserved' }, 'ready').text, '快捷键不可用')
  assert.equal(shortcutHintOf(row, 'unreadable').text, '快捷键不可用')
  assert.equal(shortcutHintOf(undefined, 'ready').text, '快捷键不可用')
})

test('无裸 DOM 接管 / 偏好写入；登记与 catalog 订阅有 React 卸载清理', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  const hook = read('views/use-shortcut.ts')
  assert.match(hook, /service\.register/u)
  assert.match(hook, /return \(\) => \{ live = false; off\(\) \}/u)
  assert.match(hook, /useSyncExternalStore/u)
  for (const rel of ['workbench.tsx', 'views/use-shortcut.ts', 'views/shortcuts.ts', 'views/search-host.ts', 'views/threads/threads-surface.tsx']) {
    assert.doesNotMatch(read(rel), /addEventListener\('keydown'|\.shortcuts\.edit\(|\.recording\(|localStorage\.setItem\(/u, rel)
  }
  for (const rel of ['views/task-list.tsx', 'views/threads/threads-surface.tsx']) assert.doesNotMatch(read(rel), /Ctrl\+[NK]/u, '无旧硬编码提示')
})
