/**
 * F015 T024 —— 浏览器侧把内容交给用户保存（补丁文本、校验后的 revision 字节）。只触发下载，不碰工作区。
 * @module @qiaozhi/orkest-artifact/client/download
 */

function save(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => { URL.revokeObjectURL(url) }, 0)
}

export function saveText(name: string, text: string): void {
  save(name, new Blob([text], { type: 'text/x-patch;charset=utf-8' }))
}

export function saveBase64(name: string, base64: string): void {
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  save(name, new Blob([bytes], { type: 'application/octet-stream' }))
}
