/**
 * F013 T018（`FR-011`、`UX-001`、`UX-002`；design §6「写入」；文档检视 F013-DOC-007）—— 设置字段的写入模型。
 *
 * 上游 `ConfigFormController.mutate` 失败只重读并返回 false、不外露原因（`up:client/ui-settings/src/client/config-form.ts:139-143`），
 * 用户看不出是「被覆盖层固定」还是「值不合法」。所以 Orkest 的设置页**直接调** `ctx.remote.settings.mutate(ns, ops, expectedRevision)`，
 * 按 typert 失败的 `code` 与正文分类（`up:api/settings-controller/src/index.ts:257-267`），任何失败都先重读、显示生效值。
 * 读仍经 `configForms` 的投影（只投影 volatile 字段）。只算数据，不渲染。
 * 放在 contracts（无 `apply` 的库包）：core-ui 的设置页与 notify 的「通知」页共用同一套分类与文案（插件之间不 value-import，#5）。
 * @module @qiaozhi/orkest-contracts/settings-write
 */

export const SETTINGS_WRITE_COPY = {
  saving: '保存中…',
  saved: '已保存',
  failedPrefix: '失败：',
  conflict: '已被别处修改，已刷新',
  overlay: '被启动命令的覆盖层固定',
  overlayHint: '去掉启动命令里对这一行的覆盖后可在这里改',
  notVolatile: '这一项只能在 profile 配置里改',
  unavailable: '这个插件没有在运行，启用后可在这里配置',
  unknown: '写入被拒绝，原因未知',
} as const

/** 上游拒绝正文里的判据（`up:boot/config-editor/src/index.ts:136-141`、`up:settings/settings/src/index.ts:384-406`）。 */
const OVERLAY_TEXT = 'overridden by a home patch or command-line overlay'
const NOT_VOLATILE_TEXT = 'is not volatile'
const NO_ENTRY_TEXT = 'No configurable plugin entry'
/** F013-CODE-006：行在写入途中被停用 / 卸载（`settings/src/index.ts:392`）——同「没有在运行」。 */
const GONE_TEXT = 'is no longer configurable'
/** 行没有 volatile 字段（`settings/src/index.ts:386`）——同「只能在 profile 配置里改」。 */
const NO_VOLATILE_TEXT = 'has no volatile fields'

export type WriteFailure =
  | { readonly kind: 'conflict'; readonly text: string }
  | { readonly kind: 'overlay'; readonly text: string; readonly hint: string }
  | { readonly kind: 'not_volatile'; readonly text: string }
  | { readonly kind: 'unavailable'; readonly text: string }
  /** 其它 `settings/rejected`：schema 校验原文。 */
  | { readonly kind: 'invalid'; readonly text: string }
  /** 其它码（网关、宿主不在）与调用本身抛错：原文。 */
  | { readonly kind: 'failed'; readonly text: string }

export type WriteOutcome = { readonly kind: 'saved' } | WriteFailure
export type FieldStatus = { readonly kind: 'idle' } | { readonly kind: 'saving' } | WriteOutcome

export function classifyWriteFailure(error: { readonly code?: unknown; readonly message?: unknown }): WriteFailure {
  const code = typeof error.code === 'string' ? error.code : ''
  const message = typeof error.message === 'string' ? error.message : ''
  if (code === 'settings/conflict') return { kind: 'conflict', text: SETTINGS_WRITE_COPY.conflict }
  if (code === 'settings/rejected') {
    if (message.includes(OVERLAY_TEXT)) return { kind: 'overlay', text: SETTINGS_WRITE_COPY.overlay, hint: SETTINGS_WRITE_COPY.overlayHint }
    if (message.includes(NOT_VOLATILE_TEXT) || message.includes(NO_VOLATILE_TEXT)) return { kind: 'not_volatile', text: SETTINGS_WRITE_COPY.notVolatile }
    if (message.includes(NO_ENTRY_TEXT) || message.includes(GONE_TEXT)) return { kind: 'unavailable', text: SETTINGS_WRITE_COPY.unavailable }
    return { kind: 'invalid', text: message.trim() === '' ? SETTINGS_WRITE_COPY.unknown : message }
  }
  return { kind: 'failed', text: message.trim() === '' ? SETTINGS_WRITE_COPY.unknown : message }
}

export type SettingsPathOp = { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown } | { readonly op: 'unset'; readonly path: readonly string[] }

/** `ctx.remote.settings` 里本模型用到的那一面（typert：失败折进 `ok: false`，只有装配问题才抛）。 */
export interface SettingsMutateLike {
  mutate(ns: string, ops: SettingsPathOp[], expectedRevision: number | undefined): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: { readonly code?: unknown; readonly message?: unknown } }>
}

export interface FieldWrite {
  /** 命名空间 = 插件行 id（如 `orkest-core-service`）。 */
  readonly ns: string
  readonly path: readonly string[]
  /** `undefined` = 清除（`unset`，回到 schema 缺省）。 */
  readonly value: unknown
  /** 读到的修订号（乐观并发）；不知道时 undefined（无条件写）。 */
  readonly revision: number | undefined
}

/**
 * 写一个字段。成功 → `saved`，并把回执里该命名空间的新视图交给 `accept`（同上游 `ConfigFormController`：折回描述镜像，
 * 不等推送）；失败 → 先重读生效值（重读失败不影响结论），返回分类。
 *
 * F013-CODE-005：dsh 按命名空间计修订号。同一页连续改两个字段时第二笔带的是第一笔之前读到的号，会被判冲突、写「已被别处修改」。
 * 有 `pageWrites`（`writeDepsOf` 装上）时同一命名空间的写入页内串行；某笔被判冲突、而它等待期间本页自己的写入已成功过，
 * 就按镜像里的新修订号重试一次——别处改过（本页没有写入成功过）照旧报冲突。
 * @param deps.reload - 重读该命名空间的生效值（描述镜像的 load）。
 */
export async function writeSettingsField(deps: { readonly settings: SettingsMutateLike; readonly reload: () => Promise<void>; readonly accept?: (view: unknown) => void; readonly pageWrites?: PageWrites }, write: FieldWrite): Promise<WriteOutcome> {
  const page = deps.pageWrites
  if (page === undefined) return writeOnce(deps, write)
  const seen = page.savedCount(write.ns)
  return page.serial(write.ns, async () => {
    const first = await writeOnce(deps, write, page)
    if (first.kind !== 'conflict' || page.savedCount(write.ns) === seen) return first
    const latest = page.revisionOf(write.ns)
    if (latest === undefined || latest === write.revision) return first
    return writeOnce(deps, { ...write, revision: latest }, page)
  })
}

async function writeOnce(deps: { readonly settings: SettingsMutateLike; readonly reload: () => Promise<void>; readonly accept?: (view: unknown) => void }, write: FieldWrite, page?: PageWrites): Promise<WriteOutcome> {
  const op: SettingsPathOp = write.value === undefined ? { op: 'unset', path: [...write.path] } : { op: 'set', path: [...write.path], value: write.value }
  let failure: WriteFailure
  try {
    const response = await deps.settings.mutate(write.ns, [op], write.revision)
    if (response.ok) {
      page?.noteSaved(write.ns)
      try { deps.accept?.(response.value) } catch { /* 折回失败只是晚一点看到新值（推送会到） */ }
      return { kind: 'saved' }
    }
    failure = classifyWriteFailure(response.error)
  } catch (error) {
    failure = { kind: 'failed', text: error instanceof Error && error.message !== '' ? error.message : SETTINGS_WRITE_COPY.unknown }
  }
  try { await deps.reload() } catch { /* 重读失败不吞掉写入失败的原因 */ }
  return failure
}

/** 页内同一命名空间的写入串行与计数（F013-CODE-005）。 */
export interface PageWrites {
  serial<T>(ns: string, run: () => Promise<T>): Promise<T>
  savedCount(ns: string): number
  noteSaved(ns: string): void
  /** 镜像里该命名空间当前的修订号。 */
  revisionOf(ns: string): number | undefined
}

/** 字段旁的一行：保存中… / 已保存 / 失败：<原因>（覆盖层固定再带一句怎么解除）。 */
export function fieldStatusText(status: FieldStatus): string | undefined {
  switch (status.kind) {
    case 'idle': return undefined
    case 'saving': return SETTINGS_WRITE_COPY.saving
    case 'saved': return SETTINGS_WRITE_COPY.saved
    case 'overlay': return `${SETTINGS_WRITE_COPY.failedPrefix}${status.text}。${status.hint}`
    default: return `${SETTINGS_WRITE_COPY.failedPrefix}${status.text}`
  }
}

// ---------------------------------------------------------------- dsh 设置设施的最小面（configForms 读投影、按命名空间在服务注册）

/** `ConfigFormSnapshot` 里本页用到的字段（`up:client/ui-settings/src/client/config-form-types.ts`）。 */
export interface FormSnapshotLike {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly value: unknown
  readonly revision: number | undefined
  readonly writable: boolean
}

export interface FormLike {
  getSnapshot(): FormSnapshotLike
  subscribe(listener: () => void): () => void
}

/** 描述镜像：运行时还有 `load()`（`settings-mirror.ts:114`），类型面上没有，按可选取用。 */
export interface DescribeFaceLike {
  getSnapshot(): { readonly view?: { readonly namespaces: readonly { readonly ns: string }[] } }
  subscribe(listener: () => void): () => void
  ensure(): Promise<void>
  acceptView?(view: never): void
  load?(): Promise<void>
}

export interface ConfigFormsLike {
  get(entryId: string): FormLike
  describe(): DescribeFaceLike
  whileServed(namespaces: readonly string[], register: (served: ReadonlySet<string>) => () => void): () => void
}

/** 设置页共用的写入依赖：经 `writeSettingsField` 写，成功折回镜像，失败重读镜像。 */
export interface SettingsWriteDeps {
  readonly settings: SettingsMutateLike
  readonly reload: () => Promise<void>
  readonly accept: (view: unknown) => void
  readonly pageWrites?: PageWrites
}

export function writeDepsOf(forms: ConfigFormsLike, settings: SettingsMutateLike): SettingsWriteDeps {
  const face = (): DescribeFaceLike => forms.describe()
  const tails = new Map<string, Promise<unknown>>()
  const saved = new Map<string, number>()
  return {
    settings,
    reload: async () => { const f = face(); await (f.load !== undefined ? f.load() : f.ensure()) },
    accept: view => { face().acceptView?.(view as never) },
    pageWrites: {
      serial: (ns, run) => {
        const next = (tails.get(ns) ?? Promise.resolve()).then(run, run)
        tails.set(ns, next.catch(() => undefined))
        return next
      },
      savedCount: ns => saved.get(ns) ?? 0,
      noteSaved: ns => { saved.set(ns, (saved.get(ns) ?? 0) + 1) },
      revisionOf: ns => forms.get(ns).getSnapshot().revision,
    },
  }
}
