#!/usr/bin/env node
/**
 * 资产清单门禁（06 §5.3 / 02 §2.6c，A27 / A28 / R31 / R32）。
 *
 * 这条脚本是"避免使用来源不明的资产"唯一可自动化的防线，因此规则写得**死板**：
 * 缺字段、许可档位错、sha256 对不上、单位不是 mm/m、GLB 没声明 upAxis、
 * origin 是 assembly —— 一律构建失败，不是警告。
 *
 * 用法：
 *   node scripts/check-manifest.mjs                    # 校验 assets/manifest.json（sha256 重算）
 *   node scripts/check-manifest.mjs --product dist/win-unpacked/resources/assets
 *                                                      # 构建后：对**产物内**资产做内容级解析
 *
 * 为什么必须有第二种用法：electron-builder 的默认排除规则会静默吃掉 `.obj` 一类扩展名。
 * 开发目录里"文件在"，产物里"文件没了"，只查存在性永远发现不了——只有对产物逐个解析才行
 * （GLB 魔数 / STL 面片与包围盒 / OBJ 顶点与面行数）。
 */

import { readFileSync } from 'node:fs'
import { basename, join, resolve as resolvePath } from 'node:path'
import { C, createReport, exists, readJsonIfExists, rel, repoRoot, sha256File, walkFiles } from './lib/util.mjs'

const report = createReport('资产清单（manifest + 许可四档 + 元数据三要求）')

/** 02 §2.6c 四档判定 */
export const LICENSE_TIERS = {
  allow: ['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0'],
  /** 允许但附条件：必须在 ATTRIBUTION.md 里逐条署名（R31 一票否决） */
  conditional: ['CC-BY-4.0'],
  /** 需人工审批，**默认拒绝** */
  needsApproval: ['NASA-1.3', 'GPL-2.0-or-later', 'GPL-3.0-or-later', 'CC-BY-SA-4.0'],
  /** 项目自有：内部构建可通过，对外 release 必须有书面条款 */
  projectOwned: ['LicenseRef-FastLDA-Asset-Terms', 'LicenseRef-FastLDA-Doc-Terms'],
  /** 禁止：无例外 */
  forbidden: ['NOASSERTION', 'NONE', 'LicenseRef-Proprietary-NoRedistribution', 'LicenseRef-Unverified']
}

const ALLOWED_UNITS = ['mm', 'm']
const REQUIRED_FIELDS = ['assetId', 'file', 'license', 'sourceUrl', 'author', 'sha256', 'units']

function tierOf(license) {
  if (!license || typeof license !== 'string') return 'missing'
  if (LICENSE_TIERS.allow.includes(license)) return 'allow'
  if (LICENSE_TIERS.conditional.includes(license)) return 'conditional'
  if (LICENSE_TIERS.needsApproval.includes(license)) return 'needsApproval'
  if (LICENSE_TIERS.projectOwned.includes(license)) return 'projectOwned'
  if (LICENSE_TIERS.forbidden.includes(license)) return 'forbidden'
  if (/^CC-BY-NC-|^CC-BY-ND-/.test(license)) return 'forbidden'
  return 'unknown'
}

const productArgIndex = process.argv.indexOf('--product')
const productDir = productArgIndex >= 0 ? resolvePath(process.argv[productArgIndex + 1] ?? '') : null

const manifestPath = join(repoRoot, 'assets', 'manifest.json')
const manifest = readJsonIfExists(manifestPath)

if (!manifest) {
  report.fail('缺少 assets/manifest.json', rel(manifestPath))
  process.exitCode = report.summarize() ? 0 : 1
} else {
  const assets = Array.isArray(manifest.assets) ? manifest.assets : []
  report.note(`清单条目：${assets.length}`)

  // schema 自检：字段名写错会导致"校验通过但没人用"
  if (manifest.schema !== 'fastlda.asset-manifest/v1') {
    report.fail('manifest.schema 不是 fastlda.asset-manifest/v1', String(manifest.schema))
  }

  const seen = new Set()
  let ccByCount = 0

  for (const [index, asset] of assets.entries()) {
    const label = asset?.assetId ?? `#${index}`
    for (const field of REQUIRED_FIELDS) {
      const value = asset?.[field]
      if (value === undefined || value === null || String(value).trim() === '') {
        report.fail(`资产 ${label} 缺少字段 ${field}`)
      }
    }

    if (asset?.assetId) {
      if (seen.has(asset.assetId)) report.fail(`assetId 重复：${asset.assetId}`)
      seen.add(asset.assetId)
    }

    // ── 许可四档 ──
    const tier = tierOf(asset?.license)
    switch (tier) {
      case 'allow':
        break
      case 'conditional':
        ccByCount += 1
        break
      case 'projectOwned':
        report.warn(`资产 ${label} 使用项目自有条款（${asset.license}），对外 release 前需项目方书面条款`)
        break
      case 'needsApproval':
        report.fail(
          `资产 ${label} 的许可 ${asset.license} 需人工审批（默认拒绝）`,
          '批准记录必须写进资产台账，不接受口头放行'
        )
        break
      case 'forbidden':
        report.fail(`资产 ${label} 的许可 ${asset.license} 属禁止档`, '无例外')
        break
      case 'missing':
        report.fail(`资产 ${label} 缺少 license`)
        break
      default:
        report.fail(`资产 ${label} 的许可 ${asset.license} 未在四档表内`, '未核实的许可一律按禁止处理')
    }

    // ── 元数据三要求 ──
    if (asset?.units && !ALLOWED_UNITS.includes(asset.units)) {
      report.fail(`资产 ${label} 的 units=${asset.units} 不在允许集合 {mm,m} 内`)
    }
    const file = typeof asset?.file === 'string' ? asset.file : null
    const isGlb = file ? /\.glb$/i.test(file) : false
    if (isGlb && !asset.upAxis) {
      report.fail(`资产 ${label} 是 GLB 但未声明 upAxis`, '装配前必须完成 +Y→Z-up 显式转换')
    }
    if (asset?.origin === 'assembly') {
      report.fail(
        `资产 ${label} 的 origin=assembly，不得直接作为标准部件入库`,
        '必须先重定位到部件原点并补锚点（K22）'
      )
    }

    // ── sha256：以**构建重算值**为准，提交进仓库的只是基线 ──
    if (file) {
      const assetPath = join(repoRoot, 'assets', file)
      if (!exists(assetPath)) {
        report.warn(`资产 ${label} 的文件尚未入库：assets/${file}`)
      } else if (asset.sha256 && /^[a-f0-9]{64}$/i.test(asset.sha256)) {
        const actual = sha256File(assetPath)
        if (actual !== asset.sha256.toLowerCase()) {
          report.fail(
            `资产 ${label} 的 sha256 与文件不一致`,
            `清单=${asset.sha256.slice(0, 12)}… 实测=${actual.slice(0, 12)}…（构建期必须以重算值为准）`
          )
        }
      } else {
        report.fail(`资产 ${label} 的 sha256 不是 64 位十六进制`)
      }
    }
  }

  // ── CC-BY-4.0 必须生成署名文件（R31） ──
  const attributionPath = join(repoRoot, 'assets', 'ATTRIBUTION.md')
  if (ccByCount > 0 && !exists(attributionPath)) {
    report.fail(`存在 ${ccByCount} 个 CC-BY-4.0 资产，但缺少 assets/ATTRIBUTION.md`, '许可字段写了 CC-BY 却没有署名文件视为未通过')
  }

  // ── 构建后：产物内资产做内容级解析 ──
  if (productDir) {
    if (!exists(productDir)) {
      report.fail('产物资产目录不存在', productDir)
    } else {
      const productFiles = walkFiles(productDir)
      report.note(`产物资产文件：${productFiles.length}（目录 ${basename(productDir)}）`)
      for (const asset of assets) {
        const file = typeof asset?.file === 'string' ? asset.file : null
        if (!file) continue
        const target = join(productDir, file)
        if (!exists(target)) {
          report.fail(`产物里缺少清单声明的资产：${file}`, 'electron-builder 的默认排除规则吃掉了它')
          continue
        }
        const problem = parseAssetContent(target)
        if (problem) report.fail(`产物资产解析失败：${file}`, problem)
      }
      const manifestInProduct = join(productDir, 'manifest.json')
      if (!exists(manifestInProduct)) report.fail('产物里缺少 assets/manifest.json')
      // 反向检查：产物里有、清单里没有的资产同样要报出来（防止"偷偷多一个"）
      for (const file of productFiles) {
        const name = basename(file)
        if (name === 'manifest.json' || name === 'ATTRIBUTION.md') continue
        const listed = assets.some((a) => typeof a?.file === 'string' && (a.file === name || a.file.endsWith(`/${name}`)))
        if (!listed) report.warn(`产物里有清单未登记的资产：${name}`)
      }
    }
  }
}

/**
 * 内容级解析（只做"能不能被格式本身接受"的判定，不做几何正确性判断——那归 L2/L5）。
 * @returns {string|null} 失败原因，通过返回 null
 */
function parseAssetContent(filePath) {
  let buf
  try {
    buf = readFileSync(filePath)
  } catch (err) {
    return `读取失败：${err.message}`
  }
  const ext = filePath.toLowerCase().split('.').pop() ?? ''

  if (ext === 'glb') {
    // 前 4 字节魔数必须是 glTF，接着是版本(2) 与总长度
    if (buf.length < 12) return 'GLB 文件过短（不足 12 字节头）'
    const magic = buf.subarray(0, 4).toString('ascii')
    if (magic !== 'glTF') return `GLB 魔数不是 glTF（实际 ${JSON.stringify(magic)}）`
    const version = buf.readUInt32LE(4)
    if (version !== 2) return `GLB 版本不是 2（实际 ${version}）`
    const total = buf.readUInt32LE(8)
    if (total > buf.length) return `GLB 头部声明长度 ${total} 大于实际 ${buf.length}`
    return null
  }

  if (ext === 'stl') {
    // 二进制 STL：84 字节头 + 50 字节/面片
    const isBinary = buf.length >= 84 && 84 + buf.readUInt32LE(80) * 50 === buf.length
    if (isBinary) {
      const facets = buf.readUInt32LE(80)
      if (facets === 0) return 'STL 面片数为 0'
      return null
    }
    const text = buf.subarray(0, Math.min(buf.length, 4096)).toString('utf8')
    if (!/^\s*solid\b/i.test(text)) return 'STL 既不是合法二进制（长度不符）也不像 ASCII（缺 solid 头）'
    if (!/facet\s+normal/i.test(buf.toString('utf8'))) return 'ASCII STL 没有 facet 记录'
    return null
  }

  if (ext === 'obj') {
    const text = buf.toString('utf8')
    const vertices = (text.match(/^v\s/gm) ?? []).length
    const faces = (text.match(/^f\s/gm) ?? []).length
    if (vertices === 0) return 'OBJ 没有顶点（v）行'
    if (faces === 0) return 'OBJ 没有面（f）行'
    return null
  }

  // 其它扩展名不做内容断言，但不静默通过——在报告里显式说明
  report.note(`资产 ${basename(filePath)} 属未定义内容校验的扩展名 .${ext}（仅校验存在性）`)
  return null
}

if (productDir) report.note('已按 --product 执行产物内资产的内容级解析')
console.log(C.dim('  · 四档判定依据：02 §2.6c；元数据三要求依据：02 §2.6c 几何侧（A27/A28）'))
process.exitCode = report.summarize() ? 0 : 1
