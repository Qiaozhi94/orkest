import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { VisualSceneCapture } from './f056-visual-capture.ts'
import { decodePng, sha256Hex, SIGNED_F056_REQUIRED_SCENARIOS } from './f056-visual-verifier.ts'
import type { VisualManifest } from './f056-visual-verifier.ts'

interface SceneDigest {
  readonly window: string
  readonly workface: string
  readonly fontFamily: string
}

export interface ReactSnapshot {
  readonly manifestDigest: string
  readonly scenes: Readonly<Record<string, SceneDigest>>
}

export interface ApprovedReactSnapshot extends ReactSnapshot {
  readonly approvedReactCommit: string
  readonly approval: string
}

export function reactSnapshot(manifest: VisualManifest, captures: ReadonlyMap<string, VisualSceneCapture>): ReactSnapshot {
  assert.equal(manifest.allowedDiffPixels, 0)
  assert.deepEqual(manifest.scenarios.map(scene => scene.id).sort(), [...SIGNED_F056_REQUIRED_SCENARIOS].sort(), 'F056 必测场景缺失或重复')
  const scenes = Object.fromEntries(manifest.scenarios.map(scene => {
    const capture = captures.get(scene.id)
    assert.ok(capture, scene.id + ' 未采集')
    const window = decodePng(capture.windowPng)
    const workface = decodePng(capture.png)
    assert.deepEqual({ width: window.width, height: window.height }, scene.viewport, scene.id)
    assert.equal(workface.width, scene.netWidth, scene.id)
    return [scene.id, {
      window: sha256Hex(Buffer.from(window.rgba)),
      workface: sha256Hex(Buffer.from(workface.rgba)),
      fontFamily: capture.fontFamily,
    }]
  }))
  return { manifestDigest: sha256Hex(Buffer.from(JSON.stringify(manifest))), scenes }
}

export function reactBaselineDifferences(approved: ApprovedReactSnapshot, actual: ReactSnapshot): string[] {
  assert.match(approved.approvedReactCommit, /^[a-f0-9]{40}$/u)
  assert.ok(approved.approval.trim(), 'React 视觉基准缺少确认记录')
  const changed = actual.manifestDigest === approved.manifestDigest ? [] : ['F056 场景清单或环境约定已变更']
  assert.deepEqual(Object.keys(approved.scenes).sort(), [...SIGNED_F056_REQUIRED_SCENARIOS].sort(), '已确认的基准缺少必测场景')
  for (const [id, view] of Object.entries(actual.scenes)) {
    const reference = approved.scenes[id]
    assert.ok(reference, id + ' 缺少已确认的 React 基准')
    if (reference.window !== view.window || reference.workface !== view.workface || reference.fontFamily !== view.fontFamily) {
      changed.push(id)
    }
  }
  return changed
}

const surfaceNames: Readonly<Record<string, string>> = {
  'task-room': '任务会话', 'task-overview': '任务概览', 'task-new': '新建任务', 'task-acceptance': '任务验证', 'task-resources': '任务资源',
  threads: '新建独立会话', 'threads-overview': '独立会话概览', 'threads-room': '独立会话',
  'project-overview': '项目概览', 'project-files': '项目文件', 'project-settings': '项目设置',
  settings: '宿主设置', inbox: '收件箱', runtime: '运行时', search: '搜索',
}
const modeNames: Readonly<Record<string, string>> = { standard: '标准', inspect: '检视', focus: '专注', drawer: '抽屉', 'dual-pane': '双栏', tiered: '分级' }

/** 单文件归档截取正式入口的整窗，只嵌入隔离样本中的像素和版本摘要。 */
export function archiveReactPages(
  directory: string, manifest: VisualManifest, captures: ReadonlyMap<string, VisualSceneCapture>,
  snapshot: ReactSnapshot, changed: readonly string[],
): string {
  const rows = manifest.scenarios.map(scene => {
    const mode = scene.id.includes('notify-send') ? '通知与发送' : modeNames[scene.mode]
    const name = [surfaceNames[scene.surface], mode, scene.viewport.width + 'px', scene.theme === 'dark' ? '深色' : '浅色'].filter(Boolean).join(' · ')
    return { id: scene.id, name, image: captures.get(scene.id)!.windowPng.toString('base64') }
  })
  const metadata = JSON.stringify({ ...snapshot, changed }).replaceAll('<', '\\u003c')
  const payload = JSON.stringify(rows).replaceAll('<', '\\u003c')
  const now = new Date().toISOString()
  const file = join(directory, `f056-${now.replace(/[:.]/gu, '-')}-${randomUUID().slice(0, 8)}.html`)
  mkdirSync(directory, { recursive: true })
  writeFileSync(file, `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>F056 · React 页面归档</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f1f4f8;color:#172b43;font:16px/1.55 system-ui,sans-serif}
main{max-width:1600px;margin:auto;padding:clamp(14px,3vw,36px)}h1{margin:0;font-size:clamp(24px,4vw,36px)}
p{margin:.4em 0 1em}nav{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}
select,button{border:1px solid #b6c4d5;border-radius:8px;background:white;padding:8px 12px;font:inherit;color:inherit}
select{flex:1;min-width:min(100%,240px)}:focus-visible{outline:3px solid #2258a2;outline-offset:2px}
figure{margin:0;background:white;border:1px solid #c4cfde;border-radius:8px;overflow:hidden}
figcaption{padding:8px 14px}img{display:block;width:auto;max-width:100%;height:auto;margin:auto}
footer{margin-top:14px;overflow-wrap:anywhere;font-size:14px}
</style><main>
<h1>F056 · React 页面归档</h1>
<p>正式入口 · ${rows.length} 个整窗场景。使用隔离样本，页面可离线查看。</p>
<nav><button id="prev" type="button">← 上一项</button><select aria-label="选择归档场景"></select>
<button id="next" type="button">下一项 →</button><button id="metadata" type="button">下载截图摘要</button></nav>
<figure><figcaption aria-live="polite"></figcaption><img></figure>
<footer>归档时间 ${now} · 样本 ${manifest.fixtureVersion} · 较冻结基准有变化的项目 ${changed.length}</footer>
</main><script id="snapshot" type="application/json">${metadata}</script><script>
const rows=${payload}
const select=document.querySelector('select')
rows.forEach((row,i)=>select.add(new Option(row.name,i)))
function show(i) {
  select.selectedIndex=(i+rows.length)%rows.length
  const row=rows[select.selectedIndex]
  document.querySelector('figcaption').textContent=row.name
  const image=document.querySelector('img')
  image.src='data:image/png;base64,'+row.image
  image.alt=row.name
}
select.onchange=()=>show(select.selectedIndex)
document.querySelector('#prev').onclick=()=>show(select.selectedIndex-1)
document.querySelector('#next').onclick=()=>show(select.selectedIndex+1)
document.querySelector('#metadata').onclick=()=>{
  const url=URL.createObjectURL(new Blob([document.querySelector('#snapshot').textContent],{type:'application/json'}))
  const link=document.createElement('a')
  link.href=url
  link.download='f056-react-snapshot.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
show(0)
</script></html>`, { flag: 'wx' })
  return file
}
