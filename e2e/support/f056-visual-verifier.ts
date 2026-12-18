/**
 * F056-CODE-016 —— 真实像素级视觉基线验收器（纯 Node + node:zlib，无外部依赖）：
 *
 * - 解码标准 8-bit RGB / RGBA PNG 像素并逐像素对比锁定的 v2.0 原稿及其独立审定记录；
 * - 强制校验 `manifest.allowedDiffPixels`、必测场景全覆盖、计算字体一致、零未授权原生 `<select>` 泄漏与中心点命中无遮挡；
 * - 五项反向变异（位移 1px / 换错字体 / 原生控件替代 / 透明遮挡 / 删场景）全部经同一 `verifyVisualSuite` 验收器判红。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'

/**
 * F056-CODE-016：独立于 manifest 文件的交付必测场景集合（独立定稿包须涵盖全部场景）。
 * 从 `f056-visual-manifest.json` 删除任一项必测场景时，验收器独立核对此集合并立即判红。
 */
export const SIGNED_F056_REQUIRED_SCENARIOS: readonly string[] = [
  'task-room-standard-1440-dark',
  'task-room-standard-1440-light',
  'task-room-inspect-1440-dark',
  'task-room-focus-1440-dark',
  'task-room-notify-send-1366-dark',
  'task-room-drawer-390-dark',
  'task-room-drawer-390-light',
  'settings-dual-pane-1440-dark',
  'settings-dual-pane-1440-light',
  'settings-tiered-390-dark',
  'task-overview-1440-dark',
  'threads-surface-1440-dark',
  'project-overview-1440-dark',
  'task-new-1440-dark',
  'task-acceptance-1440-dark',
  'task-resources-1440-dark',
  'threads-overview-1440-dark',
  'threads-room-1440-dark',
  'project-files-1440-dark',
  'project-settings-1440-dark',
  'runtime-1440-dark',
  'inbox-1440-dark',
  'search-1440-dark',
] as const

export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

export interface VisualScenarioSpec {
  readonly id: string
  readonly surface: string
  readonly mode: string
  readonly theme: 'light' | 'dark'
  readonly viewport: { readonly width: number; readonly height: number }
  readonly netWidth: number
  readonly captureRegion: string
}

export interface VisualManifest {
  readonly environment?: { browser: string; browserArgs?: readonly string[]; locale: string; timezone: string; dpr: number; clock: string; fonts: Record<string, string> }
  readonly version: string
  readonly designSourceCommit: string
  readonly fixtureVersion: string
  readonly allowedDiffPixels: number
  readonly requiredMutations: readonly string[]
  readonly scenarios: readonly VisualScenarioSpec[]
}

export interface HitCheckSample {
  readonly label: string
  readonly width: number
  readonly height: number
  readonly inside: boolean
  readonly hitTag: string | null
}

export interface ScenarioCapture {
  readonly id: string
  readonly png: Buffer
  readonly fontFamily: string
  readonly nativeSelectLeaks: number
  readonly hitChecks: readonly HitCheckSample[]
}

export interface BaselineMeta {
  readonly version: string
  readonly manifestSha256?: string
  readonly designReview?: string
  readonly scenarios: Record<string, { readonly fontFamily: string; readonly width: number; readonly height: number; readonly sha256: string }>
}

export interface DecodedPng {
  readonly width: number
  readonly height: number
  readonly rgba: Uint8Array
}

export interface PixelDiffResult {
  readonly width: number
  readonly height: number
  readonly diffPixels: number
  readonly dimensionMismatch: boolean
  readonly diffPng?: Buffer
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/** 解码标准 8-bit RGB (colorType=2) 或 RGBA (colorType=6) PNG 为 RGBA 像素数组。 */
export function decodePng(buf: Buffer): DecodedPng {
  if (buf.length < 33 || buf.subarray(0, 8).compare(PNG_SIG) !== 0) {
    throw new Error('无效 PNG 文件头')
  }
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idatChunks: Buffer[] = []
  let offset = 8
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buf.subarray(offset + 8, offset + 8 + len)
    offset += 12 + len
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8] ?? 0
      colorType = data[9] ?? 0
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`不支持的 PNG 格式（bitDepth=${String(bitDepth)}, colorType=${String(colorType)}）`)
  }
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const raw = inflateSync(Buffer.concat(idatChunks))
  const unfilt = new Uint8Array(height * stride)
  let inPos = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++] ?? 0
    const rowOff = y * stride
    const prevOff = (y - 1) * stride
    for (let x = 0; x < stride; x++) {
      const v = raw[inPos++] ?? 0
      const a = x >= bpp ? (unfilt[rowOff + x - bpp] ?? 0) : 0
      const b = y > 0 ? (unfilt[prevOff + x] ?? 0) : 0
      const c = x >= bpp && y > 0 ? (unfilt[prevOff + x - bpp] ?? 0) : 0
      let recon = v
      if (filter === 1) recon = (v + a) & 0xff
      else if (filter === 2) recon = (v + b) & 0xff
      else if (filter === 3) recon = (v + ((a + b) >> 1)) & 0xff
      else if (filter === 4) recon = (v + paeth(a, b, c)) & 0xff
      unfilt[rowOff + x] = recon
    }
  }
  if (bpp === 4) return { width, height, rgba: unfilt }
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0, j = 0; i < unfilt.length; i += 3, j += 4) {
    rgba[j] = unfilt[i] ?? 0
    rgba[j + 1] = unfilt[i + 1] ?? 0
    rgba[j + 2] = unfilt[i + 2] ?? 0
    rgba[j + 3] = 255
  }
  return { width, height, rgba }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = (CRC_TABLE[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 4, 'ascii')
  const body = Buffer.concat([head.subarray(4), data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([head, data, crcBuf])
}

/** 将 RGBA 像素数组编码为无滤波 8-bit RGBA PNG（用于保存差异图与单测夹具）。 */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  const idat = deflateSync(raw)
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

/** 逐像素比对两张 PNG，返回差异像素数并在有差异时产出红标差异图。 */
export function diffPngBuffers(baselinePng: Buffer, actualPng: Buffer): PixelDiffResult {
  const base = decodePng(baselinePng)
  const act = decodePng(actualPng)
  if (base.width !== act.width || base.height !== act.height) {
    return {
      width: act.width,
      height: act.height,
      diffPixels: Math.max(base.width * base.height, act.width * act.height),
      dimensionMismatch: true,
    }
  }
  const total = base.width * base.height
  let diffPixels = 0
  const diffRgba = new Uint8Array(total * 4)
  for (let i = 0; i < total; i++) {
    const o = i * 4
    const same = base.rgba[o] === act.rgba[o]
      && base.rgba[o + 1] === act.rgba[o + 1]
      && base.rgba[o + 2] === act.rgba[o + 2]
      && base.rgba[o + 3] === act.rgba[o + 3]
    if (same) {
      diffRgba[o] = Math.floor((act.rgba[o] ?? 0) * 0.35)
      diffRgba[o + 1] = Math.floor((act.rgba[o + 1] ?? 0) * 0.35)
      diffRgba[o + 2] = Math.floor((act.rgba[o + 2] ?? 0) * 0.35)
      diffRgba[o + 3] = 255
    } else {
      diffPixels += 1
      diffRgba[o] = 255
      diffRgba[o + 1] = 32
      diffRgba[o + 2] = 32
      diffRgba[o + 3] = 255
    }
  }
  return {
    width: base.width,
    height: base.height,
    diffPixels,
    dimensionMismatch: false,
    ...(diffPixels > 0 ? { diffPng: encodePng(base.width, base.height, diffRgba) } : {}),
  }
}

export interface VisualFailure {
  readonly scenarioId: string
  readonly kind: 'manifest_missing_required' | 'missing_scenario' | 'missing_baseline' | 'baseline_checksum_mismatch' | 'pixel_diff' | 'font_mismatch' | 'native_select_leak' | 'hit_blocked'
  readonly message: string
  readonly diffPixels?: number
}

export interface VisualVerificationReport {
  readonly ok: boolean
  readonly missingScenarios: readonly string[]
  readonly failures: readonly VisualFailure[]
  readonly checkedScenarios: number
}

export interface VerifyVisualOptions {
  readonly artifactDir?: string
  /** 独立于 manifest 的必测场景集合；缺省使用设计签署的 `SIGNED_F056_REQUIRED_SCENARIOS`。 */
  readonly requiredScenarioIds?: readonly string[]
}

// 独立定稿比对与实装变异检查共用。变异只对照注入前的同一页面，不能代替定稿验收。
export function compareVisualCapture(
  expected: Pick<ScenarioCapture, 'fontFamily' | 'png'>, cap: ScenarioCapture, artifactDir?: string | (() => string),
): VisualFailure[] {
  const failures: VisualFailure[] = []
  if (cap.nativeSelectLeaks > 0) {
    failures.push({ scenarioId: cap.id, kind: 'native_select_leak', message: `${cap.id} 检测到 ${String(cap.nativeSelectLeaks)} 处原生 <select> 替代宿主控件` })
  }
  for (const h of cap.hitChecks) {
    if (h.width <= 0 || h.height <= 0 || !h.inside) {
      failures.push({ scenarioId: cap.id, kind: 'hit_blocked', message: `${cap.id} ${h.label} 中心点被遮挡（实际命中 ${String(h.hitTag)}）` })
    }
  }
  if (cap.fontFamily !== expected.fontFamily) {
    failures.push({ scenarioId: cap.id, kind: 'font_mismatch', message: `${cap.id} 字体不一致：期望 ${expected.fontFamily}，实际 ${cap.fontFamily}` })
  }
  const diff = diffPngBuffers(expected.png, cap.png)
  if (diff.dimensionMismatch || diff.diffPixels > 0) {
    failures.push({
      scenarioId: cap.id,
      kind: 'pixel_diff',
      diffPixels: diff.diffPixels,
      message: `${cap.id} 与对照图存在 ${String(diff.diffPixels)} 个差异像素（允许上限 0）`,
    })
  }
  if (failures.length > 0 && artifactDir !== undefined) {
    const dir = typeof artifactDir === 'function' ? artifactDir() : artifactDir
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${cap.id}.expected.png`), expected.png)
    writeFileSync(path.join(dir, `${cap.id}.actual.png`), cap.png)
    if (diff.diffPng !== undefined) writeFileSync(path.join(dir, `${cap.id}.diff.png`), diff.diffPng)
  }
  return failures
}

/** 统一视觉验收器：独立校验设计签署必测集合 + 基准 SHA-256 摘要 + 逐像素比对（allowedDiffPixels）+ 字体 + 原生控件 + 命中无遮挡。 */
export function verifyVisualSuite(
  manifest: VisualManifest,
  baselineDir: string,
  captures: ReadonlyMap<string, ScenarioCapture>,
  options?: string | VerifyVisualOptions,
): VisualVerificationReport {
  const artifactDir = typeof options === 'string' ? options : options?.artifactDir
  const requiredIds = typeof options === 'string' || options?.requiredScenarioIds === undefined
    ? SIGNED_F056_REQUIRED_SCENARIOS
    : options.requiredScenarioIds
  const missingScenarios: string[] = []
  const failures: VisualFailure[] = []
  const metaPath = path.join(baselineDir, 'meta.json')
  const meta: BaselineMeta | undefined = existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, 'utf8')) as BaselineMeta) : undefined
  let checkedScenarios = 0
  if (manifest.allowedDiffPixels !== 0 || !manifest.environment || !meta?.designReview?.trim() || meta.version !== manifest.version ||
      meta.manifestSha256 !== sha256Hex(Buffer.from(JSON.stringify(manifest)))) {
    failures.push({ scenarioId: 'manifest', kind: 'baseline_checksum_mismatch', message: '要求零像素差异及对应本次交付清单与环境的独立设计审定记录' })
  }

  const manifestIds = new Set(manifest.scenarios.map(s => s.id))
  for (const reqId of requiredIds) {
    if (!manifestIds.has(reqId)) {
      missingScenarios.push(reqId)
      failures.push({ scenarioId: reqId, kind: 'manifest_missing_required', message: `清单缺失设计签署的必测场景：${reqId}` })
    }
  }

  for (const spec of manifest.scenarios) {
    const cap = captures.get(spec.id)
    if (cap === undefined) {
      missingScenarios.push(spec.id)
      failures.push({ scenarioId: spec.id, kind: 'missing_scenario', message: `必测场景采集缺失：${spec.id}` })
      continue
    }
    checkedScenarios += 1
    const baseMeta = meta?.scenarios[spec.id]
    if (baseMeta === undefined || typeof baseMeta.sha256 !== 'string' || baseMeta.sha256.length === 0) {
      failures.push({ scenarioId: spec.id, kind: 'baseline_checksum_mismatch', message: `${spec.id} 缺少已签署的基线元数据或 SHA-256 摘要` })
      continue
    }
    if (baseMeta.width !== spec.netWidth) {
      failures.push({ scenarioId: spec.id, kind: 'baseline_checksum_mismatch', message: spec.id + ' 基准净宽与交付清单不一致' })
    }
    const basePath = path.join(baselineDir, `${spec.id}.png`)
    if (!existsSync(basePath)) {
      failures.push({ scenarioId: spec.id, kind: 'missing_baseline', message: `缺少独立基线文件：${basePath}` })
      continue
    }
    const baselinePng = readFileSync(basePath)
    if (sha256Hex(baselinePng) !== baseMeta.sha256) {
      failures.push({ scenarioId: spec.id, kind: 'baseline_checksum_mismatch', message: `${spec.id} 独立基线 PNG 摘要与 meta.json 签署值不符` })
      continue
    }
    const actualSize = decodePng(baselinePng)
    if (actualSize.width !== baseMeta.width || actualSize.height !== baseMeta.height) {
      failures.push({ scenarioId: spec.id, kind: 'baseline_checksum_mismatch', message: spec.id + ' 基准尺寸与签署值不符' })
    }
    failures.push(...compareVisualCapture({ png: baselinePng, fontFamily: baseMeta.fontFamily }, cap, artifactDir))
  }

  return {
    ok: failures.length === 0,
    missingScenarios,
    failures,
    checkedScenarios,
  }
}
