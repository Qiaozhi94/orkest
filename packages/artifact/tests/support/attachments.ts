/**
 * dsh `attachments` 测试支架：优先挂**真实**的 `@deepseek-ai/dsh-attachment-local`（dsh 0.2.1 检出里已构建的 `lib/index.js`，
 * 即 dsh-base 的 `attachment-local` 行装载的同一份，T003 探针同法），`dshHome` 指向临时目录，不碰 `~/.dsh`。
 *
 * 检出不在（换机器）时退回一个**按 T003 实测语义**写的替身：id = `sha256:<hex>`、名字去目录、篡改与长度不符在流**末尾**才报
 * `ATTACHMENT_CORRUPT`（之前的块照样交出）、缺失 `ATTACHMENT_NOT_FOUND`、非法 id `INVALID_ATTACHMENT_REF`、对象损坏后再存同内容
 * 仍报 `ATTACHMENT_CORRUPT`。两种模式都提供 `tamper` / `remove`，用例不分模式。
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { AttachmentRefLike } from '@qiaozhi/orkest-contracts'

import type { AttachmentsPort } from '../../src/ports.ts'
import { assertDshSrc, dshSrcOf } from '../../../../tools/dsh-pin.mjs'

// dsh 检出只经 tools/dsh-pin.mjs 解析（`DSH_SRC` 可覆盖）；装真实 attachment-local 前断言检出版本（F052 FR-003）。
const DSH_SRC = dshSrcOf()
const LOCAL_PKG = join(DSH_SRC, 'packages/attachment/attachment-local')
const LOCAL_LIB = join(LOCAL_PKG, 'lib/index.js')

export interface AttachmentsHandle {
  readonly mode: 'real' | 'fake'
  /** 计数包装后的端口（插件用它）。 */
  readonly port: AttachmentsPort
  /** `saveFileStream` 被调用的次数。 */
  saves(): number
  /** 让下一次起的 `saveFileStream` 返回改写过的引用（模拟存出的 id 与内容不符）。 */
  lieOnSave(lie: ((ref: AttachmentRefLike) => AttachmentRefLike) | undefined): void
  /** 读完整个流（测试核对内容用）。 */
  read(ref: AttachmentRefLike): Promise<Uint8Array>
  /** 同长度翻转首字节（篡改已存对象）。 */
  tamper(ref: AttachmentRefLike): Promise<void>
  /** 删掉对象与别名（缺失）。 */
  remove(ref: AttachmentRefLike): Promise<void>
  dispose(): Promise<void>
}

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

function attachmentError(code: string): Error {
  return Object.assign(new Error(code), { name: 'AttachmentError', code })
}

async function collect(data: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  for await (const chunk of data) parts.push(chunk)
  return new Uint8Array(Buffer.concat(parts))
}

/** 与上游同口径的名字清洗：去目录、替换保留字符、缺省 `file`。 */
function sanitize(name: string | undefined): string {
  const leaf = (name ?? '').split(/[\\/]/u).pop() ?? ''
  const cleaned = leaf.replace(/[<>:"|?*]/gu, '_')
  return cleaned === '' ? 'file' : cleaned
}

interface RawStore {
  saveFileStream(input: { data: AsyncIterable<Uint8Array>; name?: string; signal?: AbortSignal }): Promise<AttachmentRefLike>
  readFileStream(ref: AttachmentRefLike, signal?: AbortSignal): AsyncIterable<Uint8Array>
}

class FakeStore implements RawStore {
  readonly objects = new Map<string, Uint8Array>()
  readonly names = new Set<string>()

  async saveFileStream(input: { data: AsyncIterable<Uint8Array>; name?: string }): Promise<AttachmentRefLike> {
    const bytes = await collect(input.data)
    const hex = sha(bytes)
    const existing = this.objects.get(hex)
    if (existing !== undefined && sha(existing) !== hex) throw attachmentError('ATTACHMENT_CORRUPT')
    if (existing === undefined) this.objects.set(hex, bytes)
    const name = sanitize(input.name)
    this.names.add(`${hex}/${name}`)
    return { attachmentId: `sha256:${hex}`, name, bytes: bytes.byteLength }
  }

  async *readFileStream(ref: AttachmentRefLike): AsyncIterable<Uint8Array> {
    const match = /^sha256:([0-9a-f]{64})$/u.exec(ref.attachmentId)
    if (match === null) throw attachmentError('INVALID_ATTACHMENT_REF')
    const hex = match[1] as string
    const bytes = this.objects.get(hex)
    if (bytes === undefined || !this.names.has(`${hex}/${ref.name}`)) throw attachmentError('ATTACHMENT_NOT_FOUND')
    for (let i = 0; i < bytes.byteLength; i += 65_536) yield bytes.subarray(i, i + 65_536)
    if (bytes.byteLength !== ref.bytes || sha(bytes) !== hex) throw attachmentError('ATTACHMENT_CORRUPT')
  }
}

interface RealStore extends RawStore {
  readonly root: string
  fileHostPath(ref: AttachmentRefLike): string | undefined
}

async function mountReal(home: string): Promise<{ store: RealStore; dispose(): Promise<void> }> {
  assertDshSrc(DSH_SRC)
  const req = createRequire(join(LOCAL_PKG, 'package.json'))
  const { Context } = await import(pathToFileURL(req.resolve('@deepseek-ai/cordis')).href) as { Context: new () => any }
  const Local = (await import(pathToFileURL(LOCAL_LIB).href) as { default: unknown }).default
  const ctx = new Context()
  const store = await new Promise<RealStore>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('attachments 服务未就绪')) }, 5000)
    ctx.plugin({ name: 'artifact-test-attachments-consumer', inject: ['attachments'], apply(inner: { attachments: RealStore }) { clearTimeout(timer); resolve(inner.attachments) } })
    ctx.plugin(Local, { dshHome: home })
  })
  return { store, dispose: () => ctx.fiber.dispose() }
}

export async function mountAttachments(home: string): Promise<AttachmentsHandle> {
  const real = existsSync(LOCAL_LIB) ? await mountReal(home) : undefined
  const fake = real === undefined ? new FakeStore() : undefined
  const raw: RawStore = real?.store ?? (fake as FakeStore)
  let saves = 0
  let lie: ((ref: AttachmentRefLike) => AttachmentRefLike) | undefined
  const port: AttachmentsPort = {
    saveFileStream: async input => {
      saves++
      const ref = await raw.saveFileStream(input as never)
      return lie === undefined ? ref : lie(ref)
    },
    readFileStream: (ref, signal) => raw.readFileStream(ref, signal),
  }
  const objectPath = (store: RealStore, ref: AttachmentRefLike): string => {
    const hex = ref.attachmentId.slice('sha256:'.length)
    return join(store.root, 'file-objects', hex.slice(0, 2), hex)
  }
  return {
    mode: real === undefined ? 'fake' : 'real',
    port,
    saves: () => saves,
    lieOnSave: next => { lie = next },
    read: async ref => collect(raw.readFileStream(ref)),
    tamper: async ref => {
      if (fake !== undefined) {
        const hex = ref.attachmentId.slice('sha256:'.length)
        const bytes = Buffer.from(fake.objects.get(hex) ?? [])
        bytes[0] = (bytes[0] ?? 0) ^ 0xff
        fake.objects.set(hex, bytes)
        return
      }
      const store = (real as { store: RealStore }).store
      const path = store.fileHostPath(ref) as string
      await chmod(path, 0o600)
      const bytes = await readFile(path)
      bytes[0] = (bytes[0] ?? 0) ^ 0xff
      await writeFile(path, bytes) // 同一 inode：别名与对象是硬链接，一起被改
      await chmod(path, 0o400)
    },
    remove: async ref => {
      if (fake !== undefined) { fake.objects.delete(ref.attachmentId.slice('sha256:'.length)); return }
      const store = (real as { store: RealStore }).store
      await rm(store.fileHostPath(ref) as string, { force: true })
      await rm(objectPath(store, ref), { force: true })
    },
    dispose: async () => { await real?.dispose() },
  }
}
