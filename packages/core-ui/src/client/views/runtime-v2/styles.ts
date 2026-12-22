/**
 * F055（UX-001 / P-01..P-15）：新运行时工作面样式表。
 * 100% 消费 dsh `--dsw-*` 语义色与设计规范字级/圆角/间距，零裸静态色值，零私有颜色别名。
 */

export const RUNTIME_V2_CSS = `
.rt2-surface{background:var(--dsw-alias-bg-base)}
.rt2-main{min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.rt2-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:18px 28px 12px;flex-wrap:wrap}
.rt2-head-title{min-width:0;display:flex;flex-direction:column;gap:4px}
.rt2-head-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rt2-head-line h1{margin:0;font-size:18px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}
.rt2-meta{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.rt2-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rt2-tabs-wrap{padding:0 28px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.rt2-tabs{display:flex;align-items:center;gap:18px;overflow-x:auto}
.rt2-tab{position:relative;height:38px;padding:0 2px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:22px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.rt2-tab:hover{color:var(--dsw-alias-label-primary)}
.rt2-tab[aria-selected="true"]{color:var(--dsw-alias-label-primary);font-weight:600}
.rt2-tab[aria-selected="true"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;background:var(--dsw-alias-interactive-primary)}
.rt2-tab:focus-visible,.rt2-btn:focus-visible{outline:2px solid var(--dsw-alias-interactive-primary);outline-offset:-2px;border-radius:6px}
.rt2-stage{flex:1;min-height:0;overflow-y:auto;padding:18px 28px 28px;display:flex;flex-direction:column;gap:18px}
.rt2-banner{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);flex-wrap:wrap}
.rt2-banner--warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary) 30%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary) 10%,transparent)}
.rt2-banner--error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 24%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.rt2-section{display:flex;flex-direction:column;gap:12px}
.rt2-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.rt2-section-title{margin:0;font-size:14px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary)}
.rt2-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
.rt2-card{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rt2-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.rt2-card-name{display:flex;align-items:center;gap:8px;min-width:0;font-size:14px;line-height:22px;font-weight:600}
.rt2-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1)}
.rt2-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rt2-acc-cols{display:grid;grid-template-columns:minmax(140px,1.4fr) minmax(96px,0.7fr) minmax(120px,1fr) auto;align-items:center;gap:10px;width:100%}
.rt2-acc-status{display:inline-flex;align-items:center;gap:6px;text-align:left;font-size:13px;line-height:20px}
.rt2-muted{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.rt2-pill-btn{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer}
.rt2-pill-btn[aria-pressed="true"]{background:var(--dsw-specific-sidebar-nav-item-active-accent);border-color:var(--dsw-alias-interactive-primary)}
.rt2-model-list{display:flex;flex-wrap:wrap;gap:8px}
.rt2-disabled{opacity:0.4;cursor:not-allowed}
.rt2-kv{display:grid;grid-template-columns:140px 1fr;gap:6px 12px;font-size:13px;line-height:20px}
.rt2-field{display:flex;flex-direction:column;gap:6px;margin-bottom:12px}
.rt2-field label{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}
.rt2-surface .quota-windows{margin:0;padding:0;list-style:none}
.rt2-surface .quota-row{grid-template-columns:auto minmax(0,1fr)}
.rt2-surface .quota-value{white-space:nowrap}
.rt2-surface .quota-label{display:inline-block;min-width:52px}
.rt2-surface .quota-meter{display:inline-block;vertical-align:middle;width:76px;margin-inline:4px 8px}
.rt2-surface .quota-meter>span{display:inline-block;vertical-align:top}
.rt2-surface .quota-pct{display:inline-block;min-width:44px}
.rt2-surface .quota-row[data-quota-window="full"] .quota-pct{color:var(--dsw-alias-state-error-primary)}
.rt2-surface .quota-row[data-quota-window="full"] .quota-meter>span{background:var(--dsw-alias-state-error-primary)}
@media (max-width: 768px){
  [data-f055-runtime]{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}
  [data-f055-runtime] .sp-list{border-right:0;border-bottom:1px solid var(--dsw-alias-border-l2)}
  .rt2-head,.rt2-tabs-wrap,.rt2-stage{padding-left:14px;padding-right:14px}
  .rt2-grid{grid-template-columns:1fr}
  .rt2-acc-cols{grid-template-columns:1fr auto}
}
`
