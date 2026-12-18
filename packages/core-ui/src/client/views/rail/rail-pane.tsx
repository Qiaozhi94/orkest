/**
 * F038 T010（`FR-001` / `UX-001`；design §2）—— 左栏三段骨架（纯展示）：动作行 → 视图行 → 分节列表。
 * 只渲染、不取数：分节标题、是否显示分段开关、空态都来自各面的适配模型（`taskRailModel` / `threadRailModel`）；
 * `face` 供 e2e 区分两面。任务面在 F012 之前视图行只有右侧两枚图标（无分段开关）。
 * @module @qiaozhi/orkest-core-ui/client/views/rail/rail-pane
 */
import type { CSSProperties, ReactNode } from 'react'

import { column, EMPTY_STATE_LIFT_PX, muted, T } from '../styles.ts'
import { RAIL_HOVER_CSS } from './rail-hover.ts'

/** 一段分节：`empty` 与 `rows` 二选一，由适配模型决定（空节给说明、否则给行）。 */
export interface RailSection {
  readonly key: string
  readonly title: ReactNode
  readonly rows?: ReactNode
  readonly empty?: string
}

export interface RailPaneProps {
  readonly face: string
  /** 动作行（新建 / 搜索，带快捷键提示）。 */
  readonly actions: ReactNode
  readonly scope?: ReactNode
  readonly categories?: ReactNode
  /** 视图行（分段开关 + 排序 / 归档图标）；缺省不渲染。 */
  readonly viewRow?: ReactNode
  readonly sections: readonly RailSection[]
  /** 归档视图时视图行换成的标题行（如「归档任务 · N ← 返回」）。 */
  readonly archiveHeader?: ReactNode
  readonly archived?: boolean
  /** 整栏空态（如首次使用「还没有任务」）：给了就不渲染分节，在分节区居中显示它（BUG-20261031001）。 */
  readonly placeholder?: ReactNode
}

/** 整栏空态：按整栏高度（不是动作行之下的剩余高度）居中再上提，与主区空态同一水平线；不挡动作行的点击。 */
const placeholderBox: CSSProperties = { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: `16px 16px ${String(EMPTY_STATE_LIFT_PX)}px`, pointerEvents: 'none' }

export function RailPane({ face, actions, scope, categories, viewRow, sections, archiveHeader, archived, placeholder }: RailPaneProps) {
  return (
    <div className="listing" data-rail-pane={face} style={{ position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', lineHeight: '22px', background: T.sidebarFill }}>
      <style>{RAIL_HOVER_CSS}</style>
      <style>{`
        [data-rail-actions] button, [data-rail-view-row] button[aria-label]:not([data-project-scope]) {
          width: 28px; height: 28px; min-width: 28px; padding: 0; color: ${T.secondary}; border-radius: 6px;
        }
        [data-rail-actions] button { position: relative; overflow: visible; }
        [data-rail-actions] button small {
          position: absolute; right: 0; top: 100%; z-index: 2; visibility: hidden; padding: 4px 8px;
          border-radius: 6px; background: ${T.layer2}; box-shadow: ${T.elevationSoft}; white-space: nowrap;
        }
        [data-rail-actions] button:is(:hover,:focus-visible) small { visibility: visible; }
        [data-rail-row] { margin-inline: 8px; border-radius: 8px; }
        [data-rail-row] [data-row-menu] { opacity: 0; }
        [data-rail-row]:is(:hover, :focus-within) [data-row-menu], [data-rail-row] [data-row-menu]:has([aria-expanded=true]) { opacity: 1; }
        [data-rail-row]:hover { background: ${T.hover}; }
        [data-rail-row]:has([aria-current=true]) { background: var(--ork-row-active, ${T.activeBg}); }
        [data-threads-drawer] [data-rail-actions] { padding-top: 20px; }
      `}</style>
      <div data-rail-actions="" className="sidehead line"><b style={{ flex: 1, paddingLeft: 3, fontWeight: 600 }}>{face === 'thread' ? '会话' : '任务'}</b>{actions}</div>
      {(archiveHeader ?? viewRow) !== undefined && <div data-rail-view-row="" className="sidefilters line">{scope}{archiveHeader ?? viewRow}</div>}
      {categories}
      <div data-rail-body="" data-rail-sections="" style={{ ...column, flex: '1 1 auto' }}>
        {placeholder !== undefined ? <div data-rail-placeholder="" style={placeholderBox}>{placeholder}</div> : sections.map(section => (
          <section key={section.key} data-rail-section={section.key}>
            {section.title && <h3 data-rail-section-title="" data-rail-archive-header={archived ? '' : undefined}>{section.title}</h3>}
            {section.empty === undefined ? section.rows : <div data-rail-empty="" style={{ ...muted, padding: '2px 12px 6px' }}>{section.empty}</div>}
          </section>
        ))}
      </div>
    </div>
  )
}
