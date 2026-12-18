/**
 * F038（FR-007）—— 新建页卡片底部的下拉小件：一个触发键（带 ▾）+ dsh `Menu`。审批档、行为、模型组合、「仅创建」共用。
 * 触发键带调用方给的数据锚点（`attr`），菜单项的锚点由调用方放在 `label` 里。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/chip-menu
 */
import { WorkbenchIcon } from '../workbench-icon.tsx'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'

export interface ChipMenuProps {
  /** 触发键上的数据属性名（如 `data-new-entry-behavior-menu`）。 */
  readonly attr: string
  /** 触发键上的值（如当前选中的 id），缺省为空串。 */
  readonly attrValue?: string
  readonly text: ReactNode
  readonly items: readonly MenuEntry[]
  readonly selectedId?: string
  readonly onSelect: (id: string) => void
  readonly disabled?: boolean
  readonly title?: string
  readonly ariaLabel?: string
  /** 菜单向上弹（卡片贴着窗口底部时）。 */
  readonly side?: 'top' | 'bottom'
  readonly align?: 'start' | 'end'
  /** 触发键只显示 ▾（分体按钮的小箭头；BUG-20261017010：原先连 ▾ 都没画，是一块空按钮）。 */
  readonly caretOnly?: boolean
  readonly entry?: boolean
  /** 触发键样式：缺省照旧（小箭头实底、其余描边）；新建页照 dsh 输入框用无描边（BUG-20261031003）。 */
  readonly variant?: 'outline' | 'ghost' | 'primary'
}

export function ChipMenu({ attr, attrValue = '', text, items, selectedId, onSelect, disabled = false, title, ariaLabel, side = 'bottom', align = 'start', caretOnly = false, entry = false, variant }: ChipMenuProps) {
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open} portal align={align} side={side} items={items} {...(selectedId === undefined ? {} : { selectedId })}
      onClose={() => { setOpen(false) }} onSelect={id => { setOpen(false); onSelect(id) }}
      anchor={entry ? (
        <button type="button" className={`dsh-btn dsh-btn--ghost dsh-btn--${caretOnly ? 'icon-sm' : 'sm'}`} {...{ [attr]: attrValue }}
          aria-haspopup="menu" aria-expanded={open} aria-label={ariaLabel} title={title} disabled={disabled} onClick={() => { setOpen(!open) }}>
          {text}<WorkbenchIcon name="down" size={caretOnly ? 16 : 13} />
        </button>
      ) : (
        <Button size="sm" variant={variant ?? (caretOnly ? 'primary' : 'outline')} {...{ [attr]: attrValue }} aria-haspopup="menu" aria-expanded={open} disabled={disabled} {...(title === undefined ? {} : { title })} {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
          onClick={() => { setOpen(!open) }}>{caretOnly ? '▾' : <>{text} ▾</>}</Button>
      )}
    />
  )
}
