/**
 * BUG-20261109002 —— 新建项目对话框的纯逻辑：名称跟随目录、目录检查的说明、提交条件、目录选择的形态与失败、浏览列表。
 * BUG-20261201001：目录只经选择器（无路径输入框，结构断言）；同机判定、机器说明、「Windows 盘」入口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { RemoteCallError } from '../src/client/data/api.ts'
import {
  DIR_REASON_CODES, NEW_PROJECT_COPY, canCreateProject, dirReasonOf, drivesShownOf, hostLabelOf, hostNoticeOf, inspectionLinesOf, listFailureOf, sameMachineOf,
  titleAfterInspect, visibleEntriesOf,
} from '../src/client/views/project/project-new-model.ts'

const insp = (over: Record<string, unknown> = {}) => ({ resolved_path: '/home/u/code/app', name: 'app', writable: true, git: { kind: 'repo_root' }, ...over }) as never

test('名称：用户没改过就跟随选中的目录名；改过就不再覆盖', () => {
  assert.equal(titleAfterInspect({ title: '', edited: false }, 'app'), 'app')
  assert.equal(titleAfterInspect({ title: 'app', edited: false }, 'web'), 'web')
  assert.equal(titleAfterInspect({ title: '我的项目', edited: true }, 'web'), '我的项目')
  // 用户清空了输入框：仍算改过，不偷偷填回去（提交条件会拦住空名称）
  assert.equal(titleAfterInspect({ title: '', edited: true }, 'web'), '')
})

test('目录说明：git 仓库根 / 仓库里面 / 不是 git 各一行；总有「成员会直接修改这个目录」', () => {
  const root = inspectionLinesOf(insp())
  assert.deepEqual(root.map(l => l.key), ['git', 'direct'])
  assert.equal(root[0]?.tone, 'ok')
  assert.match(root[1]?.text ?? '', /直接修改这个目录/u)
  assert.match(root[1]?.text ?? '', /并行/u)

  const inside = inspectionLinesOf(insp({ git: { kind: 'inside_repo', root: '/home/u/code' } }))
  assert.equal(inside[0]?.tone, 'ok')
  assert.match(inside[0]?.text ?? '', /~\/code/u, '仓库根按主目录缩写显示')

  const none = inspectionLinesOf(insp({ git: { kind: 'none' } }))
  assert.equal(none[0]?.tone, 'warn')
  assert.match(none[0]?.text ?? '', /不是 git 仓库/u)
  assert.match(none[0]?.text ?? '', /git init/u, '写明代价与处理办法')
})

test('目录说明：不可写提示、已被占用阻止创建且点名项目', () => {
  const ro = inspectionLinesOf(insp({ writable: false }))
  assert.ok(ro.some(l => l.key === 'writable' && l.tone === 'warn'))
  const taken = inspectionLinesOf(insp({ in_use_by: { project_id: 'prj_1', title: '老项目' } }))
  assert.equal(taken[0]?.key, 'in_use')
  assert.equal(taken[0]?.tone, 'block')
  assert.match(taken[0]?.text ?? '', /老项目/u)
})

test('提交条件：有名称、目录检查通过、没被占用、不在提交中', () => {
  assert.equal(canCreateProject({ title: 'app', inspection: insp(), busy: false }), true)
  assert.equal(canCreateProject({ title: '  ', inspection: insp(), busy: false }), false)
  assert.equal(canCreateProject({ title: 'app', inspection: undefined, busy: false }), false)
  assert.equal(canCreateProject({ title: 'app', inspection: insp({ in_use_by: { project_id: 'p', title: 't' } }), busy: false }), false)
  assert.equal(canCreateProject({ title: 'app', inspection: insp(), busy: true }), false)
  // 不是 git、不可写只是提示，不拦创建
  assert.equal(canCreateProject({ title: 'app', inspection: insp({ git: { kind: 'none' }, writable: false }), busy: false }), true)
})

test('目录选择形态：宿主是系统选择器时 list 被拒 → 改用「选择目录…」；别的失败照原因显示', () => {
  const native = new RemoteCallError('directoryPicker.list', { code: 'directory-picker/unavailable', message: 'needs the browse capability; the composed picker serves "native"', details: { capability: 'native' } })
  assert.deepEqual(listFailureOf(native), { kind: 'native' })
  const unreadable = new RemoteCallError('directoryPicker.list', { code: 'directory-picker/unreadable', message: 'permission denied: /root' })
  const f = listFailureOf(unreadable)
  assert.equal(f.kind, 'error')
  assert.match(f.kind === 'error' ? f.message : '', /permission denied/u)
  assert.equal(listFailureOf(new Error('boom')).kind, 'error')
})

test('浏览列表：默认藏起隐藏目录，打开开关才显示；按名称排序', () => {
  const entries = [
    { name: 'src', path: '/r/src', hidden: false },
    { name: '.git', path: '/r/.git', hidden: true },
    { name: 'Docs', path: '/r/Docs', hidden: false },
  ]
  assert.deepEqual(visibleEntriesOf(entries, false).map(e => e.name), ['Docs', 'src'])
  assert.deepEqual(visibleEntriesOf(entries, true).map(e => e.name), ['.git', 'Docs', 'src'])
})

test('文案不写内部术语；名称必填、描述可选且不声称会进成员上下文', () => {
  const all = JSON.stringify(NEW_PROJECT_COPY)
  assert.doesNotMatch(all, /primary|repo_ref|Remote|directoryPicker|resolved_path/u)
  assert.match(NEW_PROJECT_COPY.titleLabel, /名称/u)
  assert.doesNotMatch(NEW_PROJECT_COPY.descriptionPlaceholder, /成员|上下文|智能体/u)
  assert.match(NEW_PROJECT_COPY.descriptionPlaceholder, /可选/u, '描述是单行输入，「可选」写在占位文字里（BUG-20261112004）')
})

// ── F042 T012（`FR-002`、`UX-001`、`AC-002`）：目录检查被拒的原因文案表（四入口与新建对话框共用） ─────────────────

/** spec FR-002 码表 + 写入口的冲突码（参考仓 / 改主目录的检查与提交同码）。 */
const FR002_CODES = [
  'invalid_input', 'path_not_found', 'path_not_readable', 'path_not_directory', 'dangerous_root', 'unc_unsupported',
  'wsl_other_distro', 'wsl_distro_unknown', 'windows_drive_path', 'primary_in_use', 'repo_duplicate', 'repo_is_primary', 'repo_is_reference',
  'project_workspace_locked',
]

test('原因文案表覆盖 FR-002 全部码；每个码都有短句与原因，不含内部码与术语', () => {
  assert.deepEqual([...DIR_REASON_CODES].sort(), [...FR002_CODES].sort())
  for (const code of FR002_CODES) {
    const r = dirReasonOf(code, '服务端说明')
    assert.notEqual(r.short.trim(), '', `${code} 有短句`)
    assert.notEqual(r.text.trim(), '', `${code} 有原因`)
    for (const s of [r.short, r.text]) {
      assert.equal(s.includes(code), false, `${code} 的文案不含内部码：${s}`)
      assert.doesNotMatch(s, /resolved_path|inspectProjectDir|Remote|UNC|entry/u, `${code} 的文案不含内部术语：${s}`)
    }
  }
})

test('新码各自写清原因与下一步：不可读、危险根、网络路径、别的发行版（两个名字）、认不出发行版、盘符（换算建议）', () => {
  assert.match(dirReasonOf('path_not_readable', '读不到这个目录（没有权限或无法访问）：/x').text, /权限/u)
  assert.match(dirReasonOf('path_not_readable', 'x').short, /读不到/u)
  assert.match(dirReasonOf('dangerous_root', '不能把 /tmp 当作项目目录').text, /具体的代码目录/u)
  assert.match(dirReasonOf('unc_unsupported', 'x').text, /Linux 路径/u)
  const other = dirReasonOf('wsl_other_distro', '这是发行版 Debian 的路径，Orkest 运行在发行版 Ubuntu-26.04。请选 Ubuntu-26.04 里的目录，或粘贴它的 Linux 路径')
  assert.match(other.text, /Debian/u)
  assert.match(other.text, /Ubuntu-26\.04/u)
  assert.match(dirReasonOf('wsl_distro_unknown', 'x').text, /Linux 路径/u)
  assert.doesNotMatch(dirReasonOf('wsl_distro_unknown', 'x').text, /不是 WSL/u, '不说成「不是 WSL」（FR-001 场景）')
  const drive = dirReasonOf('windows_drive_path', '这是 Windows 盘符路径，Orkest 在 WSL 里读不到它。它在 WSL 里通常是 /mnt/c/Users/u/repo，请确认后粘贴这个路径')
  assert.match(drive.text, /\/mnt\/c\/Users\/u\/repo/u, '盘符建议直接显示服务端给的换算路径')
  assert.equal(dirReasonOf('path_not_found', '目录不存在：/b').short, '目录不存在')
  // 没登记的码照服务端说明显示，不吞掉
  assert.equal(dirReasonOf('something_new', '新的说明').text, '新的说明')
})

// ── BUG-20261201001：目录只经选择器得到（不许粘贴），写明是哪台机器上的目录 ─────────────────────────────────────

test('BUG-20261201001：目录选择没有路径输入框、没有「前往」——只经浏览 / 系统选择器 / 最近目录选', () => {
  const src = readFileSync(new URL('../src/client/views/project/project-dir-picker.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /data-dir-picker-path|data-project-new-path|data-project-new-go/u, '不得再有路径框或「前往」锚点')
  assert.doesNotMatch(src, /pathInput|setPathInput/u, '不得再有路径输入状态')
  // 组件里唯一的文本框是浏览器里「新建文件夹」的名字（不是路径）
  const textInputs = [...src.matchAll(/<input type="text"[^>]*>/gu)].map(m => m[0])
  assert.equal(textInputs.length, 1, `只允许新建文件夹的名字框：\n${textInputs.join('\n')}`)
  assert.match(textInputs[0] ?? '', /data-dir-mkdir-name/u)
  const copy = JSON.stringify(NEW_PROJECT_COPY)
  assert.doesNotMatch(copy, /粘贴目录|回车前往|完整路径/u, '文案不再引导用户粘贴路径')
  assert.doesNotMatch(NEW_PROJECT_COPY.noPicker, /粘贴/u)
})

test('BUG-20261201001：同机判定只认回环地址（localhost / 127.x / ::1）；tailnet、局域网、机器名一律按别的电脑', () => {
  for (const h of ['localhost', 'LOCALHOST', 'app.localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]']) assert.equal(sameMachineOf(h), true, h)
  for (const h of ['remote-lab', 'remote-lab.example.ts.net', '100.64.0.1', '192.168.1.5', '', '127.0.0.1.example.com']) assert.equal(sameMachineOf(h), false, h)
})

test('BUG-20261201001：机器说明——标题写主机名（WSL 带发行版）；别的电脑上打开同一行接短提示、悬停提示点名运行时机器；同机不多说', () => {
  const lab = { hostname: 'remote-lab', drives: [] }
  const gp = { hostname: 'dev-wsl', wsl: { distro: 'Ubuntu-26.04' }, drives: [{ letter: 'C', path: '/mnt/c' }] }
  assert.equal(hostLabelOf(lab), 'remote-lab')
  assert.equal(hostLabelOf(gp), 'dev-wsl · WSL Ubuntu-26.04')
  assert.equal(hostLabelOf({ hostname: 'h', wsl: {}, drives: [] }), 'h · WSL')
  assert.deepEqual(hostNoticeOf(gp, true), { title: 'dev-wsl · WSL Ubuntu-26.04 上的目录' })
  const remote = hostNoticeOf(lab, false)
  assert.equal(remote.title, 'remote-lab 上的目录')
  assert.equal(remote.remote, '不是你现在这台电脑的', '同一行的短提示')
  assert.match(remote.remoteHint ?? '', /别的电脑/u)
  assert.match(remote.remoteHint ?? '', /remote-lab 上的目录/u)
  assert.match(remote.remoteHint ?? '', /Orkest 和成员都在 remote-lab 上干活/u)
})

test('BUG-20261201001：「Windows 盘」入口只在运行时是 WSL 且浏览器同机时给', () => {
  const gp = { hostname: 'dev-wsl', wsl: { distro: 'Ubuntu-26.04' }, drives: [{ letter: 'C', path: '/mnt/c' }, { letter: 'D', path: '/mnt/d' }] }
  assert.deepEqual(drivesShownOf(gp, true), gp.drives)
  assert.deepEqual(drivesShownOf(gp, false), [], '别的电脑上打开：那是运行时那台机器的盘，不给入口')
  assert.deepEqual(drivesShownOf({ hostname: 'remote-lab', drives: [] }, true), [])
  assert.deepEqual(drivesShownOf(undefined, true), [])
})
