/**
 * 输入框随内容自动长高（见 composer-height.ts）：每次内容变化先把高度设为 auto 量 scrollHeight，再按行数夹住。
 * @module @qiaozhi/orkest-core-ui/client/views/composer-autosize
 */
import { useLayoutEffect } from 'react'
import type { RefObject } from 'react'

import { autoHeightOf } from './composer-height.ts'

export function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    const style = getComputedStyle(el)
    const fontSize = Number.parseFloat(style.fontSize) || 14
    const lineHeight = Number.parseFloat(style.lineHeight) || fontSize * 1.5
    const paddingY = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
    el.style.height = 'auto'
    const { height, scroll } = autoHeightOf(el.scrollHeight, lineHeight, paddingY)
    el.style.height = `${String(height)}px`
    el.style.overflowY = scroll ? 'auto' : 'hidden'
  }, [ref, value])
}
