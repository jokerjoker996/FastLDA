/** 光顺配方的轻量指纹与可撤销重建；已消耗的源只在临时文档中存在。 */
import { createEmptyDocument, matrixToEulerDeg, type Mat3 } from '@fastlda/core'
import { canonicalJson, sha256Digest, type FastLDADocument } from '@fastlda/io'
import type { FairingRebuildResult } from '@fastlda/ui'
import { evaluateFuseFillet, FUSE_FILLET_GENERATOR_VERSION, FUSE_FILLET_TEMPLATE_ID, sourceSnapshotOf } from './fairing'

type Component = FastLDADocument['components'][string]
type SourceSnapshot = {
  id: string
  type: Component['type']
  name: string
  templateId: string | null
  generatorVersion: string | null
  params: string
  world: { position: [number, number, number]; rotation: Mat3; scale: number }
}

function invalid(message: string): never {
  const error = new Error(message) as Error & { code: string }
  error.code = 'E_FAIRING_RECIPE_INVALID'
  throw error
}

function snapshotOf(value: unknown): SourceSnapshot {
  if (typeof value !== 'object' || value === null) invalid('配方缺少源部件快照')
  const source = value as Record<string, unknown>
  const world = source.world as Record<string, unknown> | undefined
  const vector = (raw: unknown, length: number): raw is number[] => Array.isArray(raw) && raw.length === length && raw.every(item => typeof item === 'number' && Number.isFinite(item))
  if (typeof source.id !== 'string' || !source.id || typeof source.type !== 'string' || typeof source.params !== 'string'
    || !world || !vector(world.position, 3) || !vector(world.rotation, 9) || typeof world.scale !== 'number' || !Number.isFinite(world.scale)) {
    invalid('源快照缺少 id、参数或有效世界变换')
  }
  const params = JSON.parse(source.params) as unknown
  if (typeof params !== 'object' || params === null || Array.isArray(params)) invalid('源快照的 params 不是 JSON 对象')
  return source as unknown as SourceSnapshot
}

function shadowSource(snapshot: SourceSnapshot): Component {
  const geometry = snapshot.templateId ? { templateId: snapshot.templateId, generatorVersion: snapshot.generatorVersion ?? '1' } : undefined
  return {
    id: snapshot.id, type: snapshot.type, name: snapshot.name || '配方源部件', parentId: null, order: 0,
    frame: { position: [...snapshot.world.position], rotationDeg: matrixToEulerDeg(snapshot.world.rotation) },
    params: JSON.parse(snapshot.params) as Component['params'], paramSources: {},
    ...(geometry ? { geometry } : {}),
  }
}

function recipeOf(document: FastLDADocument, derivedId: string) {
  const derived = document.components[derivedId]
  if (!derived || derived.geometry?.templateId !== FUSE_FILLET_TEMPLATE_ID) invalid(`部件 ${derivedId} 不是受控光顺融合结果`)
  const raw = derived.params
  const sourceA = snapshotOf(raw.sourceA)
  const sourceB = snapshotOf(raw.sourceB)
  if (sourceA.id === sourceB.id) invalid('配方中的两个源部件不能相同')
  const sourcePolicy = raw.sourcePolicy ?? 'consume'
  const edgePolicy = raw.edgePolicy ?? 'junction'
  if (sourcePolicy !== 'preserve' && sourcePolicy !== 'consume') invalid('配方的 sourcePolicy 无效')
  if (edgePolicy !== 'junction' && edgePolicy !== 'all_supported') invalid('配方的 edgePolicy 无效')
  const radius = raw.radius as { start?: unknown; end?: unknown } | undefined
  if (typeof radius?.start !== 'number' || typeof radius.end !== 'number' || !Number.isFinite(radius.start) || !Number.isFinite(radius.end)) invalid('配方缺少有效圆角半径')
  if (typeof raw.sourceHash !== 'string') invalid('配方缺少 sourceHash')
  return {
    derived, sourceA, sourceB,
    sourcePolicy: sourcePolicy === 'preserve' ? 'preserve' as const : 'consume' as const,
    edgePolicy: edgePolicy === 'all_supported' ? 'all_supported' as const : 'junction' as const,
    radius: { start: radius.start, end: radius.end }, sourceHash: raw.sourceHash,
  }
}

export function inspectFairingRebuild(document: FastLDADocument, derivedId: string): FairingRebuildResult {
  try {
    const recipe = recipeOf(document, derivedId)
    // consume 只依赖快照，源被删除是预期行为，不是 missing_source。
    const missing = recipe.sourcePolicy === 'preserve' && (!document.components[recipe.sourceA.id] || !document.components[recipe.sourceB.id])
    if (missing) return { componentId: derivedId, status: 'missing_source', message: '保留的源部件已被删除；旧融合结果保留，请重新选择源部件。' }
    const sourceA = recipe.sourcePolicy === 'preserve' ? sourceSnapshotOf(document, document.components[recipe.sourceA.id]!) : recipe.sourceA
    const sourceB = recipe.sourcePolicy === 'preserve' ? sourceSnapshotOf(document, document.components[recipe.sourceB.id]!) : recipe.sourceB
    const sourceHash = sha256Digest(canonicalJson({
      operation: 'fuse_fillet', sources: [sourceA, sourceB], radius: recipe.radius,
      edgePolicy: recipe.edgePolicy, sourcePolicy: recipe.sourcePolicy, generatorVersion: FUSE_FILLET_GENERATOR_VERSION,
    }))
    return { componentId: derivedId, status: sourceHash === recipe.sourceHash ? 'ready' : 'stale', message: sourceHash === recipe.sourceHash ? null : '源参数或位置已变化，融合结果需要重建。', sourceHash }
  } catch (error) {
    return { componentId: derivedId, status: typeof error === 'object' && error !== null && 'code' in error && error.code === 'E_UNKNOWN_COMPONENT' ? 'missing_source' : 'invalid', message: error instanceof Error ? error.message : String(error) }
  }
}

/** 只生成更新命令；正式文档和历史在调用方严格验收候选前完全不变。 */
export async function rebuildFuseFillet(document: FastLDADocument, derivedId: string) {
  const inspected = inspectFairingRebuild(document, derivedId)
  if (inspected.status === 'missing_source' || inspected.status === 'invalid') {
    const error = new Error(inspected.message ?? '配方无法重建') as Error & { code: string }
    error.code = inspected.status === 'missing_source' ? 'E_FAIRING_SOURCE_MISSING' : 'E_FAIRING_RECIPE_INVALID'
    throw error
  }
  const recipe = recipeOf(document, derivedId)
  const shadow = createEmptyDocument({ documentId: document.documentId, name: document.meta.name, createdAtMs: document.meta.createdAtMs })
  shadow.airfoils = structuredClone(document.airfoils)
  shadow.assets = structuredClone(document.assets)
  const sources = [recipe.sourceA, recipe.sourceB].map(snapshot => {
    if (recipe.sourcePolicy === 'consume') return snapshot
    const component = document.components[snapshot.id]
    if (!component) throw new Error('E_FAIRING_SOURCE_MISSING: 源部件不存在，旧融合结果未修改')
    return sourceSnapshotOf(document, component) as unknown as SourceSnapshot
  })
  for (const snapshot of sources) {
    // 即使保留源，也把当前世界变换展开为临时根节点；不依赖原父级是否存在。
    const component = shadowSource(snapshot)
    shadow.components[component.id] = component
    shadow.rootOrder.push(component.id)
  }
  const evaluated = await evaluateFuseFillet(shadow, {
    sourceA: recipe.sourceA.id, sourceB: recipe.sourceB.id,
    radius: recipe.radius, edgePolicy: recipe.edgePolicy, sourcePolicy: recipe.sourcePolicy, name: recipe.derived.name,
  })
  const create = evaluated.commands.find(command => command.type === 'component.create')
  if (!create) throw new Error('E_FAIRING_REBUILD_EMPTY: 重建器未返回派生结果')
  const payload = create.payload
  const notes = recipe.sourcePolicy === 'preserve'
    ? '已根据最新源参数重建；源部件保留作构造参考，气动和质量计算需排除重复源'
    : '已从保存的模板与参数快照重建；源部件未重新写回项目'
  return {
    intent: `重建${recipe.derived.name}，保留原派生部件与引用`,
    commands: [{ type: 'component.update_derived', payload: {
      componentId: derivedId, params: payload.params!, geometry: payload.geometry!, mesh: payload.mesh!, notes,
    } }],
    evidence: { ...evaluated.evidence, derivedId, rebuild: true },
  }
}
