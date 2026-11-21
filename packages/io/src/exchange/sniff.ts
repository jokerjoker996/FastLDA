/**
 * 文件类型嗅探（CHK-FILE-00 A1：**格式嗅探与扩展名必须一致**，不按扩展名信任）。
 *
 * 05 §9.1 R-13 明确要求"类型嗅探（不按扩展名信任）"：用户把 `.step` 改名成 `.glb`
 * 是最常见的输入错误，必须靠魔数识别而不是靠后缀。
 */

import { readUint32LE, startsWithBytes, utf8Decode } from '../util/bytes'
import { GLB_MAGIC } from './glb'

export type ExchangeFormat = 'glb' | 'gltf' | 'stl' | 'obj' | 'step' | 'zip' | 'json' | 'unknown'

export interface SniffResult {
  format: ExchangeFormat
  /** 是否由魔数/结构直接判定（false = 只能靠文本启发式） */
  confident: boolean
  evidence: string
  extension?: string
  /** 扩展名暗示的格式与嗅探结果不一致（A1 违规，按 CHK-FILE-00 处理） */
  extensionMismatch: boolean
}

const EXTENSION_FORMATS: Readonly<Record<string, ExchangeFormat>> = {
  glb: 'glb',
  gltf: 'gltf',
  stl: 'stl',
  obj: 'obj',
  step: 'step',
  stp: 'step',
  zip: 'zip',
  fastlda: 'zip',
  json: 'json'
}

export function formatFromExtension(fileName: string | undefined): ExchangeFormat | undefined {
  if (!fileName) return undefined
  const at = fileName.lastIndexOf('.')
  if (at < 0) return undefined
  return EXTENSION_FORMATS[fileName.slice(at + 1).toLowerCase()]
}

export function sniffFormat(bytes: Uint8Array, fileName?: string): SniffResult {
  const extension = fileName && fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase() : undefined
  const expected = formatFromExtension(fileName)
  const result = sniffBody(bytes)
  return {
    ...result,
    ...(extension === undefined ? {} : { extension }),
    extensionMismatch: expected !== undefined && result.format !== 'unknown' && expected !== result.format
  }
}

function sniffBody(bytes: Uint8Array): Omit<SniffResult, 'extension' | 'extensionMismatch'> {
  if (bytes.byteLength === 0) {
    return { format: 'unknown', confident: true, evidence: '空文件' }
  }

  // GLB：魔数 + 版本
  if (bytes.byteLength >= 12 && readUint32LE(bytes, 0) === GLB_MAGIC) {
    return { format: 'glb', confident: true, evidence: 'GLB 魔数 glTF' }
  }

  // ZIP：本地头魔数 PK\x03\x04
  if (startsWithBytes(bytes, 'PK\u0003\u0004')) {
    return { format: 'zip', confident: true, evidence: 'ZIP 本地文件头 PK\\x03\\x04' }
  }

  // STEP：ISO-10303-21 头（CHK-FILE-03 的正向判据）
  const headText = utf8Decode(bytes.subarray(0, Math.min(bytes.byteLength, 4096)))
  const headTrimmed = headText.replace(/^\uFEFF/, '').trimStart()
  if (headTrimmed.toUpperCase().startsWith('ISO-10303-21')) {
    return { format: 'step', confident: true, evidence: 'ISO-10303-21 头' }
  }

  // ASCII STL：solid + facet
  const headLower = headTrimmed.toLowerCase()
  if (headLower.startsWith('solid') && (headLower.includes('facet') || headLower.includes('endsolid'))) {
    return { format: 'stl', confident: true, evidence: 'ASCII STL solid/facet' }
  }

  // JSON / glTF：首个非空白字符是 { 或 [
  if (headTrimmed.startsWith('{') || headTrimmed.startsWith('[')) {
    if (headTrimmed.includes('"asset"') && headTrimmed.includes('"version"')) {
      return { format: 'gltf', confident: false, evidence: 'JSON 文本含 asset.version（疑似 glTF）' }
    }
    return { format: 'json', confident: false, evidence: 'JSON 文本' }
  }

  // OBJ：v/vn/f 行
  if (/^v\s+-?[\d.]+\s+-?[\d.]+\s+-?[\d.]+/m.test(headText)) {
    return { format: 'obj', confident: false, evidence: '文本含 OBJ 顶点行（v x y z）' }
  }

  // 二进制 STL：84 + 50×N 自洽
  if (bytes.byteLength >= 84) {
    const triCount = readUint32LE(bytes, 80)
    if (84 + triCount * 50 === bytes.byteLength) {
      return { format: 'stl', confident: false, evidence: '二进制 STL 头部计数与文件大小自洽' }
    }
  }

  return { format: 'unknown', confident: false, evidence: '无已知魔数或结构特征' }
}

/** 是否属于本领域支持的网格交换格式（STEP 仅导入预览，见 05 §1.3）。 */
export function isMeshFormat(format: ExchangeFormat): boolean {
  return format === 'glb' || format === 'gltf' || format === 'stl' || format === 'obj'
}
