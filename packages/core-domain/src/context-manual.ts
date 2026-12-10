/**
 * F004 T009 — `context_manual` 判定（spec FR-007；design §4「context_manual 的指纹」）。
 *
 * 只有「粘贴标记 + 指纹命中本次渲染的来源」判 true：粘贴标记说明「这段是贴进来的」，指纹命中说明「它本可由装配提供」，
 * 缺一不可。手打转述判 false——辅助观察字段判 true 必须有证据，宁可漏判。只比 rendered 来源：in_session 的回答不读正文（DOC-026）。
 */
import type { PasteMark } from './model.ts'

/** 指纹阈值：规范化后的公共子串至少这么长才算命中；更短的粘贴片段不参与比较。 */
export const CONTEXT_MANUAL_MIN_CHARS = 40

/** 规范化：统一全半角（NFKC）并去掉全部空白，排除排版差异。 */
export function fingerprintText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/gu, '')
}

/** 按粘贴标记切出触发消息正文里的片段；越界或倒置的标记忽略。 */
export function pastedSegmentsOf(body: string, marks: readonly PasteMark[] | undefined): string[] {
  return (marks ?? []).filter(m => m.start >= 0 && m.start < m.end && m.end <= body.length).map(m => body.slice(m.start, m.end))
}

export function classifyContextManual(input: { readonly pastedSegments: readonly string[]; readonly renderedSources: readonly string[] }): boolean {
  const sources = input.renderedSources.map(fingerprintText)
  for (const raw of input.pastedSegments) {
    const segment = fingerprintText(raw)
    for (let i = 0; i + CONTEXT_MANUAL_MIN_CHARS <= segment.length; i++) {
      const window = segment.slice(i, i + CONTEXT_MANUAL_MIN_CHARS)
      if (sources.some(s => s.includes(window))) return true
    }
  }
  return false
}
