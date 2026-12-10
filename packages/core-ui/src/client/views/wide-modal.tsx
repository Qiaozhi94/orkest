/**
 * BUG-20261011001 —— Orkest 弹窗的卡片尺寸。dsh `Modal` 的卡片固定 `width: min(380px, 100%)`、`overflow: hidden`、不限高，
 * 内容列只有 332px：放不下的内容被左右裁掉，高过视口时底部按钮被裁出屏幕。照 dsh 自己的 `OnboardingModal`：
 * 经 `className` 放宽卡片（宽度取基线稿 `.task-create-dialog` 的 620px）并以视口为上限，经 `contentClassName` 让标题与正文区滚动，
 * 按钮行始终可见。样式随弹窗渲染（`<WideModalStyle />` 放进弹窗正文）；选择器带 `[role="dialog"]`，压过 dsh 的单类选择器。
 * @module @qiaozhi/orkest-core-ui/client/views/wide-modal
 */

/** 传给 dsh `Modal` 的两个类名：`<Modal {...WIDE_MODAL} …>`。 */
export const WIDE_MODAL = { className: 'orkest-modal', contentClassName: 'orkest-modal-content' } as const

export const WIDE_MODAL_CSS = '[role="dialog"].orkest-modal { width: min(620px, 100%); max-height: 100%; }'
  + ' [role="dialog"].orkest-modal > .orkest-modal-content { flex: 1 1 auto; min-height: 0; overflow-y: auto; }'

export function WideModalStyle() {
  return <style>{WIDE_MODAL_CSS}</style>
}
