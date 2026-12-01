import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(import.meta.dirname, '../..')
const cli = resolve(root, 'scripts/fastlda-design.mjs')
const fixture = resolve(root, 'tests/fixtures/design-tree-gen/single-body.md')
const workspace = mkdtempSync(join(tmpdir(), 'fastlda-design-cli-'))
afterAll(() => rmSync(workspace, { recursive: true, force: true }))

interface RunResult { status: number | null; stdout: string; stderr: string; report: Record<string, unknown> }
function run(args: string[]): RunResult {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', timeout: 20_000, env: { ...process.env, NO_COLOR: '1' } })
  expect(result.error).toBeUndefined()
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, report: JSON.parse(result.stdout) as Record<string, unknown> }
}

describe('无窗口设计 CLI · AAA', () => {
  it('AAA: 同 seed 输出逐字节一致，几何与需求通过，完整设计可回读', () => {
    // Arrange
    const first = join(workspace, 'first-design.json')
    const second = join(workspace, 'second-design.json')
    const firstTree = join(workspace, 'first-tree.json')
    const secondTree = join(workspace, 'second-tree.json')
    const firstSchema = join(workspace, 'first-schema.json')
    const secondSchema = join(workspace, 'second-schema.json')
    // Act
    const compileFirst = run(['compile', '--input', fixture, '--seed', 'training-001', '--strict', '--document-out', first, '--tree-out', firstTree, '--schema-out', firstSchema, '--report-out', join(workspace, 'first-report.json')])
    const compileSecond = run(['compile', '--input', fixture, '--seed', 'training-001', '--strict', '--document-out', second, '--tree-out', secondTree, '--schema-out', secondSchema, '--report-out', join(workspace, 'second-report.json')])
    const validation = run(['validate', '--input', first, '--geometry', '--report-out', join(workspace, 'validation.json')])
    // Assert
    expect(compileFirst.stderr).toBe('')
    expect(compileFirst.status).toBe(0)
    expect(compileFirst.report).toMatchObject({ ok: true, componentCount: 1, sourceFormat: 'design-tree-gen', validation: { structureStatus: 'pass', geometryStatus: 'pass', requirementsStatus: 'pass' } })
    expect(compileSecond.status).toBe(0)
    expect(readFileSync(first, 'utf8')).toBe(readFileSync(second, 'utf8'))
    expect(readFileSync(firstTree, 'utf8')).toBe(readFileSync(secondTree, 'utf8'))
    expect(readFileSync(firstSchema, 'utf8')).toBe(readFileSync(secondSchema, 'utf8'))
    expect(JSON.parse(readFileSync(firstTree, 'utf8'))).toMatchObject({ schema: 'fastlda.design-tree/v1', roots: [{ id: expect.stringMatching(/^body_[0-9A-Z]{26}$/), type: 'body', children: [] }] })
    expect(validation.status).toBe(0)
    expect(validation.report).toMatchObject({ ok: true, structureStatus: 'pass', geometryStatus: 'pass', requirementsStatus: 'skipped', componentCount: 1 })
    expect(validation.report.measurements).toBeDefined()
  }, 60_000)

  it('AAA: 未知参数返回编译退出码和精确路径，不创建正式设计文件', () => {
    // Arrange
    const badInput = join(workspace, 'bad.json')
    const forbiddenOutput = join(workspace, 'must-not-exist.json')
    const reportPath = join(workspace, 'bad-report.json')
    writeFileSync(badInput, JSON.stringify({ schema: 'fastlda.design-tree-gen/v1', roots: [{ ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { unknownLength: 1 } }] }), 'utf8')
    // Act
    const result = run(['compile', '--input', badInput, '--strict', '--document-out', forbiddenOutput, '--report-out', reportPath])
    // Assert
    expect(result.status).toBe(4)
    expect(result.report.ok).toBe(false)
    expect(existsSync(forbiddenOutput)).toBe(false)
    expect(readFileSync(reportPath, 'utf8')).toContain('PARAM_UNKNOWN')
    expect(readFileSync(reportPath, 'utf8')).toContain('roots[0].params.unknownLength')
  }, 30_000)

  it('AAA: 非法 JSON 与缺失子命令有稳定退出码', () => {
    // Arrange
    const badInput = join(workspace, 'truncated.json')
    writeFileSync(badInput, '{"schema":"fastlda.design-tree-gen/v1","roots":[', 'utf8')
    // Act
    const invalid = run(['compile', '--input', badInput])
    const usage = run([])
    // Assert
    expect(invalid.status).toBe(3)
    expect(invalid.report.ok).toBe(false)
    expect(invalid.report.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: expect.stringMatching(/^E_JSON_/) })]))
    expect(usage.status).toBe(2)
    expect(usage.report.ok).toBe(false)
  }, 45_000)
})
