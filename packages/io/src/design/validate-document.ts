/**
 * 设计文档结构校验（`fastlda.design/v1`，05 §5.1 / MVD-0）。
 *
 * 定位：**交换边界上的守门人**，不是核心契约的替代品。
 * - 它必须能挡住"文件被手改坏 / 版本不对 / 父级断链 / 资产引用丢失"这类会让几何层崩溃的输入；
 * - 它**不**重复实现命令系统的业务校验（参数上下限、布局规则语义）——那些在 `@fastlda/core`；
 * - 权威结构定义在 `@fastlda/contracts`（zod）；本模块只做"打开文件时的结构与跨字段一致性"，
 *   并对**未知字段原样保留**（05 §5.1 第 3 条：深拷贝原对象 + 定点修改，不重建对象）。
 */

import { asFiniteNumber, asVec3, isRecord, type PlainRecord } from '../util/guards'
import {
  COMPONENT_TYPES,
  CURRENT_SCHEMA_MAJOR,
  CURRENT_SCHEMA_VERSION,
  DESIGN_SCHEMA_ID,
  KNOWN_LENGTH_UNITS,
  ROTATING_TYPES,
  type FastLDADocument
} from './types'

export type IssueSeverity = 'error' | 'warning'

export interface DocumentIssue {
  /** 稳定错误码（界面对码分支，不对文案分支） */
  code: string
  severity: IssueSeverity
  /** 定位路径，例如 `components.rot_ABC.parentId` */
  path: string
  message: string
  /** 若该问题同时对应一条 CHK 规则，在这里给出 ruleId 便于报告合并 */
  ruleId?: string
}

export interface DocumentValidationResult {
  ok: boolean
  issues: DocumentIssue[]
}

export interface DocumentValidateOptions {
  /** 允许的结构版本（默认只接受当前主版本的 `schemaVersion <= CURRENT`） */
  maxSchemaVersion?: number
  /** 最大部件数（防御性上限，防"打开即卡死"） */
  maxComponents?: number
}

const DEFAULT_MAX_COMPONENTS = 5000

/** 主入口：只读校验，不修改入参（DT1）。 */
export function validateDesignDocument(
  input: unknown,
  options: DocumentValidateOptions = {}
): DocumentValidationResult {
  const issues: DocumentIssue[] = []
  const maxSchemaVersion = options.maxSchemaVersion ?? CURRENT_SCHEMA_VERSION
  const maxComponents = options.maxComponents ?? DEFAULT_MAX_COMPONENTS

  const push = (
    code: string,
    severity: IssueSeverity,
    path: string,
    message: string,
    ruleId?: string
  ): void => {
    issues.push(ruleId ? { code, severity, path, message, ruleId } : { code, severity, path, message })
  }

  if (!isRecord(input)) {
    push('E_SCHEMA_ROOT', 'error', '', '设计文档根节点必须是 JSON 对象')
    return { ok: false, issues }
  }

  // ── 版本字段（双重字段：schema 管不兼容大版本，schemaVersion 管兼容小版本）──
  const schema = input['schema']
  if (typeof schema !== 'string' || !schema.startsWith('fastlda.design/')) {
    push('E_SCHEMA_ID', 'error', 'schema', `缺少或不认识 schema 字段（期望 ${DESIGN_SCHEMA_ID}）`)
  } else if (schema !== DESIGN_SCHEMA_ID) {
    const major = Number(schema.slice('fastlda.design/v'.length))
    if (Number.isFinite(major) && major > CURRENT_SCHEMA_MAJOR) {
      push(
        'E_SCHEMA_TOO_NEW',
        'error',
        'schema',
        `文件版本 ${schema} 高于本程序支持的 v${CURRENT_SCHEMA_MAJOR}，请升级应用后打开（拒绝写入，避免降级丢数据）`,
        'CHK-VER-03'
      )
    } else {
      push('E_SCHEMA_MAJOR', 'error', 'schema', `不认识的 schema 家族：${schema}`)
    }
  }

  const schemaVersion = asFiniteNumber(input['schemaVersion'])
  if (schemaVersion === undefined || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    push('E_SCHEMA_VERSION', 'error', 'schemaVersion', 'schemaVersion 必须是 ≥1 的整数')
  } else if (schemaVersion > maxSchemaVersion) {
    push(
      'E_SCHEMA_TOO_NEW',
      'error',
      'schemaVersion',
      `schemaVersion ${schemaVersion} 高于本程序支持的 ${maxSchemaVersion}：以只读方式打开`,
      'CHK-VER-03'
    )
  }

  // ── 身份与版本号 ──
  if (typeof input['documentId'] !== 'string' || (input['documentId'] as string).length === 0) {
    push('E_SCHEMA_DOCUMENT_ID', 'error', 'documentId', 'documentId 必须是非空字符串（崩溃恢复目录以它为键）')
  }
  const revision = asFiniteNumber(input['revision'])
  if (revision === undefined || !Number.isInteger(revision) || revision < 0) {
    push('E_SCHEMA_REVISION', 'error', 'revision', 'revision 必须是 ≥0 的整数（每条已提交事务 +1）')
  }

  // ── 单位与轴系（CHK-UNIT-00；05 §5.6.1）──
  const units = input['units']
  if (!isRecord(units)) {
    push('E_SCHEMA_UNITS', 'error', 'units', '缺少 units 声明（内部长度固定 mm、角度固定 deg）', 'CHK-UNIT-00')
  } else {
    const length = units['length']
    if (typeof length !== 'string' || !(KNOWN_LENGTH_UNITS as readonly string[]).includes(length)) {
      push(
        'E_SCHEMA_UNITS',
        'error',
        'units.length',
        `units.length 不认识：${String(length)}（允许 ${KNOWN_LENGTH_UNITS.join(' / ')}）`,
        'CHK-UNIT-00'
      )
    } else if (length !== 'mm') {
      // 首版内部单位固定 mm（01 D2）：不是 mm 说明文件来自别的工具或被手改
      push(
        'E_SCHEMA_UNITS',
        'error',
        'units.length',
        `内部单位必须是 mm，当前为 ${length}：请在导入时按换算系数校准，而不是直接改文档`,
        'CHK-UNIT-00'
      )
    }
    if (units['angle'] !== 'deg') {
      push('E_SCHEMA_UNITS', 'error', 'units.angle', `units.angle 必须是 deg，当前为 ${String(units['angle'])}`, 'CHK-UNIT-00')
    }
  }

  const axes = input['axes']
  if (!isRecord(axes)) {
    push('W_SCHEMA_AXES', 'warning', 'axes', '缺少 axes 声明（期望 +X 前 / +Y 右 / +Z 上 / Rz*Ry*Rx）')
  } else {
    const expected: Record<string, string> = {
      forward: '+X',
      right: '+Y',
      up: '+Z',
      eulerOrder: 'Rz*Ry*Rx'
    };
    for (const [key, want] of Object.entries(expected)) {
      if (axes[key] !== want) {
        push(
          'W_SCHEMA_AXES',
          'warning',
          `axes.${key}`,
          `轴系声明与契约不一致：${key}=${String(axes[key])}，期望 ${want}（几何结果可能被错误解释）`
        )
      }
    }
  }

  // ── meta ──
  const meta = input['meta']
  if (!isRecord(meta)) {
    push('E_SCHEMA_META', 'error', 'meta', '缺少 meta')
  } else {
    if (typeof meta['name'] !== 'string') push('E_SCHEMA_META', 'error', 'meta.name', 'meta.name 必须是字符串')
    if (asFiniteNumber(meta['createdAtMs']) === undefined) {
      push('E_SCHEMA_META', 'error', 'meta.createdAtMs', 'meta.createdAtMs 必须是 epoch 毫秒整数')
    }
  }

  // ── 资产表 ──
  const assets = new Map<string, PlainRecord>()
  if (!isRecord(input['assets'])) {
    push('E_SCHEMA_ASSETS', 'error', 'assets', '缺少 assets 表（即使为空也必须是对象）')
  } else {
    for (const [key, value] of Object.entries(input['assets'])) {
      if (!isRecord(value)) {
        push('E_SCHEMA_ASSET', 'error', `assets.${key}`, '资产必须是对象')
        continue
      }
      const id = value['id']
      if (typeof id !== 'string' || id !== key) {
        push('E_SCHEMA_ASSET', 'error', `assets.${key}.id`, `资产 id 必须与键一致（键=${key}，id=${String(id)}）`)
      }
      assets.set(key, value)
    }
  }

  // ── 部件表 ──
  const components = new Map<string, PlainRecord>()
  if (!isRecord(input['components'])) {
    push('E_SCHEMA_COMPONENTS', 'error', 'components', '缺少 components 表（扁平 id-keyed 对象）')
  } else {
    const entries = Object.entries(input['components'])
    if (entries.length > maxComponents) {
      push(
        'E_SCHEMA_TOO_MANY_COMPONENTS',
        'error',
        'components',
        `部件数 ${entries.length} 超过上限 ${maxComponents}`
      )
    }
    for (const [key, value] of entries) {
      if (!isRecord(value)) {
        push('E_SCHEMA_COMPONENT', 'error', `components.${key}`, '部件必须是对象')
        continue
      }
      const id = value['id']
      if (typeof id !== 'string' || id !== key) {
        push(
          'E_SCHEMA_COMPONENT',
          'error',
          `components.${key}.id`,
          `部件 id 必须与键一致（键=${key}，id=${String(id)}）`
        )
      }
      const type = value['type']
      if (typeof type !== 'string' || !(COMPONENT_TYPES as readonly string[]).includes(type)) {
        push(
          'W_SCHEMA_COMPONENT_TYPE',
          'warning',
          `components.${key}.type`,
          `未知部件类型：${String(type)}（权威判定在 @fastlda/contracts，这里只提示）`
        )
      }
      if (typeof value['name'] !== 'string') {
        push('W_SCHEMA_COMPONENT_NAME', 'warning', `components.${key}.name`, '缺少 name（界面会显示编号）')
      }
      const frame = value['frame']
      if (!isRecord(frame)) {
        push('E_SCHEMA_FRAME', 'error', `components.${key}.frame`, '缺少 frame（位置唯一真相）')
      } else {
        if (!asVec3(frame['position'])) {
          push('E_SCHEMA_FRAME', 'error', `components.${key}.frame.position`, 'position 必须是有限数三元组')
        }
        if (!asVec3(frame['rotationDeg'])) {
          push('E_SCHEMA_FRAME', 'error', `components.${key}.frame.rotationDeg`, 'rotationDeg 必须是有限数三元组')
        }
        const scale = frame['scale']
        if (scale !== undefined) {
          const vec = asVec3(scale)
          if (!vec) {
            push('E_SCHEMA_FRAME', 'error', `components.${key}.frame.scale`, 'scale 必须是有限数三元组')
          } else if (Math.abs(vec[0] - vec[1]) > 1e-9 || Math.abs(vec[1] - vec[2]) > 1e-9) {
            push(
              'E_SCHEMA_FRAME_SCALE',
              'error',
              `components.${key}.frame.scale`,
              'scale 只允许等比（不变量 I15）：非等比缩放会破坏锚点与转轴关系'
            )
          } else {
            // I16：等比缩放**只**用于"无参数化模型的导入资产"。参数化部件（有 geometry.templateId）
            // 的尺寸必须走 params——否则会出现两套尺寸真相：几何侧按 params 精确重建，
            // 而本领域的包围盒/锚点校验按 frame 变换（按 02 §5.7① **有意忽略 scale**），
            // 结果就是锚点"跑到包围盒外"这类看似数据错、实则口径错的假警告。
            const geometry = value['geometry']
            const isParametric = isRecord(geometry) && typeof geometry['templateId'] === 'string'
            if (isParametric) {
              push(
                'W_SCHEMA_FRAME_SCALE',
                'warning',
                `components.${key}.frame.scale`,
                '参数化部件不应使用 frame.scale（不变量 I16）：尺寸请走 params，缩放只用于无参数化模型的导入资产。' +
                  '（若在界面提交参数时已提示过同码警告，本条针对的是**文档级**情形：手改文件 / 导入 / AI 命令等绕过提交预检的路径）'
              )
            }
          }
        }
      }
      if (!isRecord(value['params'])) {
        push('E_SCHEMA_PARAMS', 'error', `components.${key}.params`, '缺少 params 对象')
      }
      const assetId = value['assetId']
      if (typeof assetId === 'string' && !assets.has(assetId)) {
        push(
          'E_SCHEMA_ASSET_MISSING',
          'error',
          `components.${key}.assetId`,
          `引用了不存在的资产 ${assetId}`,
          'CHK-VER-02'
        )
      }
      components.set(key, value)
    }
  }

  // ── 父子关系：存在性 + 无环 + 祖先可达（CHK-MNT-01）──
  if (components.size > 0) {
    const parentOf = new Map<string, string | null>()
    for (const [id, component] of components) {
      const parentId = component['parentId']
      if (parentId === null || parentId === undefined) {
        parentOf.set(id, null)
        continue
      }
      if (typeof parentId !== 'string') {
        push('E_SCHEMA_PARENT', 'error', `components.${id}.parentId`, 'parentId 必须是字符串或 null', 'CHK-MNT-01')
        parentOf.set(id, null)
        continue
      }
      if (parentId === id) {
        push('E_SCHEMA_PARENT', 'error', `components.${id}.parentId`, '部件不能以自己为父级（自环）', 'CHK-MNT-01')
        parentOf.set(id, null)
        continue
      }
      if (!components.has(parentId)) {
        push(
          'E_SCHEMA_PARENT',
          'error',
          `components.${id}.parentId`,
          `父级 ${parentId} 不存在（安装关系断链）`,
          'CHK-MNT-01'
        )
        parentOf.set(id, null)
        continue
      }
      parentOf.set(id, parentId)
    }

    for (const id of components.keys()) {
      const seen = new Set<string>([id])
      let cursor = parentOf.get(id) ?? null
      while (cursor) {
        if (seen.has(cursor)) {
          push(
            'E_SCHEMA_PARENT_CYCLE',
            'error',
            `components.${id}.parentId`,
            `父级链存在环（${[...seen].join(' → ')} → ${cursor}）`,
            'CHK-MNT-01'
          )
          break
        }
        seen.add(cursor)
        cursor = parentOf.get(cursor) ?? null
      }
    }

    // 安装意图 anchored 但没有父级 = 声明了装配却无处可装
    for (const [id, component] of components) {
      const mount = component['mount']
      if (!isRecord(mount)) continue
      if (mount['mode'] === 'anchored' && parentOf.get(id) === null) {
        push(
          'E_SCHEMA_MOUNT_PARENT',
          'error',
          `components.${id}.mount`,
          'mount.mode=anchored 但没有父级：无法建立安装关系',
          'CHK-MNT-01'
        )
      }
    }
  }

  // ── rootOrder ──
  if (!Array.isArray(input['rootOrder'])) {
    push('W_SCHEMA_ROOT_ORDER', 'warning', 'rootOrder', '缺少 rootOrder（顶层部件顺序）')
  } else {
    const seen = new Set<string>()
    for (const [index, item] of input['rootOrder'].entries()) {
      if (typeof item !== 'string') {
        push('E_SCHEMA_ROOT_ORDER', 'error', `rootOrder.${index}`, 'rootOrder 只能包含部件编号')
        continue
      }
      if (seen.has(item)) {
        push('E_SCHEMA_ROOT_ORDER', 'error', `rootOrder.${index}`, `rootOrder 重复引用 ${item}`)
      }
      seen.add(item)
      if (!components.has(item)) {
        push('E_SCHEMA_ROOT_ORDER', 'error', `rootOrder.${index}`, `rootOrder 引用了不存在的部件 ${item}`)
      }
    }
  }

  // ── 链接与布局关系（引用完整性）──
  if (input['links'] !== undefined && !isRecord(input['links'])) {
    push('E_SCHEMA_LINKS', 'error', 'links', 'links 必须是对象表')
  } else if (isRecord(input['links'])) {
    for (const [id, value] of Object.entries(input['links'])) {
      if (!isRecord(value)) {
        push('E_SCHEMA_LINK', 'error', `links.${id}`, '链接必须是对象')
        continue
      }
      const to = value['to']
      if (!isRecord(to) || typeof to['componentId'] !== 'string') {
        push('E_SCHEMA_LINK', 'error', `links.${id}.to`, '链接目标必须是 {componentId, param}')
      } else if (!components.has(to['componentId'] as string)) {
        push('E_SCHEMA_LINK', 'error', `links.${id}.to.componentId`, `链接目标部件不存在：${String(to['componentId'])}`)
      }
      const from = value['from']
      if (isRecord(from) && from['scope'] === 'component' && typeof from['componentId'] === 'string') {
        if (!components.has(from['componentId'] as string)) {
          push(
            'E_SCHEMA_LINK',
            'error',
            `links.${id}.from.componentId`,
            `链接源部件不存在：${String(from['componentId'])}`
          )
        }
      }
    }
  }

  if (input['relations'] !== undefined && !isRecord(input['relations'])) {
    push('E_SCHEMA_RELATIONS', 'error', 'relations', 'relations 必须是对象表')
  } else if (isRecord(input['relations'])) {
    for (const [id, value] of Object.entries(input['relations'])) {
      if (!isRecord(value)) {
        push('E_SCHEMA_RELATION', 'error', `relations.${id}`, '布局关系必须是对象')
        continue
      }
      const members = value['memberIds']
      if (!Array.isArray(members)) {
        push('E_SCHEMA_RELATION', 'error', `relations.${id}.memberIds`, 'memberIds 必须是数组')
        continue
      }
      for (const [index, member] of members.entries()) {
        if (typeof member !== 'string' || !components.has(member)) {
          push(
            'E_SCHEMA_RELATION',
            'error',
            `relations.${id}.memberIds.${index}`,
            `布局关系引用了不存在的部件：${String(member)}`
          )
        }
      }
    }
  }

  // ── 翼型引用（与 3D 资产分开的表）──
  const airfoils = isRecord(input['airfoils']) ? input['airfoils'] : {}
  for (const [id, component] of components) {
    const params = component['params']
    if (!isRecord(params)) continue
    const airfoilId = params['airfoilId']
    if (typeof airfoilId === 'string' && airfoilId.length > 0 && !(airfoilId in airfoils)) {
      push(
        'E_SCHEMA_AIRFOIL_MISSING',
        'error',
        `components.${id}.params.airfoilId`,
        `引用了不存在的翼型 ${airfoilId}`
      )
    }
    const sections = params['sections']
    // stationSpan 是翼面截面字段；机身的 sections 使用 station + customLoop，不能混用结构规则。
    if (component['type'] === 'wing' && Array.isArray(sections)) {
      let lastStation = -Infinity
      for (const [index, section] of sections.entries()) {
        if (!isRecord(section)) {
          push('E_SCHEMA_WING_SECTION', 'error', `components.${id}.params.sections.${index}`, '截面必须是对象')
          continue
        }
        const station = asFiniteNumber(section['stationSpan'])
        if (station === undefined) {
          push(
            'E_SCHEMA_WING_SECTION',
            'error',
            `components.${id}.params.sections.${index}.stationSpan`,
            'stationSpan 必须是有限数'
          )
          continue
        }
        if (station <= lastStation) {
          push(
            'E_SCHEMA_WING_SECTION',
            'error',
            `components.${id}.params.sections.${index}.stationSpan`,
            `展向站位必须严格递增（不变量 I10）：${station} 不大于前一个 ${lastStation}`
          )
        }
        lastStation = station
      }
    }
  }

  // ── 旋转类部件缺转轴声明（CHK-AXIS-03 的结构部分；几何部分在校验器里）──
  for (const [id, component] of components) {
    const type = component['type']
    if (typeof type !== 'string' || !(ROTATING_TYPES as readonly string[]).includes(type)) continue
    const assetId = component['assetId']
    const asset = typeof assetId === 'string' ? assets.get(assetId) : undefined;
    const hasAssetAxis = isRecord(asset) && asVec3(asset['spinAxis']) !== undefined
    const params = isRecord(component['params']) ? component['params'] : {}
    const hasParamAxis = asVec3(params['spinAxis']) !== undefined
    const mount = isRecord(component['mount']) ? component['mount'] : {}
    const bound = mount['unbound'] !== true
    if (!hasAssetAxis && !hasParamAxis) {
      push(
        bound ? 'E_SCHEMA_SPIN_AXIS' : 'W_SCHEMA_SPIN_AXIS',
        bound ? 'error' : 'warning',
        `components.${id}`,
        bound
          ? '旋转类部件已绑定但没有声明转轴（spinAxis）：禁止由网格法向推断，请先校准'
          : '旋转类部件未绑定且没有声明转轴：允许保存，导出清单会标注“转轴未校准”',
        'CHK-AXIS-03'
      )
    }
  }

  const hasError = issues.some((issue) => issue.severity === 'error')
  return { ok: !hasError, issues }
}

/** 窄化：结构校验通过后按 `FastLDADocument` 使用（不复制、不重建，保留未知字段）。 */
export function asDesignDocument(input: unknown): FastLDADocument {
  return input as FastLDADocument
}
