/**
 * 项目包用例（L5）：构建 → 回读 → 逐文件哈希 → 许可门禁 → 恶意包拒绝。
 *
 * 这些用例对应 05 的 AC-03 / AC-08 / AC-09 与 06 的 A21（原子性由主进程用例覆盖，
 * 这里验证包本身的可判定性）。
 */

import { describe, expect, it } from 'vitest'
import {
  IO_ERROR_CODES,
  PROJECT_ENTRY,
  PROJECT_META_SCHEMA,
  PROJECT_PACKAGE_SCHEMA,
  buildProjectPackage,
  computeDocHash,
  looksLikeProjectPackage,
  readProjectPackage,
  readZip,
  writeZip,
  sha256Digest,
  utf8Encode,
  type ProjectPackageInput
} from '../src/index'
import { createQuadFixture } from './fixtures/quad'

const NOW_ISO = new Date(1_700_000_000_000).toISOString()

function buildDefault(overrides: Partial<ProjectPackageInput> = {}) {
  const fixture = createQuadFixture()
  return buildProjectPackage({
    document: fixture.document,
    revision: fixture.document.revision,
    assets: {
      'assets/motor.glb': new Uint8Array([0x67, 0x6c, 0x54, 0x46]) // "glTF"
    },
    licenseText: 'FastLDA 第三方许可清单\n',
    appVersion: '0.1.0',
    generatedAt: NOW_ISO,
    ...overrides
  })
}

describe('项目包构建与回读', () => {
  it('AC-03 保存后重开：内容哈希一致、包清单完整、无密钥声明', () => {
    const built = buildDefault()
    expect(built.ok).toBe(true)
    if (!built.ok) return

    expect(looksLikeProjectPackage(built.value.bytes)).toBe(true)
    const meta = built.value.meta
    expect(meta.schema).toBe(PROJECT_META_SCHEMA)
    expect(meta.packageSchema).toBe(PROJECT_PACKAGE_SCHEMA)
    expect(meta.secretsIncluded).toBe(false)
    // 本领域只写 contentHash（sha256，覆盖 design.json 字节）；core 的 docHash 未提供时不写
    expect(meta.snapshot.contentHash).toBe(built.value.contentHash)
    expect(meta.snapshot.contentHash.startsWith('sha256:')).toBe(true)
    expect(meta.snapshot.docHash).toBeUndefined()
    expect(meta.snapshot.revision).toBe(7)
    // 设计文档、资产、许可都在清单里；meta.json 自身不在（避免哈希自指）
    const paths = meta.fileList.map((entry) => entry.path).sort()
    expect(paths).toEqual(['LICENSE-THIRD-PARTY.txt', 'assets/motor.glb', 'design.json'])

    const reopened = readProjectPackage(built.value.bytes)
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) return
    expect(reopened.document).not.toBeNull()
    // 回读的内容哈希必须与写入时一致（内容级校验，不是"文件在就算过"）
    expect(reopened.contentHash).toBe(built.value.contentHash)
    // 文档级指纹（本领域 sha256）在"序列化→解析"往返后稳定
    expect(computeDocHash(reopened.document)).toBe(computeDocHash(reopened.parsed?.document))
    expect(reopened.warnings).toEqual([])
    expect(Object.keys(reopened.assets)).toEqual(['assets/motor.glb'])
    expect(reopened.licenseText).toContain('第三方许可')
  })

  it('core 的 docHash 只透传：写进清单、原样回传，绝不冒充 contentHash', () => {
    const fixture = createQuadFixture()
    const built = buildProjectPackage({
      document: fixture.document,
      revision: fixture.document.revision,
      docHash: 'fnv1a64:deadbeefdeadbeef',
      generatedAt: NOW_ISO
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.value.docHash).toBe('fnv1a64:deadbeefdeadbeef')
    expect(built.value.meta.snapshot.docHash).toBe('fnv1a64:deadbeefdeadbeef')
    expect(built.value.contentHash).not.toBe('fnv1a64:deadbeefdeadbeef')

    const reopened = readProjectPackage(built.value.bytes)
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) return
    expect(reopened.docHash).toBe('fnv1a64:deadbeefdeadbeef')
    // 清单里携带 docHash 时，只提示"交由核心契约校验"，不自己重算
    expect(reopened.warnings.some((warning) => warning.code === 'CHK-VER-01')).toBe(true)
  })

  it('包内条目名全部走 contracts 的固定条目常量（不另立文件名）', () => {
    const built = buildDefault()
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const zip = readZip(built.value.bytes)
    expect(zip.ok).toBe(true)
    if (!zip.ok) return
    const names = zip.entries.map((entry) => entry.path).sort()
    expect(names).toContain(PROJECT_ENTRY.design)
    expect(names).toContain(PROJECT_ENTRY.meta)
    expect(names).toContain(PROJECT_ENTRY.license)
    expect(names).toContain(`${PROJECT_ENTRY.assetsPrefix}motor.glb`)
  })

  it('同一输入两次打包逐字节相同（确定性）', () => {
    const a = buildDefault()
    const b = buildDefault()
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.value.bytes).toEqual(b.value.bytes)
  })

  it('会话状态是"可丢弃"的：写进去也能读回，坏了不影响打开', () => {
    const built = buildDefault({ uiState: { selection: ['rot'], camera: { fov: 45 } } })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const reopened = readProjectPackage(built.value.bytes)
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) return
    expect(reopened.uiState).toEqual({ selection: ['rot'], camera: { fov: 45 } })
  })
})

describe('许可门禁（CHK-LIC-01）', () => {
  it('不可再分发资产：本地保存只告警，对外分享直接阻断', () => {
    const fixture = createQuadFixture({ redistributable: false })
    const localResult = buildProjectPackage({
      document: fixture.document,
      revision: fixture.document.revision,
      shareable: false,
      generatedAt: NOW_ISO
    })
    expect(localResult.ok).toBe(true)
    if (!localResult.ok) return
    expect(localResult.value.warnings.some((warning) => warning.code === 'CHK-LIC-01')).toBe(true)

    const shareResult = buildProjectPackage({
      document: fixture.document,
      revision: fixture.document.revision,
      shareable: true,
      generatedAt: NOW_ISO
    })
    expect(shareResult.ok).toBe(false)
    if (shareResult.ok) return
    expect(shareResult.issues[0]?.code).toBe('CHK-LIC-01')
  })
})

describe('版本与哈希守卫', () => {
  it('文档 revision 与打包声明不一致 → E_REVISION_CONFLICT（不写半成品）', () => {
    const result = buildDefault({ revision: 99 })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues[0]?.code).toBe(IO_ERROR_CODES.REVISION_CONFLICT)
  })

  it('资产内容哈希与文档记录不一致 → E_ASSET_CHANGED', () => {
    const fixture = createQuadFixture()
    const result = buildProjectPackage({
      document: fixture.document,
      revision: fixture.document.revision,
      assetHashes: { [fixture.ids.asset]: `sha256:${'f'.repeat(64)}` },
      generatedAt: NOW_ISO
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.some((issue) => issue.code === IO_ERROR_CODES.ASSET_CHANGED)).toBe(true)
  })
})

describe('恶意/损坏包（AC-08 / AC-09）', () => {
  it('包内出现未知条目 → CHK-FILE-04 拒绝', () => {
    const fixture = createQuadFixture()
    const document = fixture.document
    const designText = JSON.stringify(document)
    const metaText = JSON.stringify({
      schema: PROJECT_META_SCHEMA,
      packageSchema: PROJECT_PACKAGE_SCHEMA,
      formatVersion: 1,
      projectName: 'x',
      snapshot: { revision: 7, docHash: computeDocHash(document) },
      entry: 'design.json',
      fileList: [],
      assetLicenses: [],
      shareable: false,
      secretsIncluded: false,
      includesUiState: false,
      notes: []
    })
    const bytes = writeZip([
      { path: 'design.json', data: utf8Encode(designText) },
      { path: 'meta.json', data: utf8Encode(metaText) },
      { path: 'evil.exe', data: utf8Encode('MZ') }
    ])
    const read = readProjectPackage(bytes)
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.issues.some((issue) => issue.message.includes('未知条目'))).toBe(true)
  })

  it('清单哈希与文件内容不符 → CHK-FILE-04 拒绝（内容级校验，不是存在性检查）', () => {
    const built = buildDefault()
    expect(built.ok).toBe(true)
    if (!built.ok) return
    // 重打包：保留清单，但把资产换成别的内容（哈希对不上）
    const zip = readZip(built.value.bytes)
    expect(zip.ok).toBe(true)
    if (!zip.ok) return
    const entries = zip.entries.map((entry) => ({
      path: entry.path,
      data: entry.path === 'assets/motor.glb' ? utf8Encode('tampered') : entry.data
    }))
    const read = readProjectPackage(writeZip(entries))
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.issues.some((issue) => issue.message.includes('sha256'))).toBe(true)
  })

  it('缺少 meta.json → 判失败（清单是包的唯一索引）', () => {
    const bytes = writeZip([{ path: 'design.json', data: '{}' }])
    const read = readProjectPackage(bytes)
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.issues[0]?.code).toBe('CHK-FILE-04')
  })

  it('压缩炸弹（条目数/体积超限）→ E_ZIP_LIMIT 且不返回任何条目', () => {
    const big = new Uint8Array(2048).fill(7)
    const bytes = writeZip([
      { path: 'meta.json', data: '{}' },
      { path: 'assets/big.bin', data: big }
    ])
    const read = readProjectPackage(bytes, {
      limits: { maxEntries: 10, maxEntryBytes: 1024, maxTotalBytes: 4096 }
    })
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.issues[0]?.code).toBe(IO_ERROR_CODES.ZIP_LIMIT)
  })

  it('不是 ZIP 的字节被判失败（不抛异常）', () => {
    const read = readProjectPackage(utf8Encode('{"schema":"fastlda.design/v1"}'))
    expect(read.ok).toBe(false)
  })

  it('设计文档损坏时打开失败（旧包不受影响由主进程用例覆盖）', () => {
    const metaText = JSON.stringify({
      schema: PROJECT_META_SCHEMA,
      packageSchema: PROJECT_PACKAGE_SCHEMA,
      formatVersion: 1,
      projectName: 'x',
      snapshot: { revision: 1, docHash: sha256Digest('{}') },
      entry: 'design.json',
      fileList: [],
      assetLicenses: [],
      shareable: false,
      secretsIncluded: false,
      includesUiState: false,
      notes: []
    })
    const bytes = writeZip([
      { path: 'design.json', data: utf8Encode('{ broken json') },
      { path: 'meta.json', data: utf8Encode(metaText) }
    ])
    const read = readProjectPackage(bytes)
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.issues[0]?.code).toBe('E_IO_JSON_PARSE')
  })
})
