/**
 * F042 [TEST] T901（`US-001`，`AC-001` / `AC-002`）—— 粘贴各种形式的路径建项目（验收轨，先于 T006 / T011 立红灯）。
 *
 * BUG-20261201001（用户 2026-12-01：不许用户自行粘贴，只能打开选择器选目录）：界面上没有路径输入框了，各种写法的规整与按原因拒绝
 * 只经服务端接口验（`inspectProjectDir` / `createProject` 仍收原文路径，API 调用方用得到）；界面一侧改验「没有粘贴框、选择器写明是哪台
 * 机器上的目录、选到不能用的目录写明原因」。
 *
 * 只依据 spec FR-001 / FR-002 / FR-003 / IR-001 / IR-002 与公开 Remote `orkestProjects/*`，不读产品实现。
 * 真机 e2e，`ORKEST_E2E=1` 才跑；起 dsh 一律隔离：`DSH_HOME=$(mktemp -d)`、`ORKEST_E2E_PROFILE` 用独立名（见 e2e/README.md）。
 * dsh 子进程继承本测试进程的环境，所以服务端看到的 `WSL_DISTRO_NAME` / `HOME` 与这里相同。
 *
 * ## 锚点契约（给实现轨；本文件用到的全部 `data-*`）
 *
 * 沿用（BUG-20261109002 / F012 已有）：
 * - `[data-project-new]` 左栏「新建项目」按钮；`[data-project-new-form]` 新建对话框；`[data-project-new-title]` 名称输入框；
 *   `[data-project-new-submit]` 创建按钮（不能创建时 disabled）；`[data-project-new-cancel]` 取消。
 * - `[data-project-pick="<projectId>"]` 左栏项目行；`[data-project-surface]` 项目面。
 *
 * F042 新增（三入口共用的目录选择组件，FR-003 / UX-002；T904 同一组锚点）：
 * - `[data-dir-picker="<entry>"]` 目录选择组件的根，`entry` ∈ `create` | `add_repo` | `set_primary`（与 `inspectProjectDir` 的 `entry` 同值）。
 * - （BUG-20261201001 删去）`[data-dir-picker-path]` 粘贴路径输入框——本文件断言它**不存在**。
 * - `[data-dir-host="<主机名>"]` 目录选择写明的运行时机器；`[data-dir-host-remote]` 只在网页不是经回环地址打开时出现；
 *   `[data-dir-drive="<盘符>"]` WSL 且同机时的「Windows 盘」入口（`title` 是挂载点）。
 * - `[data-dir-picker-selected="<真实路径>"]` 检查通过后的已选目录，**属性值是规整后的服务端真实路径**（`inspectProjectDir` 的 `resolved_path`），
 *   不是用户粘贴的原文。
 * - `[data-dir-picker-reason="<拒绝码>"]` 检查被拒时显示原因的元素，属性值是 FR-002 码表里的码（`dangerous_root`、`wsl_other_distro` …），
 *   元素文本是给用户看的文案（UX-001：不含内部码）。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import path from 'node:path'

import type { Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import { listProjects, openProjects } from './support/project-f042.ts'
import { browseTo, chooseDir } from './support/dir-picker.ts'
import { callRemote } from './support/remote.ts'

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orkest-f042-paths-')))
/** BUG-20261201001：模拟「网页在别的电脑上打开」的主机名——dsh 信任它，用例的浏览器把它解析到 127.0.0.1。 */
const REMOTE_NAME = 'orkest-remote.test'
// BUG-20261201001：dsh 的主目录指到用例根目录，目录选择从这里浏览（e2e/support/dir-picker.ts）
const env = useEnv({ processEnv: { HOME: root }, trustedHostNames: [REMOTE_NAME] })
const sealed = path.join(root, 'sealed')
after(() => {
  if (existsSync(sealed)) chmodSync(sealed, 0o755)
  rmSync(root, { recursive: true, force: true })
})

/**
 * spec FR-001「WSL 判定」：`WSL_DISTRO_NAME` 存在即 WSL 且取它为发行版名；否则 `/proc/sys/fs/binfmt_misc/WSLInterop` 存在、
 * 或 `/proc/sys/kernel/osrelease` 含 `microsoft`（不区分大小写）即 WSL、发行版未知；都不是即非 WSL。
 */
function wslOf(): { readonly distro?: string } | null {
  const name = process.env.WSL_DISTRO_NAME
  if (name !== undefined && name !== '') return { distro: name }
  if (existsSync('/proc/sys/fs/binfmt_misc/WSLInterop')) return {}
  try { if (/microsoft/iu.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'))) return {} } catch { /* 读不到即非 WSL 迹象 */ }
  return null
}
const wsl = wslOf()
const distro = wsl?.distro
/** 当前发行版不明时，UNC 换算类用例跳过的原因（写明，不静默通过）；不明时由「他发行版」用例改断言对应的拒绝码。 */
const noDistro = distro !== undefined ? undefined
  : wsl === null
    ? '非 WSL 环境（WSL_DISTRO_NAME 未设、/proc 无 WSL 迹象）：UNC 换算建项目不适用；「他发行版」用例改断言 unc_unsupported'
    : 'WSL 但测试进程取不到 WSL_DISTRO_NAME：UNC 换算建项目不适用；「他发行版」用例改断言 wsl_distro_unknown'
const OTHER_DISTRO = 'Debian-F042-Other'

/** Linux 绝对路径 → `\\<host>\<发行版><反斜杠路径>`。 */
const unc = (host: string, name: string, linux: string): string => `\\\\${host}\\${name}${linux.replaceAll('/', '\\')}`

function dir(name: string): string {
  const d = path.join(root, name)
  mkdirSync(d, { recursive: true })
  return d
}

interface Rejected { readonly ok: false; readonly code: string; readonly message?: string }
const rejectedCode = (v: unknown): string | undefined => (typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false ? (v as Rejected).code : undefined)

/** IR-002：`inspectProjectDir`（缺省 entry = create）对粘贴原文的检查结果。 */
async function inspect(page: Page, pasted: string): Promise<{ readonly code?: string; readonly resolved?: string }> {
  const out = await callRemote<unknown>(page, 'orkestProjects/inspectProjectDir', { input: { path: pasted } })
  const code = rejectedCode(out)
  if (code !== undefined) return { code }
  return { resolved: (out as { resolved_path?: string }).resolved_path }
}

/**
 * 一条「能建成」的旅程（BUG-20261201001 起界面没有粘贴框，规整只经服务端接口）：Remote 检查 → `createProject` 带原文 →
 * 主目录记录为真实路径。
 */
async function createByPaste(pasted: string, real: string, title: string): Promise<void> {
  const page = await env.current.open()
  const checked = await inspect(page, pasted)
  assert.equal(checked.code, undefined, `inspectProjectDir(${JSON.stringify(pasted)}) 应可用，实际被拒：${checked.code ?? ''}`)
  assert.equal(checked.resolved, real, 'resolved_path 是规整后的真实路径（IR-002）')
  const made = await callRemote<unknown>(page, 'orkestProjects/createProject', { input: { title, path: pasted, idempotencyKey: `f042-${title}-${String(Date.now())}` } })
  assert.equal(rejectedCode(made), undefined, `createProject(${JSON.stringify(pasted)}) 应建成`)
  assert.equal((await listProjects(page)).find(p => p.title === title)?.primary?.resolved_path, real, `主目录记录是 Linux 真实路径，不是原文 ${JSON.stringify(pasted)}`)
  await page.close()
}

/** 一条「建不成」的旅程：Remote 检查与写入口都按码拒绝、不写记录；返回给用户看的原因文案（服务端说明经界面原因表）。 */
async function rejectByPaste(pasted: string, code: string): Promise<string> {
  const page = await env.current.open()
  const checked = await callRemote<unknown>(page, 'orkestProjects/inspectProjectDir', { input: { path: pasted } })
  assert.equal(rejectedCode(checked), code, `inspectProjectDir(${JSON.stringify(pasted)}) 应以 ${code} 拒绝，实际：${rejectedCode(checked) ?? '可用'}`)
  const before = (await listProjects(page)).length
  const written = await callRemote<unknown>(page, 'orkestProjects/createProject', { input: { title: `f042-reject-${code}`, path: pasted, idempotencyKey: `f042-${code}-${String(Date.now())}` } })
  assert.equal(rejectedCode(written), code, `createProject 与检查同码拒绝（四入口共用，IR-001）`)
  assert.equal((await listProjects(page)).length, before, '被拒不写记录')
  await page.close()
  const text = (checked as Rejected).message ?? ''
  assert.notEqual(text.trim(), '', '原因有文案')
  assert.equal(text.includes(code), false, `文案不含内部码（UX-001）：${text}`)
  return text
}

test('Linux 路径（经符号链接）：建成，主目录记录为真实路径（AC-001 / AC-002）', { skip: SKIP }, async () => {
  const real = dir('linux-real')
  const link = path.join(root, 'linux-link')
  symlinkSync(real, link)
  await createByPaste(link, real, 'f042-linux')
})

test('\\\\wsl.localhost\\<当前发行版>\\…：换算为 Linux 真实路径并建成（US-001 场景 1）', { skip: SKIP ?? noDistro }, async () => {
  const real = dir('wsl-localhost')
  await createByPaste(unc('wsl.localhost', distro ?? '', real), real, 'f042-wsl-localhost')
})

test('\\\\wsl$\\<当前发行版（大小写不同）>\\…\\（末尾分隔符）：换算并建成（FR-001 第 3、4、7 步）', { skip: SKIP ?? noDistro }, async () => {
  const real = dir('wsl-dollar')
  await createByPaste(`${unc('wsl$', (distro ?? '').toLowerCase(), real)}\\`, real, 'f042-wsl-dollar')
})

test('file:///…（百分号编码、首尾空白与引号）：规整后建成（FR-001 第 1、2 步）', { skip: SKIP }, async () => {
  const real = dir('file url dir')
  await createByPaste(`  "file://${real.split('/').map(encodeURIComponent).join('/')}"  `, real, 'f042-file-url')
})

test('别的发行版的 UNC 路径：写明两个发行版，不能创建（US-001 场景 2）', { skip: SKIP }, async () => {
  const pasted = unc('wsl.localhost', OTHER_DISTRO, '/home/u/repo')
  if (distro === undefined) {
    // 取不到当前发行版：按 FR-001 第 4 步，WSL 下是 wsl_distro_unknown，非 WSL 是 unc_unsupported（理由见 noDistro）。
    await rejectByPaste(pasted, wsl === null ? 'unc_unsupported' : 'wsl_distro_unknown')
    return
  }
  const text = await rejectByPaste(pasted, 'wsl_other_distro')
  assert.match(text, new RegExp(OTHER_DISTRO.replaceAll('.', '\\.'), 'u'), '写出粘贴路径所属的发行版')
  assert.match(text, new RegExp(distro.replaceAll('.', '\\.'), 'u'), '写出 Orkest 运行的发行版')
})

test('盘符路径：写明通常是 /mnt/c/… 并给出换算后的路径，不能创建（US-001 场景 3）', { skip: SKIP }, async () => {
  const text = await rejectByPaste('C:\\Users\\u\\repo', 'windows_drive_path')
  assert.match(text, /\/mnt\/c\/Users\/u\/repo/u, '给出换算建议')
})

test('危险根目录：~ 本身与 /tmp 都按 dangerous_root 拒绝（FR-002）', { skip: SKIP }, async () => {
  await rejectByPaste('~', 'dangerous_root')
  await rejectByPaste('/tmp', 'dangerous_root')
})

test('不可读目录：按 path_not_readable 拒绝，不混报成不存在（FR-002）', { skip: SKIP }, async () => {
  const inner = path.join(dir('sealed'), 'inner')
  mkdirSync(inner)
  chmodSync(sealed, 0o000)
  try {
    await rejectByPaste(inner, 'path_not_readable')
  } finally {
    chmodSync(sealed, 0o755)
  }
})

test('BUG-20261201001：新建对话框没有路径输入框；目录选择写明运行时机器；选主目录本身写明原因、不能创建', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await openProjects(page)
  await page.click('[data-project-new]')
  const picker = page.locator('[data-dir-picker="create"]')
  await picker.waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-project-new-form] input[type="text"]:not([data-project-new-title]):not([data-project-new-description]):not([data-dir-mkdir-name])').count(), 0, '除名称、描述外没有文本框（不许粘贴路径）')
  assert.equal(await page.locator('[data-dir-picker-path], [data-project-new-path], [data-project-new-go]').count(), 0)
  const host = picker.locator('[data-dir-host]')
  await host.waitFor({ timeout: 10_000 })
  assert.equal(await host.getAttribute('data-dir-host'), hostname())
  assert.match(await host.innerText(), new RegExp(`${hostname().replaceAll('.', '\\.')}.* 上的目录`, 'u'))
  assert.equal(await picker.locator('[data-dir-host-remote]').count(), 0, '经回环地址打开即同机，不多说「别的电脑」')
  // WSL 下同机：「Windows 盘」入口的挂载点取自 /proc/mounts（本机没有 drvfs 挂载就不出现）
  const drives = await picker.locator('[data-dir-drive]').evaluateAll(els => els.map(e => [e.getAttribute('data-dir-drive'), e.getAttribute('title')]))
  if (wsl === null) assert.deepEqual(drives, [], '不在 WSL 里不给 Windows 盘入口')
  for (const [letter, mount] of drives) {
    assert.match(letter ?? '', /^[A-Z]$/u)
    assert.match(readFileSync('/proc/mounts', 'utf8'), new RegExp(` ${(mount ?? '').replaceAll(' ', '\\\\040')} `, 'u'), `${letter ?? ''}: 的挂载点在 /proc/mounts 里`)
  }
  // 选主目录本身：范围太大，写明原因、不能创建
  const home = root
  await browseTo(page, 'create', home, home)
  const reason = picker.locator('[data-dir-picker-reason="dangerous_root"]')
  await reason.waitFor({ timeout: 10_000 })
  assert.equal((await reason.innerText()).includes('dangerous_root'), false)
  assert.equal(await page.locator('[data-project-new-submit]').isDisabled(), true)
  await page.click('[data-project-new-cancel]')
  await page.close()
})

/** 对话框内容区有没有竖向滚动条、浏览列表可视高度（面包屑与工具行之外露出几行目录）。 */
async function dialogMetrics(page: Page): Promise<{ readonly scroll: number; readonly client: number; readonly list: number }> {
  return page.evaluate(() => {
    const box = document.querySelector('[role="dialog"].project-new-modal > .orkest-modal-content')
    const list = document.querySelector('[data-dir-picker="create"] [data-project-new-browser] .dir-list')
    return { scroll: box?.scrollHeight ?? -1, client: box?.clientHeight ?? -1, list: list?.clientHeight ?? -1 }
  })
}

test('BUG-20261201001：网页在别的电脑上打开（非回环主机名）写明是运行时机器的目录；回环打开不多说；两种情况 1280×720 选中后都不出滚动条、浏览列表露出两行以上', { skip: SKIP }, async () => {
  const { chromium } = await import('playwright')
  // 把假主机名解析到本机；去掉代理环境变量、不走代理（经本机代理时代理那头不认识这个名字，回 502）
  const direct = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => !/_proxy$/iu.test(k) && v !== undefined)) as Record<string, string>
  const browser = await chromium.launch({ env: direct, args: [`--host-resolver-rules=MAP ${REMOTE_NAME} 127.0.0.1`, '--no-proxy-server'] })
  // 即使测试临时根很短，也覆盖长路径在 720px 窗口里的布局。
  const target = dir(path.join('remote-workspace-with-a-long-directory-name', 'integration-test-fixtures-with-a-long-directory-name', 'picked-from-afar'))
  try {
    for (const remote of [true, false]) {
      const url = new URL(env.current.dsh.url)
      if (remote) url.hostname = REMOTE_NAME
      for (const viewport of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
        const label = `${remote ? '别的电脑' : '回环'} ${String(viewport.width)}×${String(viewport.height)}`
        const page = await browser.newPage({ viewport })
        try {
          await page.goto(url.href)
          await openProjects(page)
          await page.locator('[data-project-new]').first().click()
          const picker = page.locator('[data-dir-picker="create"]')
          const host = picker.locator('[data-dir-host]')
          await host.waitFor({ timeout: 10_000 })
          assert.equal(await host.getAttribute('data-dir-host-same'), String(!remote), label)
          if (remote) {
            assert.match(await picker.locator('[data-dir-host-remote]').innerText(), /不是你现在这台电脑的/u, label)
            assert.match(await host.getAttribute('title') ?? '', new RegExp(`Orkest 和成员都在 ${hostname().replaceAll('.', '\\.')} 上干活`, 'u'), `${label}：悬停提示点名运行时机器`)
            assert.equal(await picker.locator('[data-dir-drive]').count(), 0, `${label}：别的电脑上打开不给 Windows 盘入口`)
          } else {
            assert.equal(await picker.locator('[data-dir-host-remote]').count(), 0, label)
          }
          // 切换钮与机器说明同一行（不再单占一行）
          const sameRow = await page.evaluate(() => {
            const t = document.querySelector('[data-dir-picker="create"] [data-dir-host]')?.getBoundingClientRect()
            const b = document.querySelector('[data-dir-picker="create"] [data-dir-view-toggle]')?.getBoundingClientRect()
            return t !== undefined && b !== undefined && Math.abs((t.top + t.height / 2) - (b.top + b.height / 2)) <= 4
          })
          assert.ok(sameRow, `${label}：切换钮应与机器说明同一行`)
          await chooseDir(page, 'create', root, target)
          assert.match(await picker.locator('[data-dir-card-host]').innerText(), new RegExp(`在 ${hostname().replaceAll('.', '\\.')}`, 'u'))
          const m = await dialogMetrics(page)
          assert.ok(m.scroll <= m.client + 1, `${label}：对话框出现竖向滚动条（内容 ${String(m.scroll)}，可视 ${String(m.client)}）`)
          assert.ok(m.list >= 56, `${label}：浏览列表只露出 ${String(m.list)}px，不到两行`)
          if (!remote) {
            // WSL 且同机：点「Windows 盘」进到挂载点（盘根本身范围太大、可进不可选），再点子目录即选中
            const drive = picker.locator('[data-dir-drive]').first()
            if (viewport.width === 1440 && await drive.count() > 0) {
              const mount = await drive.getAttribute('title') ?? ''
              await drive.click()
              await picker.locator(`[data-project-new-browser] [data-dir-crumb="${mount}"][aria-current="location"]`).waitFor({ timeout: 20_000 })
              await picker.locator('[data-dir-picker-reason="dangerous_root"]').waitFor({ timeout: 10_000 })
              // 盘根下有系统目录读不了（如 `$Recycle.Bin`）：优先点 Users，没有就点第一个不以 `$` 开头的
              const names = await picker.locator('[data-project-new-browser] [data-dir-entry]').evaluateAll(els => els.map(e => e.getAttribute('data-dir-entry') ?? ''))
              const name = names.includes('Users') ? 'Users' : names.find(n => !n.startsWith('$')) ?? ''
              assert.notEqual(name, '', `${label}：${mount} 下没有可进的目录`)
              await picker.locator(`[data-project-new-browser] [data-dir-entry="${name}"]`).click()
              await picker.locator(`[data-project-new-browser] [data-dir-crumb="${path.join(mount, name)}"][aria-current="location"]`).waitFor({ timeout: 20_000 })
              await picker.locator(`[data-dir-picker-selected="${path.join(mount, name)}"]`).waitFor({ timeout: 20_000 })
            }
          }
          await page.locator('[data-project-new-cancel]').first().click()
        } finally { await page.close() }
      }
    }
  } finally { await browser.close() }
})
