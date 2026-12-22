/**
 * F055 T008（FR-003 / FR-004 / FR-005 / AC-003 / AC-004 / F055-DOC-020）：
 * 添加 CLI 向导、修改路径、两步移除（影响预览 Modal → dsh RiskConfirmation）与单账号改名/移除确认弹窗。
 */
import { useEffect, useState } from 'react'
import { Button, Input, Modal, RiskConfirmation, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PathVerificationResult, RemovePreviewResult } from '@qiaozhi/orkest-core-service/types'

import type { RuntimeManagementApi } from '../../data/runtime-api.ts'
import { accountRemoveConfirmInfoOf, familyLabelOf } from './model.ts'
import type { ManualReauthPrompt } from './reauth-login.ts'
import type { RuntimeAccountItem, RuntimeFamilyItem } from './model.ts'

const SUPPORTED_CLI_OPTIONS = [
  { value: 'codex', label: 'Codex' },
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'agy', label: 'Antigravity' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'zcode', label: 'zcode' },
] as const

export function AddCliModal({
  open, runtimeId, runtimeApi, editFamily, onClose, onDone, onError,
}: {
  readonly open: boolean
  readonly runtimeId: string
  readonly runtimeApi: RuntimeManagementApi | undefined
  readonly editFamily?: RuntimeFamilyItem
  readonly onClose: () => void
  readonly onDone: (msg: string) => void
  readonly onError: (msg: string) => void
}) {
  const isEdit = editFamily !== undefined
  const [familyId, setFamilyId] = useState<string>(editFamily?.familyId ?? 'codex')
  const [mode, setMode] = useState<'auto' | 'manual'>(isEdit ? 'manual' : 'auto')
  const [path, setPath] = useState('')
  const [profileName, setProfileName] = useState('')
  const [verified, setVerified] = useState<PathVerificationResult | undefined>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setFamilyId(editFamily?.familyId ?? 'codex')
    setMode(editFamily === undefined ? 'auto' : 'manual')
    setPath('')
    setProfileName('')
    setVerified(undefined)
  }, [open, editFamily])

  const invalidate = (): void => { setVerified(undefined) }

  const handleVerify = async (): Promise<void> => {
    if (runtimeApi === undefined) { onError('运行时管理服务未就绪'); return }
    setBusy(true)
    try {
      const res = await runtimeApi.verifyPath({
        runtimeId, familyId, mode, ...(mode === 'manual' ? { path } : {}), ...(!isEdit && profileName.trim().length > 0 ? { profileName: profileName.trim() } : {}),
      })
      if ('code' in res && res.ok === false && 'message' in res) { onError(res.message); return }
      const v = res as PathVerificationResult
      setVerified(v)
      if (!v.ok) onError(v.reason ?? '核验未通过')
    } finally {
      setBusy(false)
    }
  }

  const handleSubmit = async (): Promise<void> => {
    if (runtimeApi === undefined || verified?.ok !== true || verified.token === undefined) return
    setBusy(true)
    try {
      const common = {
        opId: `${isEdit ? 'editpath' : 'attach'}_${familyId}_${Date.now()}`,
        runtimeId,
        familyId,
        mode,
        ...(verified.resolvedPath === undefined ? (mode === 'manual' ? { path } : {}) : { path: verified.resolvedPath }),
        ...(verified.fileIdentity === undefined ? {} : { fileIdentity: verified.fileIdentity }),
        ...(verified.configRevisions === undefined ? {} : { configRevisions: verified.configRevisions }),
        verificationToken: verified.token,
      }
      const res = isEdit
        ? await runtimeApi.editCliPath({ ...common, expectedRevision: editFamily.revision })
        : await runtimeApi.attachCli({ ...common, profileName: profileName.trim() })
      if ('message' in res && res.ok === false) { onError(res.message); return }
      if (!res.ok) { onError(res.reason ?? (isEdit ? '修改路径失败' : '接入失败')); return }
      onDone(isEdit ? `已更新 ${familyLabelOf(familyId)} 可执行文件路径` : `已接入 ${familyLabelOf(familyId)}`)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const canVerify = !busy && (isEdit || profileName.trim().length > 0)
  const canSubmit = canVerify && verified?.ok === true

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEdit ? `修改 ${editFamily.label} 可执行文件路径` : '添加 CLI'}
      closeLabel={isEdit ? '关闭修改路径弹窗' : '关闭添加 CLI 弹窗'}
      footer={
        <div className="rt2-actions">
          <Button variant="outline" size="sm" onClick={onClose}>取消</Button>
          <Button variant="outline" size="sm" disabled={!canVerify} onClick={() => { void handleVerify() }}>
            {busy ? '核验中…' : '核验路径与能力'}
          </Button>
          <Button variant="primary" size="sm" data-rt-add-cli-submit="" disabled={!canSubmit} onClick={() => { void handleSubmit() }}>
            {isEdit ? '确认修改路径' : '确认接入'}
          </Button>
        </div>
      }
    >
      <div data-rt-add-cli-modal="" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {!isEdit && (
          <div className="rt2-field">
            <label>选择 CLI 类型</label>
            <div className="rt2-model-list">
              {SUPPORTED_CLI_OPTIONS.map(opt => (
                <button key={opt.value} type="button" className="rt2-pill-btn" aria-pressed={familyId === opt.value} onClick={() => { setFamilyId(opt.value); invalidate() }}>
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {!isEdit && (
          <div className="rt2-field">
            <label htmlFor="f055-profile-name">账号 Profile 名称（必填，支持中文与同名）</label>
            <Input id="f055-profile-name" data-modal-autofocus="" value={profileName} onChange={e => { setProfileName(e.target.value); invalidate() }} placeholder="例如：工作号、个人主号" />
          </div>
        )}
        <div className="rt2-field">
          <label>可执行文件发现方式（主机：{runtimeId}）</label>
          <SegmentedControl
            id="f055-path-mode"
            value={mode}
            options={[{ value: 'auto', label: '自动发现' }, { value: 'manual', label: '手动指定主机路径' }]}
            label="路径发现方式"
            onChange={v => { setMode(v); invalidate() }}
          />
        </div>
        {mode === 'manual' && (
          <div className="rt2-field">
            <label htmlFor="f055-manual-path">执行主机可执行文件路径</label>
            <Input id="f055-manual-path" value={path} onChange={e => { setPath(e.target.value); invalidate() }} placeholder="/usr/local/bin/codex" />
          </div>
        )}
        {verified !== undefined && (
          <div className={`rt2-banner ${verified.ok ? '' : 'rt2-banner--error'}`}>
            <span>{verified.ok ? `核验通过：${verified.resolvedPath ?? '自动发现'}${verified.version === undefined ? '' : `（${verified.version}）`}` : (verified.reason ?? '核验未通过')}</span>
          </div>
        )}
      </div>
    </Modal>
  )
}

export function RemoveFamilyModals({
  family, preview, step, onCancel, onProceedRisk, onConfirmRisk,
}: {
  readonly family: RuntimeFamilyItem | undefined
  readonly preview: RemovePreviewResult['preview'] | undefined
  readonly step: 'closed' | 'preview' | 'risk'
  readonly onCancel: () => void
  readonly onProceedRisk: () => void
  readonly onConfirmRisk: () => void
}) {
  const [ack, setAck] = useState(false)
  if (family === undefined || preview === undefined || step === 'closed') return null

  if (step === 'preview') {
    return (
      <Modal
        open
        onClose={onCancel}
        title={`移除 ${family.label}`}
        closeLabel="关闭移除预览"
        tone="warning"
        footer={
          <div className="rt2-actions">
            <Button variant="outline" size="sm" onClick={onCancel}>取消</Button>
            <Button variant="primary" size="sm" data-rt-remove-next="" onClick={() => { setAck(false); onProceedRisk() }}>继续确认</Button>
          </div>
        }
      >
        <div data-rt-remove-preview="" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p className="rt2-meta">执行主机：{preview.runtimeId} · 稳定家族 ID：{preview.familyId}</p>
          <div>
            <strong style={{ fontSize: 13 }}>将退出登录的账号（{preview.accounts.length}）</strong>
            {preview.accounts.map(a => (
              <div key={a.accountId} className="rt2-row" style={{ marginTop: 6 }}>
                <span>{a.profileName}</span>
                <Tag tone="neutral">{a.executorId}（{a.accountId}）</Tag>
              </div>
            ))}
          </div>
          <p className="rt2-meta">受影响在途阻塞项：{preview.blockers.length} 项；保留数据：{preview.preservedData.join('、')}。</p>
        </div>
      </Modal>
    )
  }

  return (
    <RiskConfirmation
      open
      title={`确认移除 ${family.label} 并退出登录`}
      description={`将在执行主机 ${preview.runtimeId} 上清除 ${preview.accounts.length} 个受管账号的登录凭据，并从运行时隐藏此 CLI。主机程序、执行器插件和历史会话保留；重新添加后须逐账号重新登录。`}
      acknowledgeLabel="我已了解将清除上述账号的登录凭据，且移除期间无法取消已开始的清除"
      cancelLabel="返回取消"
      closeLabel="关闭风险确认"
      confirmLabel="移除并退出登录"
      acknowledged={ack}
      onAcknowledgedChange={setAck}
      onCancel={onCancel}
      onConfirm={onConfirmRisk}
    />
  )
}

export function AccountRemoveModal({
  account, onCancel, onConfirm,
}: {
  readonly account: RuntimeAccountItem | undefined
  readonly onCancel: () => void
  readonly onConfirm: (account: RuntimeAccountItem) => void
}) {
  if (account === undefined) return null
  const info = accountRemoveConfirmInfoOf(account)
  return (
    <Modal
      open
      onClose={onCancel}
      title={`移除账号 ${info.profileName}`}
      closeLabel="关闭移除账号确认"
      tone="warning"
      footer={
        <div className="rt2-actions">
          <Button variant="outline" size="sm" onClick={onCancel}>取消</Button>
          <Button variant="primary" size="sm" data-rt-account-remove-confirm="" onClick={() => { onConfirm(account) }}>确认移除登记</Button>
        </div>
      }
    >
      <div data-rt-account-remove-modal="" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <p style={{ margin: 0, fontSize: 13 }} data-rt-account-remove-id="">{info.idLine}</p>
        {info.bindingDir !== undefined && <p className="rt2-meta">私有目录（保留）：{info.bindingDir}</p>}
        <p className="rt2-meta">移除仅撤销账号登记并结束该账号常驻进程，保留私有目录、登录态与历史组合引用，后续可按原 ID 恢复。</p>
      </div>
    </Modal>
  )
}

export function AccountRenameModal({
  account, onCancel, onConfirm,
}: {
  readonly account: RuntimeAccountItem | undefined
  readonly onCancel: () => void
  readonly onConfirm: (account: RuntimeAccountItem, nextName: string) => void
}) {
  const [name, setName] = useState(account?.profileName ?? '')
  if (account === undefined) return null
  return (
    <Modal
      open
      onClose={onCancel}
      title="重命名账号 Profile"
      closeLabel="关闭重命名弹窗"
      footer={
        <div className="rt2-actions">
          <Button variant="outline" size="sm" onClick={onCancel}>取消</Button>
          <Button variant="primary" size="sm" disabled={name.trim().length === 0} onClick={() => { onConfirm(account, name.trim()) }}>保存名称</Button>
        </div>
      }
    >
      <div className="rt2-field">
        <label htmlFor="f055-rename-profile">显示名称（稳定账号 ID：{account.executorId} 不变）</label>
        <Input id="f055-rename-profile" data-modal-autofocus="" value={name} onChange={e => { setName(e.target.value) }} />
      </div>
    </Modal>
  )
}

export function ManualReauthModal({
  prompt, onCancel, onConfirm,
}: {
  readonly prompt: ManualReauthPrompt | undefined
  readonly onCancel: () => void
  readonly onConfirm: (prompt: ManualReauthPrompt) => void
}) {
  if (prompt === undefined) return null
  return (
    <Modal
      open
      onClose={onCancel}
      title={`确认重新授权 · ${prompt.account.profileName}`}
      closeLabel="关闭人工续办弹窗"
      footer={
        <div className="rt2-actions">
          <Button variant="outline" size="sm" onClick={onCancel}>取消</Button>
          <Button variant="primary" size="sm" data-rt-manual-reauth-confirm="" onClick={() => { onConfirm(prompt) }}>确认当前登录并恢复派工</Button>
        </div>
      }
    >
      <div data-rt-manual-reauth-modal="" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <p style={{ margin: 0, fontSize: 13 }}>账号：{prompt.account.profileName}（{prompt.account.executorId}）</p>
        <p className="rt2-meta">{prompt.reason}</p>
        <p className="rt2-meta">该 CLI 未提供授权签发时间；确认已在执行主机核实目标账号登录态后，可解除本代次重新授权限制。</p>
      </div>
    </Modal>
  )
}
