/** Copilot 附件收件箱：只读取用户明确选择/拖入的文件，返回受限内容与摘要。 */

import { randomUUID, createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { dialog } from 'electron'

export type AttachmentKind = 'airfoil' | 'planar' | 'mesh' | 'cad' | 'project' | 'document' | 'code' | 'unknown'

export interface IncomingAttachment {
  id: string
  name: string
  extension: string
  kind: AttachmentKind
  bytes: number
  sha256: string
  text?: string
  dataBase64?: string
  truncated: boolean
  note: string
}

const EXTENSIONS: Record<string, AttachmentKind> = {
  dat: 'airfoil', txt: 'airfoil', csv: 'airfoil', vsp: 'airfoil',
  dxf: 'planar', svg: 'planar',
  stl: 'mesh', glb: 'mesh', obj: 'mesh',
  step: 'cad', stp: 'cad',
  fastlda: 'project', json: 'project',
  md: 'document', pdf: 'document',
  py: 'code', ts: 'code', js: 'code', mjs: 'code', ps1: 'code', cmd: 'code',
}
const TEXT_KINDS = new Set<AttachmentKind>(['airfoil', 'planar', 'project', 'document', 'code'])
const MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024
const MAX_TEXT_BYTES = 4 * 1024 * 1024
const MAX_TOTAL_BYTES = 128 * 1024 * 1024

function kindOf(extension: string): AttachmentKind {
  return EXTENSIONS[extension] ?? 'unknown'
}

async function fromBytes(nameValue: string, bytesValue: Uint8Array): Promise<IncomingAttachment> {
  const name = basename(nameValue).slice(0, 180) || 'attachment'
  const extension = extname(name).slice(1).toLowerCase()
  const kind = kindOf(extension)
  const bytes = Uint8Array.from(bytesValue)
  if (bytes.byteLength === 0) throw new Error(`${name} 是空文件`)
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Error(`${name} 超过 64 MB 单附件上限`)
  const base: IncomingAttachment = {
    id: `att_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    name, extension, kind, bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    truncated: false,
    note: kind === 'unknown' ? '未识别的扩展名；只提供字节与哈希，不假装已解析。' : '已完成格式级收件，语义解析由对应适配器执行。',
  }
  if (TEXT_KINDS.has(kind) && (kind !== 'project' || extension === 'json') && bytes.byteLength <= MAX_TEXT_BYTES) {
    return { ...base, text: new TextDecoder('utf-8', { fatal: false }).decode(bytes) }
  }
  if (kind === 'document' && extension === 'pdf') {
    return { ...base, note: 'PDF 已收件；当前实验版只提取元数据，需后续接入文档解析器。' }
  }
  return { ...base, dataBase64: Buffer.from(bytes).toString('base64'), truncated: bytes.byteLength > MAX_TEXT_BYTES && TEXT_KINDS.has(kind) }
}

export async function importAttachments(payload: unknown): Promise<IncomingAttachment[]> {
  const input = typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {}
  const supplied = Array.isArray(input.files) ? input.files : []
  const output: IncomingAttachment[] = []
  let total = 0
  const append = async (name: string, bytes: Uint8Array): Promise<void> => {
    const item = await fromBytes(name, bytes)
    total += item.bytes
    if (total > MAX_TOTAL_BYTES) throw new Error('单批附件超过 128 MB 上限')
    output.push(item)
  }
  for (const item of supplied.slice(0, 12)) {
    const file = typeof item === 'object' && item !== null ? item as Record<string, unknown> : {}
    const bytes = file.bytes instanceof Uint8Array ? file.bytes : Array.isArray(file.bytes) ? Uint8Array.from(file.bytes as number[]) : null
    if (!bytes) throw new Error('拖入附件缺少有效字节')
    await append(typeof file.name === 'string' ? file.name : 'attachment', bytes)
  }
  let paths = Array.isArray(input.paths) ? input.paths.filter((path): path is string => typeof path === 'string' && path.length > 0).slice(0, 12) : []
  if (paths.length === 0 && supplied.length === 0) {
    const chosen = await dialog.showOpenDialog({
      title: '添加 Copilot 附件', properties: ['openFile', 'multiSelections'],
      filters: [{ name: '设计与资料', extensions: [...Object.keys(EXTENSIONS)] }, { name: '所有文件', extensions: ['*'] }],
    })
    paths = chosen.canceled ? [] : chosen.filePaths.slice(0, 12)
  }
  for (const path of paths) {
    const info = await stat(path)
    if (!info.isFile()) throw new Error(`${basename(path)} 不是普通文件`)
    if (info.size > MAX_ATTACHMENT_BYTES) throw new Error(`${basename(path)} 超过 64 MB 单附件上限`)
    await append(basename(path), await readFile(path))
  }
  return output
}
