/**
 * Orkest Web 唯一共享视觉 Token 与基础度量（对应 `docs/design-system/foundations.md`）。
 *
 * 所有前端工作面与插件（`core-ui` / `artifact` / `evidence` / `notify` 等）必须从此模块消费语义 token、
 * 圆角、字级、等宽字体、z-index 与禁用透明度，不得各自复制 `var(--dsw-alias-*)` 映射表或写静态色值。
 * @module @qiaozhi/orkest-contracts/ui-tokens
 */

const alias = (name: string): `var(--dsw-alias-${string})` => `var(--dsw-alias-${name})`

/** dsh 语义色与表面 token（浅深色由宿主 `body[data-ds-dark-theme]` 自动重映射）。 */
export const UI_TOKENS = {
  bg: alias('bg-base'),
  layer1: alias('bg-layer-1'),
  layer2: alias('bg-layer-2'),
  layer3: alias('bg-layer-3'),
  platform: alias('bg-module-platform'),
  skeleton: alias('bg-skeleton'),
  sidebarFill: 'var(--dsw-specific-sidebar-fill)',
  border: alias('border-l1'),
  border2: alias('border-l2'),
  border3: alias('border-l3'),
  border4: alias('border-l4'),
  label: alias('label-primary'),
  secondary: alias('label-secondary'),
  tertiary: alias('label-tertiary'),
  caption: alias('label-caption'),
  dimmed: alias('label-dimmed'),
  foreground: alias('label-primary-foreground'),
  inverted: alias('label-primary-inverted'),
  link: alias('link'),
  brand: alias('brand-primary'),
  tint: 'var(--dsw-specific-bubble)',
  hover: alias('interactive-bg-hover'),
  hoverSolid: alias('interactive-bg-hover-solid'),
  activeBg: 'var(--dsw-specific-sidebar-nav-item-active-accent)',
  dangerBg: alias('interactive-bg-hover-danger'),
  business: alias('state-business-primary'),
  businessBg: alias('state-business-tertiary'),
  warn: alias('state-warn-primary'),
  warnBg: alias('state-warn-tertiary'),
  warnLabel: alias('state-warn-label'),
  error: alias('state-error-primary'),
  /** dsh 的 `state-error-secondary` 是实心红（深色与 `error-primary` 同色），错误浅底统一消费 `interactive-bg-hover-danger`。 */
  errorBg: alias('interactive-bg-hover-danger'),
  success: alias('state-success-primary'),
  successBg: alias('state-success-tertiary'),
  codeBlock: alias('markdown-code-block'),
  mask1: alias('bg-mask-1'),
  elevationSoft: 'var(--dsw-elevation-soft)',
  elevationProminent: 'var(--dsw-elevation-prominent)',
} as const

/** dsh 6 档标准圆角 + 胶囊（单位 px）。 */
export const UI_RADIUS = {
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
  panel: 20,
  pill: 999,
} as const

/** 全局 6 档 z-index 阶梯（对齐 dsh 0.2.2-rc.5）。 */
export const UI_Z = {
  sticky: 2,
  floatingBar: 4,
  toolbar: 6,
  header: 8,
  drawer: 40,
  inbox: 45,
  blocker: 50,
  toastStack: 60,
  popover: 100,
  modal: 1000,
  portal: 1100,
  submenu: 1101,
} as const

// v2.0 工作面字体栈，保持设计页与宿主下相同的字体回退顺序。
export const UI_FONT_TEXT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'

/** 标准等宽字体栈（代码、路径、命令、哈希统一使用）。 */
export const UI_FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'

/** 不可用与置灰控件的统一透明度（对齐 dsh Button / SegmentedControl）。 */
export const UI_DISABLED_OPACITY = 0.4

/** 整栏 / 整区空态在垂直居中基础上的统一上提距离（px）。 */
export const UI_EMPTY_STATE_LIFT_PX = 64

/** 6 + 1 标准字级阶梯（px）。 */
export const UI_TYPE = {
  h1: { fontSize: 18, lineHeight: '24px', fontWeight: 600 },
  h2: { fontSize: 16, lineHeight: '24px', fontWeight: 600 },
  body: { fontSize: 14, lineHeight: '22px', fontWeight: 400 },
  dense: { fontSize: 13, lineHeight: '20px', fontWeight: 400 },
  aux: { fontSize: 12, lineHeight: '18px', fontWeight: 400 },
  micro: { fontSize: 11, lineHeight: '17px', fontWeight: 500 },
  kpi: { fontSize: 24, lineHeight: '30px', fontWeight: 600 },
} as const
