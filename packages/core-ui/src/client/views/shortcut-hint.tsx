/**
 * BUG-20261017009：快捷键提示照 dsh 原生画成分开的键帽（dsh `ShortcutKeys`），不再把键名拼成一串文字（Linux 上会成「CtrlShift,」）。
 * 没有可用绑定（未绑定 / 冲突 / 不可用）时写状态文字。
 * @module @qiaozhi/orkest-core-ui/client/views/shortcut-hint
 */
import { ShortcutKeys } from '@deepseek-ai/dsh-client-ui-primitives'

import { muted } from './styles.ts'

export function ShortcutHint({ hint }: { hint: { readonly text: string; readonly keys?: readonly string[] } }) {
  return <small style={muted}>{hint.keys === undefined ? hint.text : <ShortcutKeys keys={hint.keys} />}</small>
}
