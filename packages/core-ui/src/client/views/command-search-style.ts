/** v2.0 的搜索对话框和 recent 结果行，作用域限于全局搜索。 */
import { activeTabColor, T } from './styles.ts'

export const searchCss = `
dialog[data-command-search] {
  position: fixed; margin: auto; padding: 22px; box-sizing: border-box;
  width: min(460px, calc(100% - 28px)); max-height: 90dvh; overscroll-behavior: contain;
  border: 1px solid ${T.border2}; border-radius: 16px; box-shadow: var(--dsw-shadow-lv3);
  background: ${T.layer2}; color: ${T.label}; font: inherit;
  &[open] { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
  &::backdrop { background: ${T.mask1}; backdrop-filter: blur(2px); }
  & header, & [data-search-range] { display: flex; align-items: center; gap: 8px; }
  & h2 { flex: 1; margin: 0; font: inherit; font-size: 17px; font-weight: 600; }
  & button { color: ${T.secondary}; background: transparent; border: none; padding: 0; font: inherit; cursor: pointer; }
  & header button { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 6px; }
  & button:hover, & [data-navigating=true] button[aria-selected=true] { background: ${T.hover}; }
  & input {
    width: 100%; height: 40px; min-width: 0; box-sizing: border-box; padding: 8px 10px; font: inherit;
    border: 1px solid ${T.border2}; border-radius: 8px; color: inherit; background: ${T.bg};
  }
  & input:focus, & button:focus-visible { outline: 2px solid ${activeTabColor}; outline-offset: -2px; }
  & [data-search-range] small { flex: 1; }
  & [data-command-search-results] { overflow: auto; min-height: 0; }
  & [data-command-search-hit] {
    display: flex; align-items: center; gap: 11px; text-align: left; color: inherit;
    width: 100%; padding: 12px 16px; border-radius: 8px;
  }
  & [data-command-search-hit] svg { flex: none; align-self: flex-start; margin-top: 3px; color: ${T.secondary}; }
  & [data-command-search-hit] > span { flex: 1; min-width: 0; }
  & strong, & small { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  & strong { font-size: 13px; font-weight: 500; }
  & small, & time { font-size: 12px; line-height: 18px; color: ${T.secondary}; }
  & strong + small { margin-top: 3px; }
}
`
