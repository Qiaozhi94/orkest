/**
 * F056-CODE-016 回归测试：独立基线像素级视觉验收器与五项反向变异（位移/字体/原生控件/遮挡/缺场景）全拦截。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { compareVisualCapture, diffPngBuffers, encodePng, SIGNED_F056_REQUIRED_SCENARIOS, verifyVisualSuite, sha256Hex } from '../../e2e/support/f056-visual-verifier.ts'
import { reactBaselineDifferences } from '../../e2e/support/f056-react-archive.ts'
import type { ApprovedReactSnapshot } from '../../e2e/support/f056-react-archive.ts'
import type { ScenarioCapture, VisualManifest } from '../../e2e/support/f056-visual-verifier.ts'

function solidPng(w: number, h: number, r: number, g: number, b: number, mutatePixel?: [number, number]): Buffer {
  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r
    rgba[i * 4 + 1] = g
    rgba[i * 4 + 2] = b
    rgba[i * 4 + 3] = 255
  }
  if (mutatePixel !== undefined) {
    const [mx, my] = mutatePixel
    const off = (my * w + mx) * 4
    rgba[off] = 255 - r
  }
  return encodePng(w, h, rgba)
}

test('F056-CODE-016：同一验收器校验独立基线、allowedDiffPixels=0 及全部五项反向变异', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'f056-vis-'))
  try {
    const manifest: VisualManifest = {
      version: 'test-v1',
      environment: { browser: 'fixture', locale: 'en', timezone: 'UTC', dpr: 1, clock: '2026-01-01', fonts: {} },
      designSourceCommit: '4490091d',
      fixtureVersion: 'dual-project-v1',
      allowedDiffPixels: 0,
      requiredMutations: ['shift-button-1px', 'wrong-font-family', 'native-select-replacement', 'transparent-overlay-hit-block', 'drop-required-scenario'],
      scenarios: [
        { id: 'sc-1', surface: 'task-room', mode: 'standard', theme: 'dark', viewport: { width: 8, height: 8 }, netWidth: 8, captureRegion: '[data-orkest-workbench]' },
        { id: 'sc-2', surface: 'settings', mode: 'dialog', theme: 'light', viewport: { width: 8, height: 8 }, netWidth: 8, captureRegion: '[role="dialog"]' },
      ],
    }

    const base1 = solidPng(8, 8, 20, 30, 40)
    const base2 = solidPng(8, 8, 240, 240, 240)
    const cleanCaptures = new Map<string, ScenarioCapture>([
      ['sc-1', { id: 'sc-1', png: base1, fontFamily: 'Inter, sans-serif', nativeSelectLeaks: 0, hitChecks: [{ label: 'send', width: 32, height: 32, inside: true, hitTag: 'BUTTON' }] }],
      ['sc-2', { id: 'sc-2', png: base2, fontFamily: 'Inter, sans-serif', nativeSelectLeaks: 0, hitChecks: [] }],
    ])

    const requiredScenarioIds = ['sc-1', 'sc-2']
    const scenarios = Object.fromEntries([...cleanCaptures].map(([id, cap]) => {
      writeFileSync(path.join(tmpDir, id + '.png'), cap.png)
      return [id, { width: 8, height: 8, fontFamily: cap.fontFamily, sha256: sha256Hex(cap.png) }]
    }))
    const meta = { version: manifest.version, scenarios, manifestSha256: sha256Hex(Buffer.from(JSON.stringify(manifest))) }
    const writeMeta = (entry: object) => writeFileSync(path.join(tmpDir, 'meta.json'), JSON.stringify(entry))
    const verify = (m: VisualManifest) => verifyVisualSuite(m, tmpDir, cleanCaptures, { requiredScenarioIds }).ok
    writeMeta(meta)
    assert.equal(verify(manifest), false, '缺少独立审定记录')
    writeMeta({ ...meta, designReview: 'test-only', scenarios: { ...scenarios, 'sc-1': { ...scenarios['sc-1'], width: 7 } } })
    assert.equal(verify(manifest), false, '签署净宽与图像不符')
    writeMeta({ ...meta, designReview: 'test-only' })
    assert.equal(verify({ ...manifest, environment: { ...manifest.environment!, clock: '2026-01-02' } }), false)
    assert.equal(verify({ ...manifest, allowedDiffPixels: 1 }), false)
    const { environment, ...unbound } = manifest
    assert.ok(environment)
    assert.equal(verify(unbound), false)
    assert.equal(verifyVisualSuite(manifest, tmpDir, cleanCaptures, { requiredScenarioIds }).ok, true)
    assert.equal(verifyVisualSuite(manifest, tmpDir, cleanCaptures, { requiredScenarioIds }).ok, true)

    // 变异 1：单像素位移 / 偏移 → pixel_diff > allowedDiffPixels (0)
    const shifted = new Map(cleanCaptures)
    shifted.set('sc-1', { ...cleanCaptures.get('sc-1')!, png: solidPng(8, 8, 20, 30, 40, [3, 3]) })
    // 未提供基准包时仍要准确识别实装变异，移除后不留假阳性。
    assert.deepEqual(compareVisualCapture(cleanCaptures.get('sc-1')!, shifted.get('sc-1')!).map(f => f.kind), ['pixel_diff'])
    assert.deepEqual(compareVisualCapture(cleanCaptures.get('sc-1')!, cleanCaptures.get('sc-1')!), [])
    const rShift = verifyVisualSuite(manifest, tmpDir, shifted, { requiredScenarioIds })
    assert.equal(rShift.ok, false)
    assert.equal(rShift.failures.some(f => f.kind === 'pixel_diff' && f.diffPixels === 1), true)
    assert.equal(diffPngBuffers(base1, shifted.get('sc-1')!.png).diffPixels, 1)

    // 变异 2：换错字体 → font_mismatch
    const wrongFont = new Map(cleanCaptures)
    wrongFont.set('sc-1', { ...cleanCaptures.get('sc-1')!, fontFamily: 'serif' })
    const rFont = verifyVisualSuite(manifest, tmpDir, wrongFont, { requiredScenarioIds })
    assert.equal(rFont.ok, false)
    assert.equal(rFont.failures.some(f => f.kind === 'font_mismatch'), true)

    // 变异 3：原生 <select> 替代宿主控件 → native_select_leak
    const nativeLeak = new Map(cleanCaptures)
    nativeLeak.set('sc-1', { ...cleanCaptures.get('sc-1')!, nativeSelectLeaks: 1 })
    const rNative = verifyVisualSuite(manifest, tmpDir, nativeLeak, { requiredScenarioIds })
    assert.equal(rNative.ok, false)
    assert.equal(rNative.failures.some(f => f.kind === 'native_select_leak'), true)

    // 变异 4：透明遮罩挡住发送键 → hit_blocked
    const blocked = new Map(cleanCaptures)
    blocked.set('sc-1', { ...cleanCaptures.get('sc-1')!, hitChecks: [{ label: 'send', width: 32, height: 32, inside: false, hitTag: 'DIV' }] })
    const rHit = verifyVisualSuite(manifest, tmpDir, blocked, { requiredScenarioIds })
    assert.equal(rHit.ok, false)
    assert.equal(rHit.failures.some(f => f.kind === 'hit_blocked'), true)

    // 变异 5a：删除采集项 → missing_scenario
    const dropped = new Map(cleanCaptures)
    dropped.delete('sc-2')
    const rDrop = verifyVisualSuite(manifest, tmpDir, dropped, { requiredScenarioIds })
    assert.equal(rDrop.ok, false)
    assert.deepEqual(rDrop.missingScenarios, ['sc-2'])

    // 变异 5b（Round 2 复现）：真实从 manifest.scenarios 删除必测场景 → 必须被独立签署集合判红
    const shrunkManifest: VisualManifest = { ...manifest, scenarios: manifest.scenarios.filter(s => s.id !== 'sc-2') }
    const rShrunk = verifyVisualSuite(shrunkManifest, tmpDir, cleanCaptures, { requiredScenarioIds })
    assert.equal(rShrunk.ok, false)
    assert.equal(rShrunk.failures.some(f => f.kind === 'manifest_missing_required' && f.scenarioId === 'sc-2'), true)

    // 变异 6：静默替换基线 PNG 而未更新签署 SHA-256 摘要 → baseline_checksum_mismatch
    writeFileSync(path.join(tmpDir, 'sc-1.png'), solidPng(8, 8, 99, 99, 99))
    const rTamper = verifyVisualSuite(manifest, tmpDir, cleanCaptures, { requiredScenarioIds })
    assert.equal(rTamper.ok, false)
    assert.equal(rTamper.failures.some(f => f.kind === 'baseline_checksum_mismatch' && f.scenarioId === 'sc-1'), true)
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('F056-CODE-016：仓库真实 manifest 覆盖全部设计签署必测场景（含非试点交付页），删除 task-room-focus-1440-dark 必失败且验收脚本严禁生成基线', () => {
  const manifestPath = fileURLToPath(new URL('../../e2e/support/f056-visual-manifest.json', import.meta.url))
  const baselineDir = fileURLToPath(new URL('../../e2e/support/f056-visual-baselines', import.meta.url))
  const specPath = fileURLToPath(new URL('../../e2e/workbench-layout.spec.ts', import.meta.url))
  const realManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as VisualManifest
  const specSrc = readFileSync(specPath, 'utf8')

  // 生成与验收严格分离：验收 spec 不得含 writeVisualBaselines / ORKEST_UPDATE_VISUAL_BASELINES
  assert.doesNotMatch(specSrc, /writeVisualBaselines|ORKEST_UPDATE_VISUAL_BASELINES/u, '视觉验收用例不得内联基线生成逻辑')

  // 覆盖试点与交付页（任务概览 / 会话面 / 项目概览等）
  for (const id of ['task-overview-1440-dark', 'threads-surface-1440-dark', 'project-overview-1440-dark', 'task-room-focus-1440-dark']) {
    assert.equal(SIGNED_F056_REQUIRED_SCENARIOS.includes(id), true)
    assert.equal(realManifest.scenarios.some(s => s.id === id), true)
  }

  // 真实从 manifest.scenarios 删除 task-room-focus-1440-dark：独立签署集合校验必失败
  const shrunkReal: VisualManifest = {
    ...realManifest,
    scenarios: realManifest.scenarios.filter(s => s.id !== 'task-room-focus-1440-dark'),
  }
  const report = verifyVisualSuite(shrunkReal, baselineDir, new Map())
  assert.equal(report.ok, false)
  assert.equal(report.failures.some(f => f.kind === 'manifest_missing_required' && f.scenarioId === 'task-room-focus-1440-dark'), true)
})

test('F056-CODE-016：交付面不能只截空壳或用内容遮罩，基线工具不得启动实装', () => {
  const src = (name: string) => readFileSync(new URL('../../e2e/support/' + name, import.meta.url), 'utf8')
  const capture = src('f056-visual-capture.ts')
  assert.doesNotMatch(capture, /\bmask\s*:|maskLocators/u)
  assert.match(capture, /data-project-overview/u)
  assert.match(capture, /data-accept-stage/u)
  assert.doesNotMatch(src('generate-f056-visual-baselines.ts'), /startDsh|captureF056VisualScenario|chromium.launch/u)
  const manifest = JSON.parse(src('f056-visual-manifest.json')) as VisualManifest
  const widths = (name: string) => manifest.scenarios.filter(s => s.surface === name && s.viewport.width === 1440).map(s => s.netWidth)
  assert.deepEqual(widths('settings'), [1024, 1024])
  assert.equal(manifest.designSourceCommit, '2158f395')
  assert.match(capture, /await waitRoom\(page\)/u)
  assert.match(src('room-design/verify.ts'), /data-dispatch-row/u)
  assert.match(capture, /data-ntf-row/u)
  assert.deepEqual(widths('inbox'), [416])
  for (const surface of ['project-files', 'project-settings', 'task-acceptance', 'task-resources', 'task-new', 'threads-overview', 'runtime', 'inbox', 'search']) {
    assert.ok(manifest.scenarios.some(s => s.surface === surface && SIGNED_F056_REQUIRED_SCENARIOS.includes(s.id)), surface)
  }
})

test('F056 React 归档：冻结摘要可复验，变化或清单损坏仍会被发现', () => {
  const approved = JSON.parse(readFileSync(new URL('../../e2e/support/f056-react-baseline.json', import.meta.url), 'utf8')) as ApprovedReactSnapshot
  const manifest = JSON.parse(readFileSync(new URL('../../e2e/support/f056-visual-manifest.json', import.meta.url), 'utf8')) as VisualManifest
  const snapshot = { manifestDigest: sha256Hex(Buffer.from(JSON.stringify(manifest))), scenes: approved.scenes }
  assert.deepEqual(reactBaselineDifferences(approved, snapshot), [])
  const id = 'task-room-focus-1440-dark'
  const scene = approved.scenes[id]!
  assert.deepEqual(reactBaselineDifferences(approved, {
    ...snapshot,
    scenes: { ...snapshot.scenes, [id]: { ...scene, workface: '0'.repeat(64) } },
  }), [id])
  assert.notEqual(reactBaselineDifferences(approved, { ...snapshot, manifestDigest: '0'.repeat(64) }).length, 0)
  const incomplete = Object.fromEntries(Object.entries(approved.scenes).filter(([key]) => key !== id))
  assert.throws(() => reactBaselineDifferences({ ...approved, scenes: incomplete }, snapshot), /缺少必测场景/u)
})

test('F056-CODE-035：仅第二轮不同时按需保留对照、实测和差异图', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'f056-diff-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const artifacts = path.join(root, 'second')
  const expected: ScenarioCapture = {
    id: 'sc', png: solidPng(8, 8, 20, 30, 40), fontFamily: 'sans-serif', nativeSelectLeaks: 0, hitChecks: [],
  }
  const second = { ...expected, png: solidPng(8, 8, 20, 30, 40, [3, 3]) }

  assert.deepEqual(compareVisualCapture(expected, expected, () => artifacts), [])
  assert.equal(existsSync(artifacts), false)
  const failures = compareVisualCapture(expected, second, () => artifacts)
  assert.equal(failures[0]?.diffPixels, 1)
  assert.deepEqual(readFileSync(path.join(artifacts, 'sc.expected.png')), expected.png)
  assert.deepEqual(readFileSync(path.join(artifacts, 'sc.actual.png')), second.png)
  assert.deepEqual(readFileSync(path.join(artifacts, 'sc.diff.png')), diffPngBuffers(expected.png, second.png).diffPng)
})
