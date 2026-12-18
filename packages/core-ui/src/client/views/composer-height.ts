/**
 * 共用的编辑区尺寸规则。ui/build.mjs 将本模块转成设计稿与离线预览使用的独立脚本。
 * 居中新建页保留两行。底部会话默认四行，向上拖动调整起始高度，长文本仍可自动展开。
 */
export const MIN_LINES = 2
export const MAX_LINES = 14
const HEIGHT_KEY = 'orkest.room.composer-height.v2'

export function autoHeightOf(contentHeight: number, lineHeight: number, paddingY: number): { readonly height: number; readonly scroll: boolean } {
  const min = Math.round(lineHeight * MIN_LINES + paddingY)
  const max = Math.round(lineHeight * MAX_LINES + paddingY)
  const need = Math.ceil(contentHeight)
  return { height: Math.min(Math.max(need, min), max), scroll: need > max }
}

export function roomHeightOf(line: number, padding: number, viewport: number, narrow: boolean, preferred?: number) {
  const min = Math.round(line * MIN_LINES + padding)
  const max = Math.max(min, Math.min(Math.round(line * MAX_LINES + padding), Math.floor(viewport * (narrow ? 0.38 : 0.5))))
  const initial = Math.round(line * (narrow ? 3 : 4) + padding)
  const value = preferred !== undefined && Number.isFinite(preferred) && preferred > 0 ? preferred : initial
  return { min, max, base: Math.max(min, Math.min(max, Math.round(value))) }
}

/** 仅保留用户设定的起始高度，不持久化草稿、自动增长或屏幕缩小导致的临时高度。 */
export function attachRoomHeight(input: HTMLTextAreaElement) {
  const card = input.closest<HTMLElement>('.compose')
  const grip = card?.querySelector<HTMLElement>('[data-composer-resize]')
  if (!card || !grip) return
  const events = new AbortController()
  const { signal } = events
  let preferred: number | undefined
  try {
    const saved = Number(localStorage.getItem(HEIGHT_KEY))
    if (Number.isFinite(saved) && saved > 0) preferred = saved
  } catch { /* 隐私模式只在本次挂载期间生效。 */ }
  const bounds = () => {
    const style = getComputedStyle(input)
    const line = parseFloat(style.lineHeight) || 22
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
    const viewport = window.visualViewport?.height ?? window.innerHeight
    const limits = roomHeightOf(line, padding, viewport, card.clientWidth < 600, preferred)
    // 工具栏换行、审批条和矮窗口会压缩可用高度。给消息区至少留 64px。
    const paper = card.closest('.chatpaper, [data-task-paper]')
    const timeline = paper?.querySelector('.inner')
    const dock = card.closest('.dock')
    if (!paper || !timeline || !dock) return limits
    const bottom = Math.min(viewport, paper.getBoundingClientRect().bottom)
    const available = input.offsetHeight + bottom - dock.getBoundingClientRect().bottom + timeline.clientHeight - 64
    const max = Math.max(limits.min, Math.min(limits.max, Math.floor(available)))
    return { min: limits.min, max, base: Math.min(max, limits.base) }
  }
  const update = () => {
    if (!input.clientWidth) return
    const { min, max, base } = bounds()
    const previous = input.scrollTop
    input.style.height = 'auto'
    input.style.overflowY = 'hidden'
    const need = input.scrollHeight
    const height = Math.min(max, Math.max(base, need))
    input.style.height = height + 'px'
    if (need > height) {
      input.style.overflowY = 'auto'
      input.scrollTop = previous
    }
    grip.setAttribute('aria-valuemin', String(min))
    grip.setAttribute('aria-valuemax', String(max))
    grip.setAttribute('aria-valuenow', String(base))
    grip.setAttribute('aria-valuetext', '起始高度 ' + base + ' 像素')
  }
  const save = () => {
    try {
      if (preferred === undefined) localStorage.removeItem(HEIGHT_KEY)
      else localStorage.setItem(HEIGHT_KEY, String(preferred))
    } catch { /* 不可写时保留当前尺寸。 */ }
  }
  const reset = () => { preferred = undefined; update(); save() }
  let drag: { pointer: number; y: number; height: number; old: number | undefined } | undefined
  grip.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary || drag) return
    e.preventDefault()
    grip.setPointerCapture(e.pointerId)
    drag = { pointer: e.pointerId, y: e.clientY, height: input.offsetHeight, old: preferred }
  }, { signal })
  grip.addEventListener('pointermove', e => {
    if (drag?.pointer !== e.pointerId || e.buttons === 0) return
    const { min, max } = bounds()
    preferred = Math.max(min, Math.min(max, Math.round(drag.height + drag.y - e.clientY)))
    update()
  }, { signal })
  grip.addEventListener('pointerup', e => {
    if (drag?.pointer !== e.pointerId) return
    drag = undefined
    save()
  }, { signal })
  grip.addEventListener('lostpointercapture', e => {
    if (drag?.pointer !== e.pointerId) return
    preferred = drag.old
    drag = undefined
    update()
  }, { signal })
  grip.addEventListener('dblclick', reset, { signal })
  grip.addEventListener('keydown', e => {
    const { min, max, base } = bounds()
    if (e.key === 'ArrowUp') preferred = Math.min(max, base + 16)
    else if (e.key === 'ArrowDown') preferred = Math.max(min, base - 16)
    else if (e.key === 'Home') preferred = min
    else if (e.key === 'End') preferred = max
    else if (e.key === 'Enter') preferred = undefined
    else return
    e.preventDefault()
    e.stopPropagation()
    update()
    save()
  }, { signal })
  const observer = new ResizeObserver(update)
  observer.observe(card)
  const timeline = card.closest('.chatpaper, [data-task-paper]')?.querySelector('.inner')
  if (timeline) observer.observe(timeline)
  input.addEventListener('input', update, { signal })
  window.addEventListener('resize', update, { signal })
  window.visualViewport?.addEventListener('resize', update, { signal })
  update()
  return { update, dispose: () => { events.abort(); observer.disconnect() } }
}
