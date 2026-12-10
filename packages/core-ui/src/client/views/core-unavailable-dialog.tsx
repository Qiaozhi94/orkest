/**
 * BUG-20261012001 —— Core 服务没在跑时的阻断说明：说明缺了什么、怎么补，不让人误以为在加载。盖住整个 Orkest 工作面（任务列表、
 * 会话都在其下），没有关闭入口；检测到恢复后自动消失，也可以手动「重新检测」。
 *
 * 不用 dsh `Modal`（整页遮罩）：首启时 dsh 自己的声明框 / 引导框要先能点，补前置又可能要用 dsh 的设置与插件管理页——整页遮罩会把
 * 这些一并挡住（e2e 在全新 home 上实测：本窗挡住了 dsh 的「Continue」）。所以只盖工作面所在的面板。
 * @module @qiaozhi/orkest-core-ui/client/views/core-unavailable-dialog
 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import type { CoreDiagnosis } from '../core-readiness.ts'
import { diagnosisLines } from '../core-readiness.ts'
import { T } from './styles.ts'

export function CoreUnavailableDialog({ diagnosis, onRecheck }: { readonly diagnosis: CoreDiagnosis; readonly onRecheck: () => void }) {
  return (
    <div data-core-unavailable-mask="" style={{ position: 'absolute', inset: 0, zIndex: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'rgba(0, 0, 0, 0.35)', backdropFilter: 'blur(2px)' }}>
      <div data-core-unavailable="" role="alertdialog" aria-modal="true" aria-label="Orkest 还不能使用"
        style={{ display: 'flex', flexDirection: 'column', gap: 12, boxSizing: 'border-box', width: 'min(620px, 100%)', maxHeight: '100%', overflowY: 'auto', padding: 20, borderRadius: 12, border: `1px solid ${T.border}`, background: T.bg, color: T.label, fontSize: 14, boxShadow: '0 8px 32px rgba(0, 0, 0, 0.25)' }}>
        <strong style={{ fontSize: 16 }}>Orkest 还不能使用</strong>
        <span>Orkest Core 服务没有启动：dsh 缺少它运行所需的插件行，任务与会话都读不到。</span>
        <div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>缺了什么</div>
          <ul data-core-missing="" style={{ margin: 0, paddingLeft: 20 }}>
            {diagnosisLines(diagnosis).map(line => <li key={line}>{line}</li>)}
          </ul>
        </div>
        <div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>怎么补</div>
          <span data-core-howto="">补上缺的插件行后重启 dsh，详见 dsh 启动日志</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button size="sm" variant="primary" onClick={onRecheck}>重新检测</Button>
        </div>
      </div>
    </div>
  )
}
