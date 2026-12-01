/** 无窗口 FastLDA 设计 CLI。业务实现全部来自公共 contracts/io/core/geometry。 */

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  canonicalJson,
  compileDesignTreeGen,
  createDesignTreeGenSchema,
  designTreeToDocument,
  parseLlmDesignText,
  serializeDesignData,
  sha256Digest,
  stableJsonText,
  validateDesignCandidate,
  type CandidateIssue,
  type FastLDADocument,
} from '@fastlda/io'
import { loadDesignDocument } from '@fastlda/core'

const EXIT = { ok: 0, usage: 2, parse: 3, compile: 4, core: 5, geometry: 6, requirements: 7, write: 8, internal: 9 } as const

type Args = Record<string, string | boolean>
function argsOf(argv: string[]): { command: string; args: Args } {
  const args: Args = {}
  let command = ''
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]!
    if (item === 'design') continue
    if (!command && !item.startsWith('--')) { command = item; continue }
    if (item === '--strict' || item === '--geometry') { args[item.slice(2)] = true; continue }
    if (item.startsWith('--')) {
      const key = item.slice(2)
      const next = argv[index + 1]
      if (!next || next.startsWith('--')) { args[key] = true; continue }
      args[key] = next; index += 1
    }
  }
  return { command, args }
}

function stringArg(args: Args, key: string, fallback = ''): string {
  return typeof args[key] === 'string' ? args[key] as string : fallback
}
function reportError(code: string, message: string, path = '$', repairHint?: string): CandidateIssue {
  return { code, severity: 'error', path, message, ...(repairHint ? { repairHint } : {}) }
}
function writeAtomic(path: string, text: string): void {
  const target = resolve(path)
  mkdirSync(dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, target)
}
function readLimited(path: string): string {
  const stat = statSync(resolve(path))
  if (stat.size > 2 * 1024 * 1024) throw new Error(`E_LLM_TEXT_TOO_LARGE: 输入文件 ${stat.size} 字节，超过 2 MiB`)
  return readFileSync(resolve(path), 'utf8')
}
function sourceInput(args: Args): { text: string; sourceHash: string; sourceBytes: number } {
  const inline = stringArg(args, 'text')
  const text = inline || readLimited(stringArg(args, 'input'))
  return { text, sourceHash: sha256Digest(text), sourceBytes: new TextEncoder().encode(text).byteLength }
}
function reportBase(source: { sourceHash: string; sourceBytes: number }, seed: string): Record<string, unknown> {
  return { schema: 'fastlda.candidate-report/v1', schemaVersion: 1, sourceHash: source.sourceHash, sourceBytes: source.sourceBytes, seed, compilerVersion: '1.0.0' }
}
function issueExit(issues: readonly CandidateIssue[]): number {
  if (issues.some(issue => issue.code === 'E_TIMEOUT' || issue.code === 'E_CANCELLED')) return EXIT.internal
  if (issues.some(issue => issue.code.startsWith('E_JSON_') || issue.code.startsWith('E_LLM_'))) return EXIT.parse
  return EXIT.compile
}
function acceptanceFrom(args: Args): unknown[] {
  const path = stringArg(args, 'properties')
  if (!path) return []
  const parsed = JSON.parse(readLimited(path)) as unknown
  if (Array.isArray(parsed)) return parsed
  const acceptance = (parsed as Record<string, unknown> | null)?.acceptance
  return Array.isArray(acceptance) ? acceptance : []
}
function outputReport(args: Args, report: Record<string, unknown>, code: number): void {
  const complete = { ...report, ok: code === EXIT.ok, exitCode: code }
  const out = stringArg(args, 'report-out')
  if (out) writeAtomic(out, stableJsonText(complete))
  console.log(JSON.stringify(complete))
}

const { command, args } = argsOf(process.argv.slice(2))
const seed = stringArg(args, 'seed', 'task-0001')
const reportOut = stringArg(args, 'report-out')
let report: Record<string, unknown> = reportBase({ sourceHash: '', sourceBytes: 0 }, seed)
let exitCode: number = EXIT.internal

try {
  if (command === 'compile') {
    const source = sourceInput(args)
    report = reportBase(source, seed)
    const parsed = parseLlmDesignText(source.text, { mode: 'auto' })
    report.schema = parsed.schema
    report.sourceFormat = 'llm-text'
    if (parsed.schema === 'fastlda.design-tree/v1' || parsed.schema === 'fastlda.design/v1') {
      const document = parsed.schema === 'fastlda.design-tree/v1' ? designTreeToDocument(parsed.value) : loadDesignDocument(source.text).document
      if (!document) throw new Error('E_SCHEMA: 完整设计文档未通过核心加载')
      const idMap = Object.fromEntries(Object.keys(document.components).map(id => [id, id]))
      const validation = validateDesignCandidate(document, { acceptance: acceptanceFrom(args), idMap, validationMode: args.strict === false ? 'interactive' : 'strict' })
      report = { ...report, ...validation, idMap, defaultsApplied: [], templateVersions: {}, schemaHash: null }
    } else {
      const compiled = compileDesignTreeGen(parsed.value, {
        seed, appVersion: '1.0.0-cli', createdAtMs: Number(stringArg(args, 'created-at', '0')),
        ...(stringArg(args, 'document-id') ? { documentId: stringArg(args, 'document-id') } : {}),
        sourceHash: source.sourceHash,
      })
      report = { ...report, ...compiled, document: undefined }
      if (!compiled.ok || !compiled.document) {
        exitCode = issueExit(compiled.issues)
      } else {
        const validation = validateDesignCandidate(compiled.document, { acceptance: compiled.acceptance, idMap: compiled.idMap, validationMode: 'strict' })
        report = { ...report, validation }
        if (validation.structureStatus === 'failed') exitCode = EXIT.core
        else if (validation.geometryStatus === 'failed' || validation.geometryStatus === 'cancelled') exitCode = EXIT.geometry
        else if (validation.requirementsStatus === 'failed') exitCode = EXIT.requirements
        else exitCode = validation.ok ? EXIT.ok : EXIT.compile
        if (exitCode === EXIT.ok) {
          const schemaOut = stringArg(args, 'schema-out')
          if (schemaOut) writeAtomic(schemaOut, stableJsonText(createDesignTreeGenSchema()))
          const documentOut = stringArg(args, 'document-out')
          if (documentOut) writeAtomic(documentOut, stableJsonText(compiled.document))
          const treeOut = stringArg(args, 'tree-out')
          if (treeOut) writeAtomic(treeOut, serializeDesignData(compiled.document, 'tree-json').text)
        }
      }
    }
    if (report['ok'] !== false && exitCode === EXIT.internal) exitCode = EXIT.ok
    if (report['validation'] && typeof report['validation'] === 'object' && exitCode === EXIT.internal) exitCode = (report['validation'] as { ok: boolean }).ok ? EXIT.ok : EXIT.compile
  } else if (command === 'validate') {
    const source = sourceInput(args)
    report = reportBase(source, seed)
    const parsed = parseLlmDesignText(source.text, { mode: 'auto' })
    const document = parsed.schema === 'fastlda.design-tree/v1' ? designTreeToDocument(parsed.value) : loadDesignDocument(source.text).document
    if (!document) {
      const loaded = loadDesignDocument(source.text)
      report.issues = [reportError(loaded.error?.code ?? 'E_SCHEMA', loaded.error?.message ?? '设计加载失败')]
      exitCode = EXIT.core
    } else {
      const validation = validateDesignCandidate(document, { acceptance: acceptanceFrom(args), validationMode: args.strict === false ? 'interactive' : 'strict' })
      report = { ...report, ...validation, idMap: {}, defaultsApplied: [], templateVersions: {}, schemaHash: null }
      exitCode = validation.structureStatus === 'failed' ? EXIT.core : validation.geometryStatus === 'failed' || validation.geometryStatus === 'cancelled' ? EXIT.geometry : validation.requirementsStatus === 'failed' ? EXIT.requirements : validation.ok ? EXIT.ok : EXIT.compile
    }
  } else if (command === 'schema') {
    const generated = createDesignTreeGenSchema()
    report = { ...report, schemaHash: generated.schemaHash, templateVersions: generated.templateVersions, designSchema: generated.schema }
    const schemaOut = stringArg(args, 'schema-out')
    if (schemaOut) writeAtomic(schemaOut, stableJsonText(generated))
    exitCode = EXIT.ok
  } else {
    report = { schema: 'fastlda.candidate-report/v1', schemaVersion: 1, seed }
    report.issues = [reportError('E_USAGE', '用法：compile --input candidate.txt --seed task-0001 [--document-out design.json --tree-out tree.json --schema-out schema.json --report-out report.json]；validate --input design.json [--properties properties.json --report-out validation.json]；schema [--schema-out schema.json]', '$', 'compile、validate 或 schema 是必需子命令')]
    exitCode = EXIT.usage
  }
} catch (error) {
  const candidate = error instanceof Error ? error : new Error(String(error))
  const code = 'code' in candidate && typeof candidate.code === 'string' ? candidate.code : 'E_INTERNAL'
  report.issues = [reportError(code, candidate.message, 'path' in candidate && typeof candidate.path === 'string' ? candidate.path : '$', '修正输入后重试；详细路径与位置见错误字段')]
  exitCode = code.startsWith('E_JSON_') || code.startsWith('E_LLM_') ? EXIT.parse : code === 'E_INTERNAL' ? EXIT.internal : EXIT.compile
}

if (report['ok'] !== false && ![EXIT.ok, EXIT.internal].includes(exitCode as never)) report['ok'] = false
if (exitCode === EXIT.internal && report['ok'] !== false) exitCode = EXIT.ok
try { outputReport(args, report, exitCode) } catch (error) {
  console.log(JSON.stringify({ ok: false, exitCode: EXIT.write, issues: [reportError('E_WRITE', error instanceof Error ? error.message : String(error), 'report-out')] }))
  exitCode = EXIT.write
}
process.exitCode = exitCode
