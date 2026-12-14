/**
 * F015 T024（`UX-003`）—— 资源视图样式：逐条移植基线稿 `app.css` 的共享组件分区（VS-39–VS-43：`.view-part` / `.grp-*` /
 * `.file-row` / `.hunk-view` / `.restore-panel` / `.rev-row` / `.receipt` / `.content-view` / `.declared-rejected`）。
 * 只消费 `--dsw-alias-*` 语义 token（深色由 dsh 重映射），不写色值（ADR-0010 决策 9）。
 * @module @qiaozhi/orkest-artifact/client/styles
 */
import type { CSSProperties } from 'react'

import { UI_FONT_MONO, UI_RADIUS, UI_TOKENS } from '@qiaozhi/orkest-contracts/ui-tokens'

export const T = UI_TOKENS

const MONO = UI_FONT_MONO

export const S = {
  root: { display: 'grid', gap: 18 },
  part: { display: 'grid', gap: 10 },
  partHead: { display: 'grid', gap: 2 },
  partTitle: { display: 'flex', alignItems: 'baseline', gap: 6, margin: 0, fontSize: 14 },
  partCount: { color: T.tertiary, fontSize: 12, fontWeight: 400 },
  note: { margin: 0, color: T.tertiary, fontSize: 12 },
  stateBox: { display: 'grid', gap: 10, margin: 0 },
  errorBox: { display: 'grid', justifyItems: 'start', gap: 6, padding: 14, borderRadius: 12, background: T.warnBg },
  errorTitle: { margin: 0, color: T.warnLabel, fontSize: 13, fontWeight: 600 },
  stateBody: { margin: 0, color: T.secondary, fontSize: 12, lineHeight: 1.6 },
  emptyBox: { padding: 14, border: `1px dashed ${T.border2}`, borderRadius: 12 },
  skRow: { display: 'grid', gridTemplateColumns: '8px 1fr', gap: '6px 8px', alignItems: 'center' },
  skDot: { width: 8, height: 8, borderRadius: '50%', background: T.skeleton },
  skBar: { display: 'block', height: 12, borderRadius: 6, background: T.skeleton },
  card: { display: 'grid', gap: 6, padding: '10px 12px', border: `1px solid ${T.border}`, borderRadius: UI_RADIUS.lg, background: T.layer1 },
  cardFocused: { borderColor: T.business, boxShadow: `0 0 0 1px ${T.business}` },
  cardHead: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px' },
  cardTitle: { display: 'grid', gap: 1, minWidth: 0 },
  cardTitleStrong: { fontSize: 13 },
  cardTitleSmall: { color: T.tertiary, fontSize: 11 },
  cardActions: { display: 'flex', flexWrap: 'wrap', gap: 6, marginLeft: 'auto' },
  tag: { margin: 0, padding: '4px 8px', borderRadius: 6, background: T.layer2, color: T.secondary, fontSize: 12 },
  tagWarn: { background: T.warnBg, color: T.warnLabel },
  tagFailed: { background: T.dangerBg, color: T.error },
  sub: { display: 'flex', alignItems: 'baseline', gap: 8, margin: '6px 0 0', color: T.secondary, fontSize: 12, fontWeight: 600 },
  subSmall: { color: T.tertiary, fontWeight: 400 },
  fileRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', borderTop: `1px solid ${T.border}`, paddingTop: 6 },
  fileMain: { display: 'flex', flex: '1 1 280px', alignItems: 'center', gap: 8, minWidth: 0, padding: '2px 0', border: 0, background: 'transparent', color: T.label, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' },
  fileStatus: { flex: '0 0 auto', padding: '0 6px', borderRadius: 4, background: T.layer2, color: T.secondary, fontSize: 11 },
  filePath: { overflow: 'hidden', minWidth: 0, fontFamily: MONO, fontSize: 12, textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  fileCounts: { marginLeft: 'auto', fontFamily: MONO, fontSize: 11, whiteSpace: 'nowrap' },
  countAdd: { color: T.success, fontWeight: 500 },
  countDel: { color: T.error, fontWeight: 500 },
  fileFlag: { marginLeft: 'auto', color: T.tertiary, fontSize: 11 },
  fileActions: { display: 'flex', gap: 6 },
  fullRow: { flex: '1 0 100%', boxSizing: 'border-box', minWidth: 0, maxWidth: '100%' },
  notice: { margin: 0, padding: '6px 8px', borderRadius: 6, background: T.layer2, color: T.secondary, fontSize: 12 },
  noticeWarn: { background: T.warnBg, color: T.warnLabel },
  hunkView: { display: 'grid', gridTemplateColumns: 'minmax(max-content, 1fr)', overflowX: 'auto', padding: '4px 0 8px', border: `1px solid ${T.border}`, borderRadius: 8, background: T.codeBlock, font: `12px/1.6 ${MONO}` },
  hunkHead: { padding: '0 10px', color: T.tertiary, whiteSpace: 'pre' },
  hunkGap: { padding: '0 10px', color: T.tertiary, whiteSpace: 'pre', borderTop: `1px dashed ${T.border}`, borderBottom: `1px dashed ${T.border}` },
  hunkLine: { display: 'grid', gridTemplateColumns: '40px 40px 1fr', whiteSpace: 'pre' },
  hunkAdd: { background: T.successBg, boxShadow: `inset 3px 0 0 ${T.success}` },
  hunkDel: { background: T.dangerBg, boxShadow: `inset 3px 0 0 ${T.error}` },
  hunkNo: { paddingRight: 8, color: T.tertiary, textAlign: 'right', userSelect: 'none' },
  hunkText: { padding: '0 12px 0 6px' },
  restore: { display: 'grid', gap: 6, padding: 10, border: `1px solid ${T.border2}`, borderRadius: 8, background: T.layer2 },
  restoreHead: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 },
  restoreWarn: { margin: 0, padding: '4px 8px', borderRadius: 6, background: T.warnBg, color: T.warnLabel, fontSize: 12 },
  actions: { display: 'flex', flexWrap: 'wrap', gap: 6 },
  revRow: { display: 'grid', gap: 6, borderTop: `1px solid ${T.border}`, paddingTop: 6 },
  revRowFocused: { padding: '6px 8px', border: `1px solid ${T.business}`, borderRadius: 8 },
  revMain: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 4, padding: '2px 0', border: 0, background: 'transparent', color: T.secondary, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' },
  revCurrent: { marginLeft: 4, padding: '0 6px', borderRadius: 4, background: T.businessBg, color: T.link, fontSize: 11, fontStyle: 'normal' },
  revBad: { marginLeft: 4, color: T.error, fontSize: 11, fontStyle: 'normal' },
  revBody: { display: 'grid', gap: 8, padding: '0 0 4px' },
  receipt: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '4px 14px', margin: 0, padding: '8px 10px', border: `1px solid ${T.border}`, borderRadius: 8, fontSize: 12 },
  receiptRow: { display: 'grid', gridTemplateColumns: '64px 1fr', gap: 6, minWidth: 0 },
  receiptDt: { color: T.tertiary },
  receiptDd: { minWidth: 0, margin: 0, overflowWrap: 'anywhere' },
  receiptCode: { fontFamily: MONO, fontSize: 11 },
  content: { overflow: 'auto', maxHeight: 320, padding: '8px 10px', border: `1px solid ${T.border}`, borderRadius: 8, fontSize: 13 },
  code: { margin: 0, font: `12px/1.6 ${MONO}`, whiteSpace: 'pre-wrap' },
  unreadable: { margin: 0, padding: '6px 8px', borderRadius: 6, background: T.dangerBg, color: T.error, fontSize: 12 },
  rejected: { margin: 0, padding: '4px 8px', borderRadius: 6, background: T.warnBg, color: T.warnLabel, fontSize: 12 },
  toast: { margin: 0, padding: '4px 8px', borderRadius: 6, background: T.layer2, color: T.secondary, fontSize: 12 },
  greyed: { color: T.caption, cursor: 'not-allowed' },
} satisfies Record<string, CSSProperties>
