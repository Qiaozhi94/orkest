/**
 * F016 T020 — 证据引用词表（spec `FR-002`；design §4「证据引用词表」）。
 *
 * 单表派生 build / parse（PersonaHub `evidence-ref.ts` 的做法）：加一种引用只加表里一行。未知前缀、浮动的 Artifact 引用与
 * 格式不对的引用一律解析为 `unknown`（带原因）、不抛错——旧记录里的引用即使词表变了也读得出来。
 */

export type EvidenceRef =
  | { readonly kind: 'artifact'; readonly artifactId: string; readonly rev: number }
  | { readonly kind: 'dispatch'; readonly dispatchId: string }
  | { readonly kind: 'check'; readonly executionId: string }
  | { readonly kind: 'finding'; readonly findingId: string }
  | { readonly kind: 'note'; readonly linkId: string }

export type ParsedEvidenceRef = EvidenceRef | { readonly kind: 'unknown'; readonly raw: string; readonly reason: 'unknown_prefix' | 'floating_ref' | 'malformed' }

const ID = '[A-Za-z0-9_-]+'

interface Row<K extends EvidenceRef['kind']> {
  readonly pattern: RegExp
  readonly parse: (m: RegExpMatchArray) => Extract<EvidenceRef, { kind: K }>
  readonly build: (ref: Extract<EvidenceRef, { kind: K }>) => string
}

/** 前缀 → 行。前缀即 `kind`。 */
const TABLE: { readonly [K in EvidenceRef['kind']]: Row<K> } = {
  artifact: { pattern: new RegExp(`^(${ID})@([1-9][0-9]*)$`, 'u'), parse: m => ({ kind: 'artifact', artifactId: m[1] as string, rev: Number(m[2]) }), build: r => `${r.artifactId}@${String(r.rev)}` },
  dispatch: { pattern: new RegExp(`^(${ID})$`, 'u'), parse: m => ({ kind: 'dispatch', dispatchId: m[1] as string }), build: r => r.dispatchId },
  check: { pattern: new RegExp(`^(${ID})$`, 'u'), parse: m => ({ kind: 'check', executionId: m[1] as string }), build: r => r.executionId },
  finding: { pattern: new RegExp(`^(${ID})$`, 'u'), parse: m => ({ kind: 'finding', findingId: m[1] as string }), build: r => r.findingId },
  note: { pattern: new RegExp(`^(${ID})$`, 'u'), parse: m => ({ kind: 'note', linkId: m[1] as string }), build: r => r.linkId },
}

export function buildEvidenceRef(ref: EvidenceRef): string {
  const row = TABLE[ref.kind] as Row<EvidenceRef['kind']>
  return `${ref.kind}:${row.build(ref)}`
}

export function parseEvidenceRef(raw: string): ParsedEvidenceRef {
  const colon = raw.indexOf(':')
  const prefix = colon < 0 ? '' : raw.slice(0, colon)
  if (!Object.hasOwn(TABLE, prefix)) return { kind: 'unknown', raw, reason: 'unknown_prefix' }
  const row = TABLE[prefix as EvidenceRef['kind']] as Row<EvidenceRef['kind']>
  const body = raw.slice(colon + 1)
  const m = body.match(row.pattern)
  if (m !== null) return row.parse(m)
  if (prefix === 'artifact' && new RegExp(`^${ID}$`, 'u').test(body)) return { kind: 'unknown', raw, reason: 'floating_ref' }
  return { kind: 'unknown', raw, reason: 'malformed' }
}
