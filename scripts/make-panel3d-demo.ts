/** 用应用同一套布尔管线制作“非旋翼部件合并＋独立旋翼”的真实测试项目。 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createEmptyDocument } from '@fastlda/core'
import type { Component } from '@fastlda/contracts'
import { buildProjectPackage, readProjectPackage } from '@fastlda/io'
import { buildDesignVlmMesh } from '../packages/aero/src/design'
import { createBooleanGeometryPort } from '../apps/desktop/src/renderer/src/bridge/boolean'

const source = resolve(process.argv[2] ?? 'tmp/demo-three-blade.fastlda')
const output = resolve(process.argv[3] ?? 'tmp/demo-panel3d.fastlda')
const opened = readProjectPackage(new Uint8Array(readFileSync(source)))
if (!opened.ok || !opened.document) throw new Error(JSON.stringify(opened))
const sourceDocument = opened.document
// 只在这份内存副本上临时解除旋翼父子关系，避免布尔端口的“包含子级”规则把旋翼带入并集。
for (const component of Object.values(sourceDocument.components)) {
  if (component.type === 'rot' || component.type === 'prop') component.parentId = null
}
const nonRotorIds = Object.values(sourceDocument.components)
  .filter((component) => component.type !== 'rot' && component.type !== 'prop')
  .map((component) => component.id)
if (nonRotorIds.length < 2) throw new Error('非旋翼部件少于两个，无需布尔合并')
const { mesh, sourceIds } = await createBooleanGeometryPort().evaluate(sourceDocument, nonRotorIds, 'union')
const liftingSurfaces = buildDesignVlmMesh(sourceDocument, { spanwisePanels: 6, chordwisePanels: 3 }).surfaces
const sourceComponents = Object.values(sourceDocument.components)
  .filter((component) => component.type === 'body' || component.type === 'arm' || component.type === 'duct')
  .map((component) => ({ ...component }))
const document = createEmptyDocument({
  documentId: 'doc_01J8ZQ4K3M5N6P7R9S0T2VWXB0',
  name: '三叶桨翼身布尔整体', createdAtMs: 0, appVersion: 'experiment',
})
const merged: Component & { aeroMeta: { liftingSurfaces: typeof liftingSurfaces; sourceComponents: Component[] } } = {
  id: 'misc_01J8ZQ4K3M5N6P7R9S0T2VWXB1', type: 'misc', name: '非旋翼布尔整机',
  parentId: null, order: 0, frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
  params: { operation: 'union' }, paramSources: {}, mesh,
  aeroMeta: { liftingSurfaces, sourceComponents },
  notes: `由 ${sourceIds.join(',')} 使用 three-bvh-csg 并集生成`,
}
const rotor = Object.values(sourceDocument.components).find((component) => component.type === 'rot' || component.type === 'prop')
if (!rotor) throw new Error('源项目没有独立旋翼')
const independentRotor: Component = {
  ...rotor,
  parentId: null,
  order: 1,
  frame: { position: [...rotor.frame.position], rotationDeg: [...rotor.frame.rotationDeg] },
  params: { ...rotor.params },
  paramSources: { ...rotor.paramSources },
}
document.components[merged.id] = merged
document.components[independentRotor.id] = independentRotor
document.rootOrder = [merged.id, independentRotor.id]
const built = buildProjectPackage({ document, revision: 0, appVersion: 'experiment' })
if (!built.ok) throw new Error(JSON.stringify(built.issues))
writeFileSync(output, built.value.bytes)
const readback = readProjectPackage(new Uint8Array(readFileSync(output)))
if (!readback.ok) throw new Error(JSON.stringify(readback.issues))
console.log(JSON.stringify({
  source, output, sourceIds, mergedVertices: mesh.positions.length / 3,
  mergedTriangles: mesh.indices.length / 3, rotorId: independentRotor.id,
  bladeCount: independentRotor.params.bladeCount,
}, null, 2))
