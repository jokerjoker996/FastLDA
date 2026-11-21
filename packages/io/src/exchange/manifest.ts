/**
 * 导出清单（`fastlda.export-manifest/v1`，05 §4.2 第 2 条）。
 *
 * 为什么必须有它：STL/OBJ 不携带单位、层级、变换与编号，缺了旁车文件，
 * 接收方只能"看见形状"、不能"看见结构"，而 05 的第 6 节检查价值全部依赖可定位的部件编号。
 * GLB 也一并写清单：glTF 的 `extras` 在第三方工具里可能被丢弃（R-10），清单才是真值来源。
 */

import { isRecord } from '../util/guards'
import type { Aabb } from '../math/transform'

export const EXPORT_MANIFEST_SCHEMA = 'fastlda.export-manifest/v1'

export interface ExportManifestFile {
  /** 相对导出目录的文件名 */
  path: string
  /** 部件编号（= GLB 节点名；STL 逐部件文件时就是它） */
  partId?: string
  nodeName?: string
  bytes: number
  /** `sha256:<hex>` */
  sha256: string
  triCount?: number
  /** 世界包围盒（mm，设计系）；接收方可据此复核尺度与朝向 */
  bboxMm?: Aabb
  /** 世界变换（列主序 4×4，设计系 mm）；STL 逐部件文件时用它重建装配 */
  worldMatrix?: number[]
}

export interface ExportManifest {
  schema: typeof EXPORT_MANIFEST_SCHEMA
  /** ISO 时间由调用方注入（内核不读时钟，06 R-B） */
  generatedAt?: string
  format: 'glb' | 'stl' | 'obj' | 'step'
  /** 源单位/轴向（导出物自身的单位靠这份声明，而不是靠"惯例"） */
  sourceUnit: 'mm'
  sourceAxis: 'z-up'
  includeHidden: boolean
  splitParts: boolean
  snapshot: { revision: number; docHash?: string }
  appVersion?: string
  files: ExportManifestFile[]
  /** 未绑定安装点 / 转轴未校准的部件编号（05 §5.5 第 2/4 条） */
  uncalibratedIds: string[]
  notes: string[]
}

export interface BuildExportManifestInput {
  format: ExportManifest['format']
  files: ExportManifestFile[]
  snapshot: { revision: number; docHash?: string }
  includeHidden?: boolean
  splitParts?: boolean
  appVersion?: string
  generatedAt?: string
  uncalibratedIds?: string[]
  notes?: string[]
}

export function buildExportManifest(input: BuildExportManifestInput): ExportManifest {
  return {
    schema: EXPORT_MANIFEST_SCHEMA,
    ...(input.generatedAt === undefined ? {} : { generatedAt: input.generatedAt }),
    format: input.format,
    sourceUnit: 'mm',
    sourceAxis: 'z-up',
    includeHidden: input.includeHidden ?? true,
    splitParts: input.splitParts ?? input.format === 'stl',
    snapshot: input.snapshot,
    ...(input.appVersion === undefined ? {} : { appVersion: input.appVersion }),
    files: input.files,
    uncalibratedIds: input.uncalibratedIds ?? [],
    notes: input.notes ?? []
  }
}

export interface ManifestValidationIssue {
  code: string
  message: string
}

/** 清单结构校验（读回别人的清单/我们自己的清单一律走这里）。 */
export function validateExportManifest(input: unknown): { ok: boolean; issues: ManifestValidationIssue[] } {
  const issues: ManifestValidationIssue[] = []
  if (!isRecord(input)) {
    return { ok: false, issues: [{ code: 'E_MANIFEST_ROOT', message: '清单根节点必须是对象' }] }
  }
  if (input['schema'] !== EXPORT_MANIFEST_SCHEMA) {
    issues.push({
      code: 'E_MANIFEST_SCHEMA',
      message: `清单 schema 必须是 ${EXPORT_MANIFEST_SCHEMA}，实际 ${String(input['schema'])}`
    })
  }
  if (input['sourceUnit'] !== 'mm') {
    issues.push({
      code: 'E_MANIFEST_UNIT',
      message: `清单必须声明 sourceUnit=mm（STL/OBJ 无单位，靠清单补语义），实际 ${String(input['sourceUnit'])}`
    })
  }
  if (input['sourceAxis'] !== 'z-up') {
    issues.push({
      code: 'E_MANIFEST_AXIS',
      message: `清单必须声明 sourceAxis=z-up，实际 ${String(input['sourceAxis'])}`
    })
  }
  const snapshot = input['snapshot']
  if (!isRecord(snapshot) || typeof snapshot['revision'] !== 'number') {
    issues.push({ code: 'E_MANIFEST_SNAPSHOT', message: '清单缺少 snapshot.revision（导出必须绑定版本）' })
  }
  const files = input['files']
  if (!Array.isArray(files) || files.length === 0) {
    issues.push({ code: 'E_MANIFEST_FILES', message: '清单 files 必须是非空数组' })
  } else {
    for (const [index, file] of files.entries()) {
      if (!isRecord(file)) {
        issues.push({ code: 'E_MANIFEST_FILE', message: `files[${index}] 必须是对象` })
        continue
      }
      if (typeof file['path'] !== 'string' || (file['path'] as string).length === 0) {
        issues.push({ code: 'E_MANIFEST_FILE', message: `files[${index}].path 缺失` })
      }
      if (typeof file['bytes'] !== 'number' || (file['bytes'] as number) <= 0) {
        issues.push({ code: 'E_MANIFEST_FILE', message: `files[${index}].bytes 必须是正数` })
      }
      if (typeof file['sha256'] !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(file['sha256'] as string)) {
        issues.push({
          code: 'E_MANIFEST_FILE',
          message: `files[${index}].sha256 必须是 sha256:<64 位小写 hex>`
        })
      }
    }
  }
  return { ok: issues.length === 0, issues }
}

/** 清单文件名：与导出文件同目录、同名加后缀（旁车）。 */
export function manifestFileName(baseFileName: string): string {
  const withoutExt = baseFileName.replace(/\.[^./\\]+$/, '')
  return `${withoutExt}.export-manifest.json`
}
