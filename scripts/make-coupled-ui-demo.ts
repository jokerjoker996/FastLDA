import { writeFileSync } from 'node:fs'
import { createEmptyDocument } from '@fastlda/core'
import { buildProjectPackage, computeContentHash } from '@fastlda/io'
import { generateNaca4 } from '@fastlda/geometry'
import type { Component } from '@fastlda/contracts'

const sample = '01J8ZQ4K3M5N6P7R9S0T2VWXYH'
function id(prefix: string, n: number): string {
  const suffix = String(n)
  return `${prefix}_${sample.slice(0, 26 - suffix.length)}${suffix}`
}
const document = createEmptyDocument({ documentId: id('doc', 1), name: '自研耦合气动演示', createdAtMs: 0 })
function part(idValue: string, type: Component['type'], params: Component['params'], frame: Component['frame'], role?: Component['role']): Component {
  return { id: idValue, type, name: idValue, parentId: null, order: 0, frame, params, paramSources: {}, ...(role ? { role } : {}) }
}
const zero = { position: [0, 0, 0] as [number, number, number], rotationDeg: [0, 0, 0] as [number, number, number] }
const airfoilId = id('af', 1)
const airfoil = generateNaca4('0012')
document.airfoils[airfoilId] = {
  id: airfoilId, name: 'NACA 0012', source: 'naca4',
  license: { name: 'Public domain formula' },
  contentHash: computeContentHash(airfoil),
  upperPts: airfoil.upper, lowerPts: airfoil.lower,
  generator: { kind: 'naca4', m: 0, p: 0, t: 0.12 },
}
const components = [
  part(id('body', 1), 'body', { length: 600, width: 200, height: 200, shape: 'ellipsoid' }, zero),
  part(id('arm', 1), 'arm', { root: [0, 0, 0], tip: [0, 400, 0], diameter: 30, taper: 1, section: 'round' }, zero),
  part(id('wing', 1), 'wing', {
    wingMode: 'sections', airfoilId, incidenceDeg: 0,
    sections: [
      { sid: 'root', stationSpan: 0, chord: 160, leOffset: [0, 0, 0], twistDeg: 0 },
      { sid: 'tip', stationSpan: 400, chord: 160, leOffset: [0, 0, 0], twistDeg: 0 },
    ],
  }, zero, 'main_wing'),
  part(id('prop', 1), 'prop', { diameter: 200, hubDiameter: 30, bladeCount: 2, pitch: 180, bladeShape: 'tapered', spinDir: 'ccw', spinAxis: [0, 0, 1] },
    { position: [250, 0, 150], rotationDeg: [0, 90, 0] }),
  part(id('duct', 1), 'duct', { innerDiameter: 210, height: 120, wallThickness: 8, lipRadius: 4, exitContraction: 0, spinAxis: [0, 0, 1] },
    { position: [250, 0, 150], rotationDeg: [0, 90, 0] }),
]
for (const component of components) document.components[component.id] = component
document.rootOrder = components.map((component) => component.id)
const built = buildProjectPackage({ document, revision: 0, appVersion: 'experiment', shareable: false })
if (!built.ok) throw new Error(JSON.stringify(built.issues))
writeFileSync('tmp/coupled-ui-demo.fastlda', built.value.bytes)
console.log('已生成 tmp/coupled-ui-demo.fastlda')
