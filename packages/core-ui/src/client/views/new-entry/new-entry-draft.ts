/**
 * F038（DR-003 / NFR-004；CODE-009）—— 新建页草稿的本机记忆：按入口各存一份（新建任务 / 独立会话 / 任务内会话），
 * 切走再回来不丢；发送成功后清掉；读写失败按空草稿，不影响功能。纯函数（存储由调用方注入，node 单测覆盖）。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/new-entry-draft
 */
import type { NewEntryContext } from './new-entry-model.ts'
import type { Attachment } from './attachments.ts'

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** 旧入口级无归属草稿键（F056 DR-002：兼容 F056 测试键与主分支真实 v1 键，须经用户确认归属后再迁移，确认前零写入）。 */
export const LEGACY_DRAFT_KEY = 'orkest.newEntry.draft.v1'
export const LEGACY_TASK_DRAFT_KEY = 'orkest:new-entry:new-task'
export const LEGACY_SOLO_DRAFT_KEY = 'orkest:new-entry:solo'

/** 草稿键（v1 入口标识，兼容旧单测；实际读写经 `scopedDraftKeyOf` 落入 v2 范围隔离键，不与 v1 旧稿混淆）。 */
export const draftKeyOf = (context: NewEntryContext): string => `orkest:new-entry:${context.kind === 'task' ? 'new-task' : context.taskId === undefined ? 'solo' : `in-task:${context.taskId}`}`

/** 按项目范围隔离的 v2 草稿键：与主分支无归属键 `orkest:new-entry:new-task` / `orkest:new-entry:solo` 严格分离。 */
export const scopedDraftKeyOf = (context: NewEntryContext, scope?: string): string => {
  if (context.kind === 'room' && context.taskId !== undefined) return `orkest:new-entry:in-task:${context.taskId}`
  const kind = context.kind === 'task' ? 'new-task' : 'solo'
  return `orkest:new-entry:v2:${kind}:scope:${scope ?? 'all'}`
}

/** 对应入口的真实 v1 历史无归属草稿键（任务内会话天生归属任务，无旧无归属键）。 */
export const legacyDraftKeysFor = (context?: NewEntryContext): readonly string[] => {
  if (context === undefined) return [LEGACY_TASK_DRAFT_KEY, LEGACY_SOLO_DRAFT_KEY, LEGACY_DRAFT_KEY]
  if (context.kind === 'room' && context.taskId !== undefined) return []
  return [context.kind === 'task' ? LEGACY_TASK_DRAFT_KEY : LEGACY_SOLO_DRAFT_KEY, LEGACY_DRAFT_KEY]
}

export interface LegacyDraftEntry {
  readonly key: string
  readonly body: string
}

/**
 * F056-CODE-007：严格按键区分纯文本旧键与结构化 v1 键。
 * - `orkest:new-entry:new-task` / `orkest:new-entry:solo` 在主分支只存纯文本，始终原样保留（绝不 JSON.parse，避免截断合法 JSON / 代码片段）；
 * - 仅结构化旧键 `orkest.newEntry.draft.v1` 按 `{ body }` 拆包（非 JSON 时回退原文）。
 */
function parseLegacyDraftValue(key: string, raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim().length === 0) return undefined
  if (key !== LEGACY_DRAFT_KEY) return raw
  try {
    const parsed = JSON.parse(raw) as { body?: unknown }
    if (parsed !== null && typeof parsed === 'object' && typeof parsed.body === 'string' && parsed.body.trim().length > 0) {
      return parsed.body
    }
    return undefined
  } catch {
    return raw
  }
}

/**
 * F056-CODE-006：计算新建页当前草稿（正文 + 附件）归属键。
 * 同时响应全局范围切换与表单手选项目 chip：手选项目 A/B 时各自隔离，选「不归属项目」时落到独立键。
 */
export const draftTargetScopeOf = (navScope: string, wantedProjectId: string | undefined): string => {
  if (wantedProjectId !== undefined) return wantedProjectId
  return navScope === 'all' ? 'all' : 'unowned'
}

/** F056-CODE-006：按 `(入口, 目标项目)` 隔离的附件内存仓库（不写 localStorage，避免超配额）。 */
export class AttachmentDraftStore {
  private readonly map = new Map<string, readonly Attachment[]>()

  read(context: NewEntryContext, scope?: string): readonly Attachment[] {
    return this.map.get(scopedDraftKeyOf(context, scope)) ?? []
  }

  write(context: NewEntryContext, attachments: readonly Attachment[], scope?: string): void {
    const key = scopedDraftKeyOf(context, scope)
    if (attachments.length === 0) this.map.delete(key)
    else this.map.set(key, [...attachments])
  }

  clear(context: NewEntryContext, scope?: string): void {
    this.map.delete(scopedDraftKeyOf(context, scope))
  }
}

export const defaultAttachmentDrafts = new AttachmentDraftStore()

/** 读旧入口级无归属草稿条目（返回命中的键与正文）。 */
export function readLegacyDraftEntry(storage: DraftStorage | undefined, context?: NewEntryContext): LegacyDraftEntry | undefined {
  if (storage === undefined) return undefined
  for (const key of legacyDraftKeysFor(context)) {
    try {
      const body = parseLegacyDraftValue(key, storage.getItem(key))
      if (body !== undefined) return { key, body }
    } catch { /* ignore */ }
  }
  return undefined
}

/** 读旧入口级无归属草稿；没有或格式不符返回 undefined。 */
export function readLegacyDraft(storage: DraftStorage | undefined, context?: NewEntryContext): string | undefined {
  return readLegacyDraftEntry(storage, context)?.body
}

/** 迁移完成后释放旧入口级草稿键。 */
export function clearLegacyDraft(storage: DraftStorage | undefined, key?: string): void {
  if (storage === undefined) return
  if (key !== undefined) {
    try { storage.removeItem(key) } catch { /* ignore */ }
    return
  }
  for (const k of [LEGACY_DRAFT_KEY, LEGACY_TASK_DRAFT_KEY, LEGACY_SOLO_DRAFT_KEY]) {
    try { storage.removeItem(k) } catch { /* ignore */ }
  }
}

export type LegacyMigrateOutcome =
  | { readonly ok: true; readonly status: 'empty' | 'migrated' | 'discarded'; readonly body: string }
  | { readonly ok: false; readonly status: 'conflict'; readonly existing: string; readonly legacy: string }
  | { readonly ok: false; readonly status: 'write_failed'; readonly message: string }

/**
 * F056-CODE-007：安全迁移旧无归属草稿到目标范围键。
 * - `fill` 模式下若目标已有不同非空草稿，返回 `conflict` 且绝不删除旧键；
 * - 写入目标后立即回读校验；写入抛错或回读不符返回 `write_failed` 且绝不删除旧键；
 * - 仅在核实目标写入成功后（或用户显式 `discard` 后）才删除旧键。
 */
export function migrateLegacyDraft(
  storage: DraftStorage | undefined,
  context: NewEntryContext,
  targetScope: string | undefined,
  mode: 'fill' | 'overwrite' | 'discard' = 'fill',
): LegacyMigrateOutcome {
  const entry = readLegacyDraftEntry(storage, context)
  const existing = readDraft(storage, context, targetScope)
  if (entry === undefined) return { ok: true, status: 'empty', body: existing }
  if (mode === 'discard') {
    clearLegacyDraft(storage, entry.key)
    return { ok: true, status: 'discarded', body: existing }
  }
  if (mode === 'fill' && existing.trim().length > 0 && existing !== entry.body) {
    return { ok: false, status: 'conflict', existing, legacy: entry.body }
  }
  if (storage === undefined) {
    return { ok: false, status: 'write_failed', message: '本地存储不可用，已保留历史草稿' }
  }
  const targetKey = scopedDraftKeyOf(context, targetScope)
  try {
    storage.setItem(targetKey, entry.body)
    if (storage.getItem(targetKey) !== entry.body) {
      return { ok: false, status: 'write_failed', message: '写入目标草稿未生效，已保留历史草稿' }
    }
  } catch {
    return { ok: false, status: 'write_failed', message: '写入目标草稿失败，已保留历史草稿' }
  }
  clearLegacyDraft(storage, entry.key)
  return { ok: true, status: 'migrated', body: entry.body }
}

/** 读草稿；没有 / 存储不可用 / 抛错 / 值不是字符串 → 空草稿。 */
export function readDraft(storage: DraftStorage | undefined, context: NewEntryContext, scope?: string): string {
  try {
    const value: unknown = storage?.getItem(scopedDraftKeyOf(context, scope))
    return typeof value === 'string' ? value : ''
  } catch { return '' }
}

/** 写草稿；空文本 = 清掉。写失败只影响下次打开。 */
export function writeDraft(storage: DraftStorage | undefined, context: NewEntryContext, text: string, scope?: string): void {
  try {
    if (storage === undefined) return
    const key = scopedDraftKeyOf(context, scope)
    if (text.length === 0) storage.removeItem(key)
    else storage.setItem(key, text)
  } catch { /* 记不住只影响下次打开 */ }
}

/** 覆盖授权只对刚刚看到的目标有效。存储不可读时不能把目标当成空稿。 */
export function migrateProjectDraft(
  storage: DraftStorage | undefined, files: AttachmentDraftStore, context: NewEntryContext,
  from: string, to: string, body: string, confirmed?: string,
): { status: 'failed' | 'migrated' } | { status: 'conflict'; snapshot: string } {
  const source = scopedDraftKeyOf(context, from)
  const target = scopedDraftKeyOf(context, to)
  if (!storage || source === target) return { status: 'failed' }
  try {
    const existing = storage.getItem(target) ?? ''
    const attachments = files.read(context, from)
    const other = files.read(context, to)
    const snapshot = JSON.stringify([source, target, existing, other, body, attachments])
    if ((existing !== '' && existing !== body || other.length > 0) && snapshot !== confirmed) {
      return { status: 'conflict', snapshot }
    }
    const original = storage.getItem(source)
    if (original !== null && original !== body) return { status: 'failed' }
    storage.setItem(target, body)
    if (storage.getItem(target) !== body || storage.getItem(source) !== original) return { status: 'failed' }
    files.write(context, attachments, to)
    storage.removeItem(source)
    files.clear(context, from)
    return { status: 'migrated' }
  } catch { return { status: 'failed' } }
}
